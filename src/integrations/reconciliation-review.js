import { isUuid } from '../database.js';

// The route belongs to the original request. An older difference may only have it in its own snapshot.
const recordedRoute = "COALESCE(NULLIF(h.pricing_snapshot->>'routeId', ''), NULLIF(d.details_json->>'routeId', ''))";

const reviewedBy = `CASE WHEN m.difference_id IS NOT NULL THEN json_build_object(
  'routeId', m.route_id, 'userId', m.marked_by, 'name', u.name, 'markedAt', m.marked_at
) END`;

export function registerReconciliationReviewRoutes(app, pool, auth, write, isPlatformOperator, { region, currency }) {
  app.get('/api/admin/holds/:holdId/evidence', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    const { holdId } = request.params;
    if (!isUuid(holdId)) return reply.code(400).send({ error: 'invalid_credit_hold' });
    const { rows: [hold] } = await pool.query(`
      SELECT h.id, h.request_id AS "requestId", h.status, h.created_at AS "createdAt",
        h.commit_attempt AS "commitAttempt", h.committed_at AS "committedAt", h.committed_by AS "committedBy",
        h.upstream_ref AS "upstreamRef", h.gateway_version AS "gatewayVersion", h.settled_at AS "settledAt",
        h.pricing_snapshot->>'routeId' AS "routeId", h.pricing_snapshot->>'modelId' AS "modelId",
        h.pricing_snapshot->>'meterVersion' AS "meterVersion", h.pricing_snapshot->>'routerRateVersion' AS "routerRateVersion",
        h.authorized_units::text AS "authorizedUnits", h.settled_units::text AS "settledUnits",
        h.released_units::text AS "releasedUnits", h.actual_usage_json AS "actualUsage",
        h.base_amount_json->>'amount' AS "baseAmount", h.base_amount_json->>'currency' AS "baseCurrency",
        h.official_amount_json->>'amount' AS "officialAmount", h.official_amount_json->>'currency' AS "officialCurrency",
        (SELECT json_build_object('count', count(*), 'held', sum(b.held_units)::text,
          'settled', sum(b.settled_units)::text, 'released', sum(b.released_units)::text)
         FROM credit_hold_batches b WHERE b.hold_id = h.id) AS allocation
      FROM credit_holds h JOIN wallet_accounts w USING (account_id)
      WHERE h.id = $1 AND COALESCE(h.region, w.region) = $2 AND COALESCE(h.currency, w.currency) = $3`,
    [holdId, region, currency]);
    if (!hold) return reply.code(404).send({ error: 'hold_evidence_not_found' });
    // The bridge can persist arbitrary provider payloads. Project only known metering fields for display.
    const { actualUsage, baseAmount, baseCurrency, officialAmount, officialCurrency, ...record } = hold;
    const money = (amount, code) => /^\d+(\.\d+)?$/.test(amount) && /^[A-Z]{3}$/.test(code) ? { amount, currency: code } : null;
    record.baseAmount = money(baseAmount, baseCurrency);
    record.officialAmount = money(officialAmount, officialCurrency);
    const usage = {};
    for (const key of ['qty', 'generatedImages', 'promptTokens', 'completionTokens', 'cacheHitTokens', 'cacheMissTokens']) {
      const value = actualUsage?.[key];
      if ((typeof value === 'number' || typeof value === 'string') && /^\d+(\.\d+)?$/.test(String(value))) usage[key] = value;
    }
    for (const key of ['unit', 'nativeRequestId', 'dispatchRef', 'dispatchAt', 'completedAt', 'meterVersion', 'routerRateVersion']) {
      const value = actualUsage?.[key];
      if (typeof value === 'string' && value.length <= 200 && /^[\p{L}\p{N} _./:+-]+$/u.test(value)) usage[key] = value;
    }
    return { record, usage, usageRecorded: actualUsage != null, remoteLogsConnected: false };
  });

  app.get('/api/admin/platform-differences', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    const { rows } = await pool.query(`
      SELECT d.id, d.hold_id AS "holdId", d.account_id AS "accountId", d.app_id AS "appId", d.user_id AS "userId",
        d.region, d.currency, d.reason, d.expected_units::text AS "expectedUnits",
        d.settled_units::text AS "settledUnits", d.diff_units::text AS "diffUnits",
        d.details_json AS details, d.created_at AS "createdAt", ${recordedRoute} AS "routeId", ${reviewedBy} AS review
      FROM platform_cost_differences d JOIN credit_holds h ON h.id = d.hold_id
      LEFT JOIN route_limit_reviews m ON m.difference_id = d.id LEFT JOIN users u ON u.id = m.marked_by
      WHERE d.region = $1 AND d.currency = $2 AND (NOT $3::boolean OR m.difference_id IS NOT NULL)
      ORDER BY d.created_at DESC, d.id LIMIT 200`, [region, currency, request.query?.review === 'marked']);
    return { differences: rows };
  });

  app.post('/api/admin/platform-differences/:id/route-limit-review', write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    const { id } = request.params;
    if (!isUuid(id)) return reply.code(400).send({ error: 'invalid_difference' });
    const { rowCount } = await pool.query(`
      INSERT INTO route_limit_reviews (difference_id, route_id, marked_by)
      SELECT d.id, ${recordedRoute}, $4 FROM platform_cost_differences d JOIN credit_holds h ON h.id = d.hold_id
      WHERE d.id = $1 AND d.region = $2 AND d.currency = $3 AND ${recordedRoute} IS NOT NULL
      ON CONFLICT (difference_id) DO NOTHING`, [id, region, currency, request.auth.userId]);
    // Read in a new statement so a concurrent first writer is visible after ON CONFLICT waits for it.
    const { rows: [row] } = await pool.query(`
      SELECT ${reviewedBy} AS review FROM platform_cost_differences d
      LEFT JOIN route_limit_reviews m ON m.difference_id = d.id LEFT JOIN users u ON u.id = m.marked_by
      WHERE d.id = $1 AND d.region = $2 AND d.currency = $3`, [id, region, currency]);
    if (!row) return reply.code(404).send({ error: 'difference_not_found' });
    if (!row.review) return reply.code(409).send({ error: 'route_not_recorded' });
    return reply.code(rowCount ? 201 : 200).send({ review: row.review });
  });
}
