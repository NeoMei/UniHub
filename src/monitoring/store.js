import { createHmac, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { siteProbeVersion } from './protocol.js';

const minute = 60_000;
const day = 1440 * minute;
const stale = 15 * minute;

// One bounded writer, with no connections to any product or billing database.
// The status row and its transition event either both commit or both roll back.
export function openStore(path, key) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    PRAGMA busy_timeout=250;
    PRAGMA max_page_count=65536;
    CREATE TABLE IF NOT EXISTS instances (
      app TEXT NOT NULL, instance TEXT NOT NULL, source TEXT NOT NULL, platform TEXT NOT NULL,
      version TEXT NOT NULL, fault TEXT, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
      PRIMARY KEY(app,instance)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS instances_seen ON instances(last_seen);
    CREATE TABLE IF NOT EXISTS outbox (
      id TEXT PRIMARY KEY, app TEXT NOT NULL, created INTEGER NOT NULL, payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS outbox_created ON outbox(created);
    CREATE INDEX IF NOT EXISTS outbox_app ON outbox(app);
    CREATE TABLE IF NOT EXISTS activity (
      app TEXT PRIMARY KEY, last_seen INTEGER NOT NULL, event TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY, app TEXT NOT NULL, created INTEGER NOT NULL, payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_app ON events(app);
    CREATE INDEX IF NOT EXISTS events_created ON events(created);
  `);
  const statement = sql => db.prepare(sql);
  const previous = statement('SELECT platform,version,fault,last_seen FROM instances WHERE app=? AND instance=?');
  const installed = statement('SELECT count(*) AS n FROM instances WHERE app=?');
  const pending = statement('SELECT count(*) AS n FROM outbox WHERE app=?');
  const write = statement(`INSERT INTO instances VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(app,instance) DO UPDATE SET last_seen=excluded.last_seen,platform=excluded.platform,
      version=excluded.version,fault=excluded.fault`);
  const enqueue = statement('INSERT INTO outbox VALUES(?,?,?,?)');
  const ack = statement('DELETE FROM outbox WHERE id IN (SELECT value FROM json_each(?))');
  const batch = statement(`SELECT id,payload FROM outbox WHERE app IN (SELECT value FROM json_each(?))
    ORDER BY created,rowid LIMIT 100`);
  // Split checks before aggregation and pagination. A new checker installation
  // supersedes its predecessor without inflating the site's device count.
  const site = "(source='backend' AND platform='web' AND version=?)";
  const checks = statement(`SELECT app,last_seen,fault FROM (
    SELECT app,last_seen,fault,row_number() OVER(PARTITION BY app ORDER BY last_seen DESC,instance) AS rank
    FROM instances WHERE ${site}) WHERE rank=1`);
  const overview = statement(`SELECT app,count(*) AS total,sum(last_seen>=?) AS recent,
    count(fault) AS faults,max(last_seen) AS lastSeen FROM instances WHERE NOT ${site} GROUP BY app`);
  const list = statement(`SELECT app AS appId,substr(instance,1,12) AS instance,source,platform,version,fault,
    last_seen AS lastSeen FROM instances WHERE app IN (SELECT value FROM json_each(?))
    AND NOT ${site} ORDER BY last_seen DESC LIMIT 5000`);
  const backlog = statement('SELECT count(*) AS n FROM outbox');
  const expireEvents = statement('DELETE FROM outbox WHERE created<?');
  const expireInstances = statement('DELETE FROM instances WHERE last_seen<?');
  const expireAnalytics = statement('DELETE FROM events WHERE created<?');
  const expireActivity = statement('DELETE FROM activity WHERE last_seen<?');
  const latest = statement('SELECT app,last_seen,event FROM activity');
  const eventCount = statement('SELECT count(*) AS n FROM events WHERE app=?');
  const eventTotal = statement('SELECT count(*) AS n FROM events');
  const byApp = statement(`SELECT app,count(*) AS n FROM
    (SELECT app FROM outbox UNION ALL SELECT app FROM events) GROUP BY app`);
  const addEvent = statement('INSERT OR IGNORE INTO events VALUES(?,?,?,?)');
  const touch = statement('INSERT OR REPLACE INTO activity VALUES(?,?,?)');
  const analyticsBatch = statement('SELECT id,payload FROM events ORDER BY created,rowid LIMIT 100');
  const clearEvents = statement('DELETE FROM events WHERE id IN (SELECT value FROM json_each(?))');
  // A public event cannot assert a device status. Keep its storage quota, identifier
  // namespace and delivery capacity separate from authenticated reports.
  function recordEvents({ appId }, body, now) {
    const { anonymousId, platform, version, events } = body;
    if (eventCount.get(appId).n + events.length > 2000 || eventTotal.get().n + events.length > 20000) return 429;
    const digest = value => createHmac('sha256', key).update(JSON.stringify([appId, 'public', value])).digest('hex');
    const distinct = digest(anonymousId);
    for (const { name, id, at, seconds } of events) {
      const h = digest([anonymousId, id]);
      const uuid = [h.slice(0, 8), h.slice(8, 12), '4' + h.slice(13, 16), '8' + h.slice(17, 20), h.slice(20, 32)].join('-');
      const timestamp = new Date(Math.min(now, at)).toISOString();
      const added = addEvent.run(uuid, appId, now, JSON.stringify({
        event: name === 'page_viewed' ? '$pageview' : name, timestamp,
        properties: { distinct_id: distinct, app_id: appId, source: 'public_sdk', platform,
          app_version: version, ...(name === 'app_foreground' && { foreground_seconds: seconds }),
          $geoip_disable: true, $process_person_profile: false },
      }));
      if (added.changes) touch.run(appId, now, name);
    }
    return 204;
  }
  function record(grant, body, now) {
    const { appId, source, subject } = grant;
    const { installationId, platform, version, fault } = body;
    const instance = createHmac('sha256', key)
      .update(JSON.stringify([appId, source, subject, installationId.toLowerCase()])).digest('hex');
    const last = previous.get(appId, instance);
    if (!last && installed.get(appId).n >= 5000) return 429;
    const reconnected = !!last && last.last_seen < now - stale;
    const versionChanged = !!last && last.version !== version;
    const changed = !last || reconnected || versionChanged || last.fault !== fault || last.platform !== platform;
    if (changed && pending.get(appId).n >= 10000) return 429;
    write.run(appId, instance, source, platform, version, fault, now, now);
    if (changed) {
      enqueue.run(randomUUID(), appId, now, JSON.stringify({
        event: 'instance_status', timestamp: new Date(now).toISOString(),
        properties: {
          distinct_id: instance, app_id: appId, source, platform, app_version: version,
          first_seen: !last, reconnected, version_changed: versionChanged,
          recovered: !!last?.fault && fault === null, fault, has_fault: fault !== null,
          $process_person_profile: false, $geoip_disable: true,
        },
      }));
    }
    return 204;
  }

  // Resolve HTTP requests only after FULL synchronous commit. Repeated
  // installations in a burst see earlier writes in the same transaction.
  function recordBatch(items) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const statuses = items.map(({ grant, body, now, analytics }) =>
        (analytics ? recordEvents : record)(grant, body, now));
      db.exec('COMMIT');
      return statuses;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  function summary(apps, now) {
    const totals = new Map(overview.all(now - stale, siteProbeVersion).map(r => [r.app, r]));
    const sites = new Map(checks.all(siteProbeVersion).map(r => [r.app, {
      lastSeen: new Date(r.last_seen).toISOString(), recent: r.last_seen >= now - stale, fault: r.fault,
    }]));
    const seen = new Map(latest.all().map(r => [r.app,r]));
    const queued = new Map(byApp.all().map(r => [r.app,r.n]));
    const applications = [...apps].map(([id, name]) => {
      const t = totals.get(id);
      const last = seen.get(id);
      return { id, name, total: t?.total ?? 0, recent: t?.recent ?? 0, faults: t?.faults ?? 0,
        ...(sites.has(id) && { site: sites.get(id) }),
        pending: queued.get(id) ?? 0, lastEvent: last?.event ?? null,
        lastEventAt: last ? new Date(last.last_seen).toISOString() : null,
        lastSeen: t ? new Date(t.lastSeen).toISOString() : null };
    }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const instances = list.all(JSON.stringify([...apps.keys()]), siteProbeVersion).map(r =>
      ({ ...r, name: apps.get(r.appId), online: r.lastSeen >= now - stale, lastSeen: new Date(r.lastSeen).toISOString() }));
    return { applications, instances, pending: backlog.get().n + eventTotal.get().n };
  }

  return {
    recordBatch, summary,
    queued: () => backlog.get().n + eventTotal.get().n,
    batch: apps => batch.all(JSON.stringify([...apps.keys()])).map(r => ({ uuid: r.id, ...JSON.parse(r.payload) })),
    events: () => analyticsBatch.all().map(r => ({ uuid: r.id, ...JSON.parse(r.payload) })),
    acknowledge: (events, analytics = false) => (analytics ? clearEvents : ack).run(JSON.stringify(events.map(e => e.uuid))),
    prune(now) {
      expireEvents.run(now - 7 * day);
      expireAnalytics.run(now - 7 * day);
      expireInstances.run(now - 90 * day);
      expireActivity.run(now - 90 * day);
    },
    close: () => db.close(),
  };
}
