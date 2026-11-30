import { BillingError } from '../billing/errors.js';

function regionalChannels(region) {
  return region === 'us' ? ['stripe'] : ['wechat', 'alipay'];
}

function settingKey(region, channel) {
  return `payments.${region}.${channel}.enabled`;
}

export async function readChannelPolicy(pool, region) {
  const channels = regionalChannels(region);
  const { rows } = await pool.query('SELECT key, value_json FROM runtime_settings WHERE key = ANY($1::text[])', [
    channels.map(channel => settingKey(region, channel)),
  ]);
  const disabled = new Set(rows.filter(row => row.value_json === false).map(row => row.key));
  return Object.fromEntries(channels.map(channel => [channel, !disabled.has(settingKey(region, channel))]));
}

export async function choosePaymentChannel(pool, region, requested) {
  const policy = await readChannelPolicy(pool, region);
  if (requested != null && !Object.hasOwn(policy, requested)) throw new BillingError('invalid_payment_order', 400);
  const channel = requested ?? Object.keys(policy).find(key => policy[key]);
  if (!channel || !policy[channel]) throw new BillingError('payment_channel_disabled', 503);
  return channel;
}

export function registerChannelPolicy(app, pool, write, isPlatformOperator, region) {
  app.post('/api/admin/payment-channels/:provider', write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    const { provider } = request.params;
    const enabled = request.body?.enabled;
    if (!regionalChannels(region).includes(provider) || typeof enabled !== 'boolean') {
      return reply.code(400).send({ error: 'invalid_channel_policy' });
    }
    await pool.query(`
      INSERT INTO runtime_settings (key, value_json, updated_by) VALUES ($1, to_jsonb($2::boolean), $3)
      ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json,
        updated_by = EXCLUDED.updated_by, updated_at = statement_timestamp()`,
    [settingKey(region, provider), enabled, request.auth.userId]);
    return { provider, enabled };
  });
}
