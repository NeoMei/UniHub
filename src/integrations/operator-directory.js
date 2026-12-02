import { pageNumber, pageSize, searchTerm } from '../directory-query.js';
import { isUuid } from '../database.js';
import { lagoApiRoot } from './runtime-controls.js';

// Each credential is used only at the deployment's fixed Lago REST origin.
async function readLago(baseUrl, apiKey, path) {
  const root = lagoApiRoot({ baseUrl, apiKey });
  if (!root) throw new Error('invalid_lago_configuration');
  const response = await fetch(root + path, {
    headers: { authorization: 'Bearer ' + apiKey, accept: 'application/json' },
    redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('lago_read_failed');
  }
  return response.json();
}

async function organization(baseUrl, apiKey, expectedId) {
  const { organization: org } = await readLago(baseUrl, apiKey, '/organizations');
  if (!isUuid(org?.lago_id) || !org.name || typeof org.name !== 'string') throw new Error('invalid_lago_organization');
  if (expectedId && org.lago_id !== expectedId) throw new Error('lago_organization_mismatch');
  return { id: org.lago_id, name: org.name };
}

export function registerOperatorDirectory(app, pool, auth, isPlatformOperator, config) {
  const { issuer, operatorSubjects, lagoConfig = {} } = config;
  const { baseUrl, apiKey, organizationKeys = {} } = lagoConfig;
  app.register(async area => {
    area.addHook('preHandler', auth.preHandler);
    area.addHook('preHandler', async (request, reply) => {
      reply.header('cache-control', 'private, no-store');
      if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    });

    area.get('/users', async (request, reply) => {
      const page = pageNumber(request.query);
      if (!page) return reply.code(400).send({ error: 'invalid_page' });
      const q = searchTerm(request.query.q);
      if (q === null) return reply.code(400).send({ error: 'invalid_search' });
      const { rows } = await pool.query(`
        SELECT u.id, u.name, u.email,
          EXISTS (SELECT 1 FROM oidc_identities i WHERE i.user_id = u.id AND i.issuer = $1
            AND i.subject = ANY($2::text[])) AS "platformOperator",
          (SELECT COUNT(*)::int FROM app_operators a WHERE a.user_id = u.id) AS "operatorApps"
        FROM users u WHERE $5 = '' OR u.id::text = lower($5)
          OR strpos(lower(u.name), lower($5)) > 0 OR strpos(lower(u.email), lower($5)) > 0
        ORDER BY u.id LIMIT $3 OFFSET $4`,
      [issuer?.href, [...(operatorSubjects ?? [])], pageSize + 1, (page - 1) * pageSize, q]);
      return { users: rows.slice(0, pageSize), hasNext: rows.length > pageSize };
    });

    area.get('/lago/organizations', async () => {
      const sources = Object.entries(organizationKeys);
      if (apiKey) sources.unshift([null, apiKey]);
      const results = await Promise.allSettled(sources.map(([id, key]) => organization(baseUrl, key, id)));
      const organizations = new Map();
      let unavailableCount = 0;
      for (const result of results) {
        if (result.status === 'fulfilled') organizations.set(result.value.id, result.value);
        else unavailableCount++;
      }
      return { organizations: [...organizations.values()], unavailableCount };
    });

    area.get('/lago/organizations/:id/invoices', async (request, reply) => {
      const { id } = request.params;
      const page = pageNumber(request.query);
      if (!isUuid(id) || !page) return reply.code(400).send({ error: 'invalid_invoice_query' });
      const key = organizationKeys[id] ?? apiKey;
      if (!key) return reply.code(404).send({ error: 'organization_not_connected' });
      try {
        const org = await organization(baseUrl, key, organizationKeys[id] ? id : null);
        if (org.id !== id) return reply.code(404).send({ error: 'organization_not_connected' });
        const { invoices, meta } = await readLago(baseUrl, key, '/invoices?per_page=' + pageSize + '&page=' + page);
        if (!Array.isArray(invoices) || meta?.current_page !== page || !Number.isSafeInteger(meta.total_count) ||
            !(meta.next_page === null || meta.next_page === page + 1)) throw new Error('invalid_lago_page');
        return {
          invoices: invoices.map(i => {
            if (!isUuid(i.lago_id) || typeof i.number !== 'string' || !/^[A-Z]{3}$/.test(i.currency)
              || !Number.isSafeInteger(i.total_amount_cents)) throw new Error('invalid_lago_invoice');
            return { id: i.lago_id, number: i.number, issued: i.issuing_date, status: i.status,
              payment: i.payment_status, currency: i.currency, totalMinor: i.total_amount_cents };
          }),
          total: meta.total_count, hasNext: meta.next_page !== null,
        };
      } catch {
        return reply.code(502).send({ error: 'lago_read_failed' });
      }
    });
  }, { prefix: '/api/admin/operations' });
}
