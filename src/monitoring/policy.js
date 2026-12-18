export const initialPolicy = {
  runtime: false, faults: false, analytics: false, replay: false,
  events: ['page_viewed', 'app_started', 'login_succeeded', 'workspace_opened',
    'session_created', 'message_sent', 'model_switched', 'app_updated', 'app_foreground'],
};

export function validPolicy(value) {
  if (!value || typeof value !== 'object' || Object.keys(value).some(k => !Object.hasOwn(initialPolicy, k))) return false;
  const { runtime, faults, analytics, replay, events } = value;
  return [runtime, faults, analytics, replay].every(x => typeof x === 'boolean')
    && (!faults || runtime) && (!replay || analytics)
    && Array.isArray(events) && events.length <= 40 && (!analytics || events.length > 0)
    && new Set(events).size === events.length
    && events.every(e => typeof e === 'string' && /^[a-z][a-z0-9_]{1,47}$/.test(e) && e !== 'instance_status');
}
