import sharp from 'sharp';
import { BillingError } from './billing/errors.js';
import { sendBillingError } from './billing/errors.js';
import { transaction } from './database.js';

const MAX_AVATAR_BYTES = 512 * 1024;
const denied = (code, status = 400) => { throw new BillingError(code, status); };

function displayName(value) {
  if (typeof value !== 'string' || [...value.trim()].length > 80) denied('invalid_request');
  return value.trim();
}

async function serialize(pool, userId) {
  const { rows: [user] } = await pool.query('SELECT id, name, email, (avatar_bytes IS NOT NULL) AS "avatarAvailable", profile_version AS version FROM users WHERE id = $1', [userId]);
  if (!user) denied('profile_not_found', 404);
  return { ...user, username: '', displayName: user.name, avatarAvailable: Boolean(user.avatarAvailable), version: user.version.toString() };
}

async function hasSharingGrant(db, userId, appId) {
  const { rows: [grant] } = await db.query('SELECT 1 FROM device_profile_grants WHERE user_id = $1 AND app_id = $2', [userId, appId]);
  return Boolean(grant);
}

async function requireProfileWrite(db, grant) {
  await grant.lockForWrite(db);
  if (!grant.profileSharing || !grant.appAuthorized) denied('profile_sharing_required', 403);
  if (!await hasSharingGrant(db, grant.userId, grant.appId)) denied('profile_sharing_required', 403);
}

export function registerSharedProfile(app, pool, auth, write) {
  const profileWrite = auth;
  const writeRoute = async (request, reply, operation) => {
    try { return await operation(); }
    catch (error) { return sendBillingError(reply, error); }
  };
  app.get('/api/device/profile', auth, async request => serialize(pool, request.deviceGrant.userId));
  app.patch('/api/device/profile', { ...profileWrite, bodyLimit: 4096 }, (request, reply) => writeRoute(request, reply, async () => {
    const grant = request.deviceGrant;
    if (Object.keys(request.body ?? {}).some(key => key !== 'displayName')) denied('invalid_request');
    const name = displayName(request.body?.displayName);
    await transaction(pool, async db => {
      await requireProfileWrite(db, grant);
      await db.query('UPDATE users SET name = $2, display_name_customized = true, profile_version = profile_version + 1, profile_updated_at = statement_timestamp() WHERE id = $1', [grant.userId, name]);
    });
    return serialize(pool, grant.userId);
  }));
  app.put('/api/device/profile/avatar', { ...profileWrite, bodyLimit: 1024 * 1024 }, (request, reply) => writeRoute(request, reply, async () => {
    const grant = request.deviceGrant;
    if (!['image/png', 'image/jpeg'].includes(request.body?.contentType) || typeof request.body.dataBase64 !== 'string') denied('invalid_request');
    let bytes;
    try { bytes = Buffer.from(request.body.dataBase64.replace(/\s/g, ''), 'base64'); } catch { denied('invalid_request'); }
    if (!bytes.length || bytes.length > MAX_AVATAR_BYTES || bytes.toString('base64') !== request.body.dataBase64.replace(/\s/g, '')) denied('invalid_request');
    let avatar;
    try {
      avatar = await sharp(bytes, { failOn: 'error', limitInputPixels: 4096 * 4096 })
        .rotate().resize({ width: 256, height: 256, fit: 'cover' })
        .toColorspace('srgb').png({ compressionLevel: 9 }).toBuffer();
    } catch { denied('invalid_avatar'); }
    await transaction(pool, async db => {
      await requireProfileWrite(db, grant);
      await db.query('UPDATE users SET avatar_bytes = $2, avatar_content_type = $3, profile_version = profile_version + 1, profile_updated_at = statement_timestamp() WHERE id = $1', [grant.userId, avatar, 'image/png']);
    });
    return serialize(pool, grant.userId);
  }));
  app.get('/api/device/profile/avatar', auth, async (request, reply) => {
    const { rows: [avatar] } = await pool.query('SELECT avatar_bytes AS bytes, avatar_content_type AS type FROM users WHERE id = $1', [request.deviceGrant.userId]);
    if (!avatar.bytes || !['image/png', 'image/jpeg'].includes(avatar.type)) return reply.code(404).send({ error: 'avatar_not_found' });
    return reply.type(avatar.type).header('cache-control', 'private, no-store').send(avatar.bytes);
  });
}
