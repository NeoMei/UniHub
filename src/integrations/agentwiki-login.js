import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { ExperienceError } from '../logto-experience.js';

const unavailable = () => new ExperienceError(503, '账号接入服务暂时不可用，请稍后重试。');
const denied = () => new ExperienceError(401, '账号或密码错误。', 'session.invalid_credentials');
const unique = () => randomBytes(16).toString('hex');

export function agentWikiLogin({ pool, issuer, config, app }) {
  if (!config) return null;
  const source = new pg.Pool({
    host: config.socketDir, port: config.port, database: config.database, user: config.user, password: config.password,
    connectionTimeoutMillis: 3000, statement_timeout: 4500, max: 4,
  });
  source.on('error', () => app.log.warn('AgentWiki password verification connection closed'));
  app.addHook('onClose', () => source.end());
  let cached;
  const attempts = new Map();

  function limit(key, max) {
    const now = Date.now();
    const current = attempts.get(key);
    if (current && current.until > now) {
      if (current.count >= max) throw new ExperienceError(429, '尝试次数较多，请稍后重试。');
      current.count++;
      return;
    }
    if (attempts.size >= 10000) {
      for (const [id, entry] of attempts) if (entry.until <= now) attempts.delete(id);
      if (attempts.size >= 10000) throw unavailable();
    }
    attempts.set(key, { count: 1, until: now + 60000 });
  }

  async function management(path, options = {}) {
    if (!cached || cached.until <= Date.now()) {
      const reply = await fetch(new URL('/oidc/token', issuer), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4000),
        headers: { authorization: 'Basic ' + Buffer.from(config.m2mId + ':' + config.m2mSecret).toString('base64') },
        body: new URLSearchParams({ grant_type: 'client_credentials', resource: config.resource, scope: 'all' }),
      });
      if (!reply.ok) throw unavailable();
      const data = await reply.json();
      if (typeof data.access_token !== 'string' || !data.access_token) throw unavailable();
      cached = { value: data.access_token, until: Date.now() + Math.min(300, Math.max(0, Number(data.expires_in) - 30)) * 1000 };
    }
    const result = await fetch(new URL('/api/' + path, issuer), {
      ...options, redirect: 'error', signal: AbortSignal.timeout(4500),
      headers: { authorization: 'Bearer ' + cached.value, 'content-type': 'application/json' },
    });
    if (result.status === 401) cached = null;
    return result;
  }

  async function lookup(field, value) {
    const params = new URLSearchParams({ ['search.' + field]: value, ['mode.' + field]: 'exact', page_size: '2' });
    const response = await management('users?' + params);
    if (!response.ok) throw unavailable();
    const users = await response.json();
    if (!Array.isArray(users) || users.length > 1 ||
        users.some(user => typeof user[field] !== 'string' || user[field].toLowerCase() !== value.toLowerCase())) throw unavailable();
    return users[0];
  }

  return {
    appId: config.appId,
    async identifier({ email, originalEmail, password, appId, ip, acceptsUsernameOnlyAccount }) {
      const args = [issuer.href, email];
      const { rows: [known] } = await pool.query(
        'SELECT * FROM agentwiki_login_bindings WHERE issuer=$1 AND login_email=$2', args);
      if (!known && appId !== config.appId) return null;
      // A verified native address always takes precedence over an imported login alias.
      if (await lookup('primaryEmail', email)) return null;
      if (known?.subject) return { username: known.logto_username, subject: known.subject };
      if (appId !== config.appId) return null;
      limit('email:' + email, 6);
      limit('ip:' + ip, 120);
      const { rows: [user] } = await source.query(
        'SELECT * FROM unihub_login.verify_human($1,$2)', [originalEmail, password]);
      if (!user) throw denied();
      if (!acceptsUsernameOnlyAccount) {
        throw new ExperienceError(422, '原密码验证成功。当前 UniHub 要求先验证邮箱，请完成 UniHub 注册后关联原 AgentWiki 账号。');
      }
      // Commit an unguessable reservation before calling Logto. A retry after a lost
      // create response must prove ownership of the exact account created by this import.
      await pool.query(`INSERT INTO agentwiki_login_bindings
        (app_id,issuer,local_id,login_email,logto_username,provision_nonce)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
      [config.appId, issuer.href, user.localId, email, 'aw_' + unique(), unique()]);
      const { rows: [row] } = await pool.query(
        'SELECT * FROM agentwiki_login_bindings WHERE issuer=$1 AND login_email=$2 AND app_id=$3 AND local_id=$4',
        [...args, config.appId, user.localId]);
      if (!row) throw denied();
      if (row.subject) return { username: row.logto_username, subject: row.subject };
      let principal = await lookup('username', row.logto_username);
      if (!principal) {
        const created = await management('users', { method: 'POST', body: JSON.stringify({
          username: row.logto_username, name: user.name || originalEmail,
          passwordDigest: user.digest, passwordAlgorithm: 'Bcrypt',
          customData: { agentWikiImport: row.provision_nonce },
        }) });
        if (created.ok) principal = await created.json();
        else if (created.status === 422 || created.status === 409) principal = await lookup('username', row.logto_username);
        else throw unavailable();
      }
      if (!principal?.id || principal.username !== row.logto_username ||
          principal.customData?.agentWikiImport !== row.provision_nonce) throw unavailable();
      const linked = await pool.query(`UPDATE agentwiki_login_bindings SET subject=$3
        WHERE issuer=$1 AND login_email=$2 AND (subject IS NULL OR subject=$3)`, [...args, principal.id]);
      if (linked.rowCount !== 1) throw unavailable();
      return { username: row.logto_username, subject: principal.id };
    },
  };
}
