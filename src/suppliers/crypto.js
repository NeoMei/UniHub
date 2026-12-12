import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const KEY_INFO = Buffer.from('unihub-supplier-credentials-v1', 'utf8');
const SALT = Buffer.from('unihub-v2-supplier-monitor', 'utf8');

function deriveEncryptionKey(sessionKey) {
  let raw;
  if (Buffer.isBuffer(sessionKey)) {
    raw = sessionKey;
  } else if (typeof sessionKey === 'string' && sessionKey.length > 0) {
    raw = Buffer.from(sessionKey, 'base64url');
    if (raw.length < 16) raw = Buffer.from(sessionKey, 'utf8');
  } else {
    throw new Error('sessionKey is required to encrypt supplier credentials');
  }
  return Buffer.from(hkdfSync('sha256', raw, SALT, KEY_INFO, 32));
}

export function sealSupplierSecret(sessionKey, payload) {
  if (payload == null) return null;
  const key = deriveEncryptionKey(sessionKey);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function unsealSupplierSecret(sessionKey, token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('invalid_encrypted_credential_format');
  }
  const key = deriveEncryptionKey(sessionKey);
  const iv = Buffer.from(parts[1], 'base64url');
  const tag = Buffer.from(parts[2], 'base64url');
  const ciphertext = Buffer.from(parts[3], 'base64url');
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error('invalid_encrypted_credential_envelope');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  return JSON.parse(plain);
}

export function maskSecretString(raw, prefixLen = 4, suffixLen = 4) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.length <= prefixLen + suffixLen + 2) {
    return s.slice(0, Math.min(2, s.length)) + '****';
  }
  return `${s.slice(0, prefixLen)}****${s.slice(-suffixLen)}`;
}

export function buildCredentialsHint(collectorType, credentials) {
  if (!credentials || typeof credentials !== 'object') return null;
  if (credentials.accessKeyId) {
    const labelMap = {
      aliyun_bss: '阿里云 RAM',
      volcengine_billing: '火山 IAM',
      baidu_bce_billing: '百度 BCE',
      tencent_billing: '腾讯云 CAM',
    };
    const prefix = labelMap[collectorType] || 'AK';
    return `${prefix}: ${maskSecretString(credentials.accessKeyId, 6, 3)}`;
  }
  if (credentials.secretId) {
    return `腾讯云 CAM: ${maskSecretString(credentials.secretId, 6, 3)}`;
  }
  if (credentials.apiKey) {
    return `Key: ${maskSecretString(credentials.apiKey, 5, 4)}`;
  }
  if (credentials.pat) {
    return `PAT: ${maskSecretString(credentials.pat, 6, 4)}`;
  }
  if (credentials.adminToken) {
    return `Token: ${maskSecretString(credentials.adminToken, 4, 4)}`;
  }
  return '已挂载加密凭据';
}
