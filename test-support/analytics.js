import { shanghaiDay } from '../src/integrations/analytics-query.js';

// Synthetic HogQL results only for the isolated browser test provider.
export function analyticsFixture(sql) {
  const today = shanghaiDay(Date.now());
  const days = Number(/windowFunnel\((\d+)/.exec(sql)[1]) / 86400000;
  const results = [];
  const app = sql.includes("SELECT 'usage'");
  if (!app && days === 7) return { results: [
    ['counts', '', today, 13, 13, 0, 0, 0, 0, 0],
    ['total', '', 0, 0, 0, 0, 0, 0, 0, 0],
    ['event', '$pageview', 0, 13, 0, 0, 0, 0, 0, 0],
    ['funnel', '', 0, 0, 0, 0, 0, 0, 0, 0],
  ] };
  let pv = 0;
  for (let i = 0; i < days; i++) {
    const active = 115 + 3 * i + Math.round(32 * Math.sin(i * 1.1));
    results.push(['daily', '', today - days + i + 1, active, active * 3, active - 10, 16, 8, 6, 3]);
    if (app) results.push(['usage','', today - days + i + 1, active * 2, active * 357, active * 2, 0, 0, 0, 0]);
    pv += active * 3;
  }
  const visitors = 240 + days * 16;
  results.push(['total', '', 0, visitors, 720, pv, visitors - 35, 0, 0, 0],
    ['funnel', '', 0, visitors - 35, 226, 119, 0, 0, 0, 0]);
  if (!app) {
    for (const [name, count] of [['$pageview', pv], ['home_viewed', 3451], ['docs_viewed', 1732],
      ['pricing_viewed', 820], ['download_viewed', 531], ['visit_under_10s',1320],
      ['visit_10_to_60s',2935], ['visit_over_60s',1880], ['page_error',3]]) {
      results.push(['event', name, 0, count, 0, 0, 0, 0, 0, 0]);
    }
    return { results };
  }
  for (const [key, name, count, unique = 0] of [
    ['event', 'app_started', pv * 2 / 3, visitors], ['event', 'login_succeeded', 1897, 247],
    ['event', 'workspace_opened', 922, 142], ['event', 'session_created', 745, 112],
    ['event', 'message_sent', 2715, 95], ['event', 'model_switched', 239, 67],
    ['event', 'task_started', 426, 132], ['event', 'task_succeeded', 309, 109],
    ['event', 'mobile_observed', 271, 102], ['event', 'mobile_action_succeeded', 183, 72],
    ['event', 'mobile_batch_succeeded', 68, 47],
    ['platform', 'android', visitors - 180], ['platform', 'macos', 120], ['platform', 'ios', 60],
    ['app_version', '1.2.0', visitors - 124], ['app_version', '1.1.0', 124],
  ]) results.push([key, name, 0, count, unique, 0, 0, 0, 0, 0]);
  return { results };
}
