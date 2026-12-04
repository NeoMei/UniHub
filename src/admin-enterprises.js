import { createEnterprise, enterpriseName } from './accounts.js';
import { isUuid } from './database.js';
import { pageNumber, pageSize, searchTerm } from './directory-query.js';

const summaryQuery = `
  SELECT a.id, a.name, json_build_object('id', u.id, 'name', u.name, 'email', u.email, 'phone', u.phone) AS owner,
    (SELECT count(*)::int FROM enterprise_members m WHERE m.account_id = a.id) AS "memberCount"
  FROM accounts a JOIN users u ON u.id = a.owner_id WHERE a.kind = 'enterprise'`;

export function registerAdminEnterprises(app, pool, auth, write, isPlatformOperator) {
  async function requirePlatform(request, reply) {
    reply.header('cache-control', 'private, no-store');
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
  }
  const read = { preHandler: [auth.preHandler, requirePlatform] };
  const edit = { preHandler: [...write.preHandler, requirePlatform] };
  const path = '/api/admin/enterprises';

  app.get(path, read, async (request, reply) => {
    const page = pageNumber(request.query);
    const q = searchTerm(request.query.q);
    if (!page || q === null) return reply.code(400).send({ error: 'invalid_enterprise_query' });
    const { rows } = await pool.query(`${summaryQuery}
      AND ($1 = '' OR a.id::text = lower($1) OR strpos(lower(a.name), lower($1)) > 0
        OR strpos(lower(u.name), lower($1)) > 0 OR strpos(lower(u.email), lower($1)) > 0 OR strpos(lower(u.phone), lower($1)) > 0)
      ORDER BY a.name, a.id LIMIT $2 OFFSET $3`, [q, pageSize + 1, (page - 1) * pageSize]);
    return { enterprises: rows.slice(0, pageSize), hasNext: rows.length > pageSize };
  });

  app.post(path, edit, async (request, reply) => {
    const name = enterpriseName(request.body?.name);
    const ownerId = request.body?.ownerId;
    if (!name) return reply.code(400).send({ error: 'invalid_name' });
    if (!isUuid(ownerId)) return reply.code(400).send({ error: 'invalid_owner' });
    const accountId = await createEnterprise(pool, ownerId, name);
    if (!accountId) return reply.code(404).send({ error: 'user_not_found' });
    return reply.code(201).send({ accountId });
  });

  app.get(path + '/:id', read, async (request, reply) => {
    const { id } = request.params;
    const page = pageNumber(request.query);
    if (!isUuid(id) || !page) return reply.code(400).send({ error: 'invalid_enterprise_query' });
    const { rows: [enterprise] } = await pool.query(`${summaryQuery} AND a.id = $1`, [id]);
    if (!enterprise) return reply.code(404).send({ error: 'enterprise_not_found' });
    const { rows } = await pool.query(`
      SELECT u.id, u.name, u.email, u.phone, m.role, m.access_tier AS "accessTier" FROM enterprise_members m JOIN users u ON u.id = m.user_id
      WHERE m.account_id = $1 ORDER BY u.name, u.id LIMIT $2 OFFSET $3`, [id, pageSize + 1, (page - 1) * pageSize]);
    return { enterprise, members: rows.slice(0, pageSize), hasNext: rows.length > pageSize };
  });

  app.patch(path + '/:id', edit, async (request, reply) => {
    const { id } = request.params;
    const name = enterpriseName(request.body?.name);
    if (!isUuid(id)) return reply.code(400).send({ error: 'invalid_account' });
    if (!name) return reply.code(400).send({ error: 'invalid_name' });
    const { rowCount } = await pool.query("UPDATE accounts SET name = $2 WHERE id = $1 AND kind = 'enterprise'", [id, name]);
    if (!rowCount) return reply.code(404).send({ error: 'enterprise_not_found' });
    return reply.code(204).send();
  });
}
