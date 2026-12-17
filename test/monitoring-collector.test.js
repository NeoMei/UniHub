import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCollector } from '../src/monitoring/collector.js';
import { internalAuth, issueToken, maxAgeMs } from '../src/monitoring/protocol.js';

test('durable transitions, offline retries, no per-report auth calls, expiry and reconnection', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'monitor-'));
  t.after(() => rm(dir, { recursive: true }));
  const key = randomBytes(32).toString('hex');
  const appId = randomUUID();
  const ref = randomBytes(32).toString('base64url');
  const config = { key, hashKey: randomBytes(32).toString('hex'), path: join(dir, 'state.db'),
    token: 'test', hub: 'https://hub.invalid', capture: 'https://posthog.invalid', compatibility: false };
  let now = Date.now(), offline = false, pulls = 0;
  const calls = [];
  const options = {
    clock: () => now,
    fetchImpl: async (url, opts) => {
      if (url === config.hub + '/internal/monitoring/grants') {
        pulls++;
        assert.equal(opts.headers.authorization, internalAuth(key, 'grants'));
        if (offline) throw new Error('offline');
        return Response.json({ at: now, grants: [{ source: 'backend', appId, ref, name: 'Test', revision: 1,
          policy: { runtime: true, faults: true, analytics: false, replay: false, events: [] } }] });
      }
      assert.equal(url, config.capture + '/batch/');
      calls.push(JSON.parse(opts.body).batch);
      if (calls.length === 1) throw new Error('timeout');
      return Response.json({ status: 1 });
    },
  };
  let c = createCollector(config, options);
  t.after(() => c.app.close());
  const token = issueToken(key, ref).token;
  const payload = { platform: 'esp32', installationId: randomUUID(), version: '1.0', fault: null };
  const send = async () => (await c.app.inject({ method: 'POST', url: '/api/apps/monitoring/report',
    headers: { authorization: 'Bearer ' + token }, payload })).statusCode;
  const summary = async () => (await c.app.inject({ url: '/internal/summary',
    headers: { authorization: internalAuth(key, 'summary') } })).json();
  await Promise.all([c.refresh(), c.refresh()]);
  assert.equal(pulls, 1);
  offline = true;
  await assert.rejects(c.refresh(), /offline/);
  const results = await Promise.all(Array.from({ length: 100 }, send));
  assert.ok(results.every(x => x === 204));
  assert.equal(pulls, 2);
  assert.equal((await summary()).pending, 1);
  await assert.rejects(c.deliver(), /timeout/);
  now += maxAgeMs;
  assert.equal(await send(), 503);
  assert.equal(await c.deliver(), 0);
  await c.app.close();
  c = createCollector(config, options);
  assert.equal(await send(), 503);
  offline = false;
  now += 16 * 60000;
  await c.refresh();
  assert.equal((await summary()).applications[0].recent, 0);
  assert.equal(await send(), 204);
  assert.equal((await summary()).pending, 2);
  await Promise.all([c.deliver(), c.deliver()]);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0][0], calls[1][0]);
  assert.equal(calls[1][1].properties.reconnected, true);
  assert.equal((await summary()).pending, 0);
  now += 3600_000;
  await c.refresh();
  assert.equal(await send(), 401);
  now += 91 * 86400_000;
  c.prune();
  await c.refresh();
  assert.deepEqual((await summary()).instances, []);
});

test('a failed batch rolls back both state and outbox before replying to any sender', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const { openStore } = await import('../src/monitoring/store.js');
  const dir = await mkdtemp(join(tmpdir(), 'monitor-rollback-'));
  const path = join(dir, 'state.db');
  const storage = openStore(path, randomBytes(32).toString('hex'));
  const audit = new DatabaseSync(path);
  t.after(async () => {
    audit.close();
    storage.close();
    await rm(dir, { recursive: true });
  });
  const appId = randomUUID();
  const apps = new Map([[appId, 'Example']]);
  const report = version => ({
    grant: { appId, source: 'backend' }, now: Date.now(),
    body: { installationId: randomUUID(), platform: 'server', version, fault: null },
  });
  audit.exec(`CREATE TRIGGER fail_second BEFORE INSERT ON outbox
    WHEN (SELECT count(*) FROM outbox) > 0 BEGIN SELECT RAISE(ABORT,'test'); END;`);
  const batch = [report('1.0'), report('2.0')];
  assert.throws(() => storage.recordBatch(batch));
  assert.equal(storage.summary(apps, Date.now()).instances.length, 0);
  assert.equal(storage.queued(), 0);
  audit.exec('DROP TRIGGER fail_second');
  assert.deepEqual(storage.recordBatch(batch), [204, 204]);
  assert.equal(storage.queued(), 2);
});
