import pg from 'pg';
import { ExperienceError } from '../logto-experience.js';

export function agentWikiLogin({ config, app }) {
  if (!config) return null;
  const source = new pg.Pool({
    host: config.host, port: config.port, database: config.database, user: config.user, password: config.password,
    connectionTimeoutMillis: 3000, statement_timeout: 4500, max: 4,
  });
  source.on('error', () => app.log.warn('AgentWiki password verification connection closed'));
  app.addHook('onClose', () => source.end());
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
      if (attempts.size >= 10000) throw new ExperienceError(429, '请稍后重试。');
    }
    attempts.set(key, { count: 1, until: now + 60000 });
  }

  return {
    appId: config.appId,
    async verify(email, password, ip) {
      limit('email:' + email.toLowerCase(), 6);
      limit('ip:' + ip, 120);
      const { rows: [user] } = await source.query('SELECT * FROM unihub_login.verify_human($1,$2)', [email, password]);
      return user ?? null;
    },
    async stillEligible(proof) {
      const result = await source.query('SELECT unihub_login.is_current($1,$2,$3) AS ok', [proof.localId, proof.sourceEmail, proof.version]);
      return result.rows[0].ok === true;
    },
  };
}
