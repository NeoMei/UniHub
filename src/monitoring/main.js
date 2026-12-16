import { createCollector, readCollectorConfig } from './collector.js';
import { refreshMs } from './protocol.js';

process.umask(0o077);
const collector = createCollector(readCollectorConfig(process.env));
const timers = [];
function schedule(name, task, interval) {
  const run = async () => {
    try { await task(); }
    catch { console.error('Monitoring task failed: ' + name); }
  };
  timers.push(setInterval(run, interval));
  void run();
}
await collector.app.listen({ host: '127.0.0.1', port: 14081 });
schedule('refresh grants', collector.refresh, refreshMs);
schedule('retention', collector.prune, 3600_000);
schedule('deliver batch', collector.deliver, 10_000);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
  for (const timer of timers) clearInterval(timer);
  await collector.app.close();
});
