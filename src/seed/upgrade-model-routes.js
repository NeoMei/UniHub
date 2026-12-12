import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { readConfig } from '../config.js';
import { transaction } from '../database.js';
import { deepSeekFlashRoute } from '../commerce/deepseek-pricing.js';
import { validateRoutePricingPublishInput } from '../commerce/validation.js';

const replacements = new Map([
  ['volc:seedream-4.0', { modelId: 'doubao-seedream-5-5-261028', routeId: 'volc:doubao-seedream-5-5-261028', meterVersion: 'm_volc_seedream_55_v1' }],
  ['baidu:paddleocr-vl', { modelId: 'PaddleOCR-VL-1.8', routeId: 'baidu:PaddleOCR-VL-1.8', meterVersion: 'm_baidu_ocr_18_v1' }],
  ['baidu:PaddleOCR-VL-1.6', { modelId: 'PaddleOCR-VL-1.8', routeId: 'baidu:PaddleOCR-VL-1.8', meterVersion: 'm_baidu_ocr_18_v1' }],
]);

const superWagieAudioRoutes = (currency) => {
  const isUsd = currency === 'USD';
  return [
    {
      modelId: 'qwen3-tts-flash',
      routeId: 'ali:qwen3-tts-flash',
      operation: 'speech',
      unit: '1K 字符',
      minBillableQty: '0.01',
      meterVersion: 'm_ali_tts_flash_v1',
      routerRateVersion: 'r_ali_v1',
      baseAmountDecimal: isUsd ? '0.014' : '0.08',
      unihubMultiplier: '1.15',
    },
    {
      modelId: 'qwen3-asr-flash',
      routeId: 'ali:qwen3-asr-flash',
      operation: 'transcription',
      unit: '秒',
      minBillableQty: '1',
      meterVersion: 'm_ali_asr_flash_v1',
      routerRateVersion: 'r_ali_v1',
      baseAmountDecimal: isUsd ? '0.000035' : '0.00022',
      unihubMultiplier: '1.15',
    },
  ];
};

const args = process.argv.slice(2);
if (args.some(arg => arg !== '--dry-run')) throw new Error('Expected --dry-run or no arguments');
const dryRun = args.includes('--dry-run');
const config = readConfig(process.env);
const pool = new pg.Pool({ connectionString: config.databaseUrl });
try {
  await transaction(pool, async db => {
    await db.query('LOCK TABLE route_pricing_versions IN SHARE ROW EXCLUSIVE MODE');
    const { rows } = await db.query(`
      SELECT DISTINCT ON (app_id, account_kind) v.*, a.name
      FROM route_pricing_versions v JOIN apps a ON a.id = v.app_id
      WHERE v.region = $1 AND v.effective_at <= now() AND a.enabled = true
      ORDER BY app_id, account_kind, effective_at DESC`, [config.region]);
    for (const v of rows) {
      const ids = new Set(v.routes_snapshot.map(r => r.routeId));
      const routes = v.routes_snapshot.flatMap(r => {
        const to = replacements.get(r.routeId);
        if (!to) return [r];
        return ids.has(to.routeId) ? [] : [{ ...r, ...to }];
      });
      const addedRoutes = [];
      if (v.name === 'SuperWagie' && v.currency === 'CNY' && !ids.has(deepSeekFlashRoute.routeId)) {
        const prior = v.routes_snapshot.find(r => r.modelId.toLowerCase() === 'deepseek-v4-flash');
        const next = { ...deepSeekFlashRoute, entitlementFilter: prior?.entitlementFilter ?? null };
        routes.push(next);
        addedRoutes.push(next);
      }
      if (v.name === 'SuperWagie') {
        for (const audioRoute of superWagieAudioRoutes(v.currency)) {
          if (!ids.has(audioRoute.routeId)) {
            const next = { ...audioRoute };
            routes.push(next);
            addedRoutes.push(next);
          }
        }
      }
      if (JSON.stringify(routes) === JSON.stringify(v.routes_snapshot)) continue;
      if (addedRoutes.length > 0) {
        const parsed = validateRoutePricingPublishInput({
          routes: addedRoutes, accountKind: v.account_kind, creditsPerCurrency: v.credits_per_currency, fxVersion: v.fx_version,
        });
        if (parsed.error) throw new Error(parsed.error);
        for (let i = 0; i < addedRoutes.length; i++) {
          Object.assign(addedRoutes[i], parsed.value.routes[i]);
        }
      }
      const { rows: [operator] } = await db.query(`
        SELECT user_id FROM oidc_identities WHERE issuer = $1 AND subject = ANY($2)
        ORDER BY user_id LIMIT 1`, [config.issuer.href, [...config.operatorSubjects]]);
      if (!operator) throw new Error('A registered deployment operator is required to publish pricing');
      if (dryRun) {
        console.log(v.name, v.account_kind, 'would publish', routes.map(r => r.modelId).join(', '));
        continue;
      }
      const id = randomUUID();
      await db.query(`INSERT INTO route_pricing_versions
        (id, version_code, app_id, account_kind, region, currency, effective_at, credits_per_currency,
         fx_version, routes_snapshot, published_by)
        VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp(),$7,$8,$9::jsonb,$10)`,
      [id, 'rate_' + id, v.app_id, v.account_kind, v.region, v.currency,
        v.credits_per_currency, v.fx_version, JSON.stringify(routes), operator.user_id]);
      console.log(v.name, v.account_kind, 'published', id);
    }
  });
} finally {
  await pool.end();
}
