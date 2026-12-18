import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import fastify from "fastify";
import { readConfig } from "../src/config.js";
import { registerDeviceAuth, requireDeviceGrant } from "../src/device-auth.js";
import { registerNativeDeviceAuth } from "../src/native-device-auth.js";

const superwagieId = "909e1319-20f9-492c-a659-5d3d24bdcf9a";
const tenderId = "2bb25304-cd2a-48a8-9a98-2671adcd53be";
const biddingId = "a31542d1-3f55-4b1c-b8ad-22b714bd0e24";
const unknownId = "11111111-1111-4111-8111-111111111111";

const baseEnv = {
  UNIHUB_ORIGIN: "https://unihub.quukk.com",
  LOGTO_ISSUER: "https://auth.quukk.com/oidc",
  LOGTO_CLIENT_ID: "client",
  LOGTO_CLIENT_SECRET: "secret",
  UNIHUB_SESSION_KEY: randomBytes(32).toString("base64url"),
  DATABASE_URL: "postgresql://localhost/unihub",
  UNIHUB_REGION: "cn",
  UNIHUB_CURRENCY: "CNY",
};

test("readConfig parses UNIHUB_NATIVE_APP_IDS and always includes deviceAppId", () => {
  const defaultCfg = readConfig(baseEnv);
  assert.deepEqual([...defaultCfg.nativeAppIds], [superwagieId]);

  const multiCfg = readConfig({
    ...baseEnv,
    UNIHUB_NATIVE_APP_IDS: ` ${tenderId.toUpperCase()} , ${biddingId} `,
  });
  assert.equal(multiCfg.deviceAppId, superwagieId);
  assert.deepEqual([...multiCfg.nativeAppIds], [superwagieId, tenderId, biddingId]);

  assert.throws(
    () => readConfig({ ...baseEnv, UNIHUB_NATIVE_APP_IDS: "not-a-uuid" }),
    /UNIHUB_NATIVE_APP_IDS/
  );
});

test("registerNativeDeviceAuth and requireDeviceGrant honor multi-app nativeAppIds allowlist", async (t) => {
  const enabledApps = new Map([
    [superwagieId, { name: "SuperWagie", enabled: true }],
    [tenderId, { name: "Tender Radar", enabled: true }],
    [biddingId, { name: "BiddingInfo", enabled: false }],
  ]);
  let authorized = true;
  const tenderToken = randomBytes(32).toString("base64url");
  const tenderTokenHash = createHash("sha256").update(tenderToken).digest();

  const pool = {
    async query(sql, params = []) {
      if (sql.includes("SELECT 1 FROM apps WHERE id = $1 AND enabled")) {
        const entry = enabledApps.get(params[0]);
        return { rowCount: entry?.enabled ? 1 : 0, rows: entry?.enabled ? [{ "?column?": 1 }] : [] };
      }
      if (sql.includes("FROM device_authorizations d") && sql.includes("d.app_id = ANY($2::uuid[])")) {
        const [tokenHash, allowedIds] = params;
        if (Buffer.compare(tokenHash, tenderTokenHash) === 0 && allowedIds.includes(tenderId)) {
          return {
            rowCount: 1,
            rows: [{
              grantId: "00000000-0000-4000-8000-000000000001",
              appId: tenderId,
              appName: "Tender Radar",
              accountId: "00000000-0000-4000-8000-000000000002",
              accountKind: "personal",
              accountName: "个人账户",
              memberRole: null,
              userId: "00000000-0000-4000-8000-000000000003",
              sessionId: "00000000-0000-4000-8000-000000000004",
              issuer: "https://auth.quukk.com/oidc",
              subject: "sub-1",
              encryptedOidcTokens: null,
              name: "Alice",
              email: "alice@example.com",
              phone: "8613800138000",
              expiresAt: new Date("2099-01-01T00:00:00Z"),
              accessTier: "paid",
              profileSharing: true,
              appAuthorized: authorized,
            }],
          };
        }
        return { rowCount: 0, rows: [] };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  };

  const app = fastify();
  t.after(() => app.close());

  const nativeAppIds = new Set([superwagieId, tenderId, biddingId]);
  const sessionKey = randomBytes(32);
  registerDeviceAuth(app, pool, {
    deviceAppId: superwagieId,
    nativeAppIds,
    origin: new URL("https://unihub.quukk.com"),
    sessionKey,
    readUserSession: async () => null,
    write: {},
  });
  registerNativeDeviceAuth(app, pool, {
    deviceAppId: superwagieId,
    nativeAppIds,
    origin: new URL("https://unihub.quukk.com"),
    issuer: new URL("https://auth.quukk.com/oidc"),
    callback: new URL("https://unihub.quukk.com/auth/callback"),
    sessionKey,
    region: "cn",
    readCapabilities: async () => ({
      registrationEnabled: true,
      signIn: { methods: [{ identifier: "phone", password: false, verificationCode: true }] },
      signUp: { identifiers: ["phone"], password: true, verify: true },
      forgotPassword: { email: false, phone: true },
      passwordPolicy: { minLength: 8, maxLength: 256, characterTypesMin: 2 },
    }),
    createAttempt: async () => { throw new Error("unused"); },
    exchangeAuthorization: async () => { throw new Error("unused"); },
    createPortalSession: async () => { throw new Error("unused"); },
  });

  // Allowed + enabled extra app succeeds
  const okTender = await app.inject({ method: "GET", url: `/api/device/native/methods?appId=${tenderId}` });
  assert.equal(okTender.statusCode, 200);

  // Default deviceAppId still succeeds
  const okDefault = await app.inject({ method: "GET", url: `/api/device/native/methods?appId=${superwagieId}` });
  assert.equal(okDefault.statusCode, 200);

  // Disabled app in allowlist is rejected
  const disabledRes = await app.inject({ method: "GET", url: `/api/device/native/methods?appId=${biddingId}` });
  assert.equal(disabledRes.statusCode, 400);

  // Unlisted app is rejected
  const unknownRes = await app.inject({ method: "GET", url: `/api/device/native/methods?appId=${unknownId}` });
  assert.equal(unknownRes.statusCode, 400);

  // Bearer token issued for Tender Radar resolves via /api/device/session with Tender Radar provider
  const sessRes = await app.inject({
    method: "GET",
    url: "/api/device/session",
    headers: { authorization: `Bearer ${tenderToken}` },
  });
  assert.equal(sessRes.statusCode, 200);
  const sessBody = sessRes.json();
  assert.equal(sessBody.user.email, "alice@example.com");
  assert.deepEqual(sessBody.provider, { id: "tender-radar", name: "Tender Radar" });
  assert.equal(sessBody.appId, undefined);
  const scoped = appId => app.inject({
    method: "GET", url: "/api/device/session?appId=" + appId,
    headers: { authorization: `Bearer ${tenderToken}` },
  });
  assert.deepEqual((await scoped(tenderId.toUpperCase())).json(), { ...sessBody, appId: tenderId });
  for (const appId of [superwagieId, "", "invalid", tenderId + "&appId=" + superwagieId]) {
    const mismatch = await scoped(appId);
    assert.equal(mismatch.statusCode, 403);
    assert.deepEqual(mismatch.json(), { error: "app_forbidden" });
  }
  authorized = false;
  assert.equal((await scoped(tenderId)).statusCode, 403);
});

test("POST /api/device/exchange mints an independent target-app device token and isolates logout & store appId", async (t) => {
  const agentWikiId = "d92f8b92-3602-406d-b472-c6c79a416b16";
  const apps = new Map([
    [superwagieId, { id: superwagieId, name: "SuperWagie", enabled: true }],
    [agentWikiId, { id: agentWikiId, name: "AgentWiki", enabled: true }],
    [biddingId, { id: biddingId, name: "BiddingInfo", enabled: false }],
  ]);

  const superwagieToken = randomBytes(32).toString("base64url");
  const superwagieHashHex = createHash("sha256").update(superwagieToken).digest("hex");
  const sessionExpiry = new Date(Date.now() + 2 * 3600_000);
  const grantsById = new Map();
  const grantsByHash = new Map();
  const userAppAuths = new Set([`00000000-0000-4000-8000-000000000003:${superwagieId}`]);
  const profileGrants = new Set([`00000000-0000-4000-8000-000000000003:${superwagieId}`]);
  let exchangeCount = 0;

  const initialGrant = {
    grantId: "00000000-0000-4000-8000-000000000001",
    appId: superwagieId,
    accountId: "00000000-0000-4000-8000-000000000002",
    userId: "00000000-0000-4000-8000-000000000003",
    sessionId: "00000000-0000-4000-8000-000000000004",
    state: "issued",
    tokenHashHex: superwagieHashHex,
    expiresAt: new Date(Date.now() + 3600_000),
    profileSharing: true,
  };
  grantsById.set(initialGrant.grantId, initialGrant);
  grantsByHash.set(superwagieHashHex, initialGrant);

  const client = {
    async query(sql, params = []) {
      if (
        sql.startsWith("BEGIN")
        || sql.startsWith("COMMIT")
        || sql.startsWith("ROLLBACK")
        || sql.includes("pg_advisory_xact_lock")
        || sql.startsWith("DELETE FROM device_authorizations WHERE expires_at")
        || sql.startsWith("SELECT id FROM accounts WHERE id = $1 FOR SHARE")
      ) {
        return { rowCount: 1, rows: [{ id: params[0] }] };
      }
      if (sql.includes("WHERE source_hash = $1 AND created_at > statement_timestamp() - interval '1 minute'")) {
        return { rowCount: 1, rows: [{ full: exchangeCount >= 30 }] };
      }
      if (sql.includes("FROM device_authorizations d") && sql.includes("d.app_id = ANY($2::uuid[])")) {
        const [tokenHash, allowedIds] = params;
        const g = grantsByHash.get(tokenHash.toString("hex"));
        const appRow = g ? apps.get(g.appId) : null;
        if (!g || g.state !== "issued" || !appRow?.enabled || !allowedIds.includes(g.appId)) {
          return { rowCount: 0, rows: [] };
        }
        return {
          rowCount: 1,
          rows: [{
            grantId: g.grantId,
            appId: g.appId,
            appName: appRow.name,
            accountId: g.accountId,
            userId: g.userId,
            sessionId: g.sessionId,
            issuer: "https://auth.quukk.com/oidc",
            subject: "sub-1",
            encryptedOidcTokens: null,
            name: "MeiXueFeng",
            email: "xuefeng.mei@quukk.com",
            phone: "",
            expiresAt: new Date(Math.min(g.expiresAt.getTime(), sessionExpiry.getTime())),
            accessTier: "paid",
            profileSharing: g.profileSharing,
            appAuthorized: userAppAuths.has(`${g.userId}:${g.appId}`),
          }],
        };
      }
      if (sql.includes("FROM device_authorizations d") && sql.includes("WHERE d.id = $1 AND d.state = 'issued'")) {
        const g = grantsById.get(params[0]);
        const appRow = g ? apps.get(g.appId) : null;
        if (!g || g.state !== "issued" || !appRow?.enabled) return { rowCount: 0, rows: [] };
        return {
          rowCount: 1,
          rows: [{
            id: g.grantId,
            sessionId: g.sessionId,
            userId: g.userId,
            expiresAt: new Date(Math.min(g.expiresAt.getTime(), sessionExpiry.getTime())),
            profileSharing: g.profileSharing,
          }],
        };
      }
      if (sql.includes("SELECT id, name FROM apps WHERE id = $1 AND enabled FOR SHARE")) {
        const appRow = apps.get(params[0]);
        return appRow?.enabled ? { rowCount: 1, rows: [appRow] } : { rowCount: 0, rows: [] };
      }
      if (sql.includes("INSERT INTO user_app_authorizations")) {
        userAppAuths.add(`${params[0]}:${params[1]}`);
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes("INSERT INTO device_profile_grants")) {
        profileGrants.add(`${params[0]}:${params[1]}`);
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes("INSERT INTO device_authorizations")) {
        exchangeCount += 1;
        const [id, appId, , , , sessionId, userId, accountId, tokenHash, profileSharing, expiresAt] = params;
        const tokenHashHex = tokenHash.toString("hex");
        const created = {
          grantId: id,
          appId,
          accountId,
          userId,
          sessionId,
          state: "issued",
          tokenHashHex,
          expiresAt,
          profileSharing,
        };
        grantsById.set(id, created);
        grantsByHash.set(tokenHashHex, created);
        return { rowCount: 1, rows: [{ expiresAt }] };
      }
      if (sql.includes("UPDATE device_authorizations SET state = 'denied'")) {
        const tokenHashHex = params[0].toString("hex");
        const g = grantsByHash.get(tokenHashHex);
        if (g) {
          g.state = "denied";
          grantsByHash.delete(tokenHashHex);
        }
        return { rowCount: g ? 1 : 0, rows: [] };
      }
      throw new Error(`Unexpected SQL in exchange test: ${sql}`);
    },
    release() {},
  };

  const pool = {
    query: (sql, params) => client.query(sql, params),
    connect: async () => client,
  };

  const app = fastify();
  t.after(() => app.close());

  registerDeviceAuth(app, pool, {
    deviceAppId: superwagieId,
    nativeAppIds: new Set([superwagieId, agentWikiId, biddingId]),
    origin: new URL("https://unihub.quukk.com"),
    sessionKey: randomBytes(32),
    readUserSession: async () => null,
    write: {},
  });

  // 1. Missing bearer -> 401
  assert.equal(
    (await app.inject({ method: "POST", url: "/api/device/exchange", payload: { appId: agentWikiId } })).statusCode,
    401,
  );

  // 2. Malformed body / unlisted app / disabled app -> 400
  assert.deepEqual(
    (await app.inject({
      method: "POST",
      url: "/api/device/exchange",
      headers: { authorization: `Bearer ${superwagieToken}` },
      payload: { appId: agentWikiId, extra: true },
    })).json(),
    { error: "invalid_request" },
  );
  assert.deepEqual(
    (await app.inject({
      method: "POST",
      url: "/api/device/exchange",
      headers: { authorization: `Bearer ${superwagieToken}` },
      payload: { appId: unknownId },
    })).json(),
    { error: "invalid_app" },
  );
  assert.deepEqual(
    (await app.inject({
      method: "POST",
      url: "/api/device/exchange",
      headers: { authorization: `Bearer ${superwagieToken}` },
      payload: { appId: biddingId },
    })).json(),
    { error: "invalid_app" },
  );

  // 3. Same-app exchange is a zero-insert fast path (exchanged: false)
  const sameRes = await app.inject({
    method: "POST",
    url: "/api/device/exchange",
    headers: { authorization: `Bearer ${superwagieToken}` },
    payload: { appId: superwagieId.toUpperCase() },
  });
  assert.equal(sameRes.statusCode, 200);
  assert.equal(sameRes.json().exchanged, false);
  assert.equal(sameRes.json().appId, superwagieId);
  assert.equal(sameRes.json().accessToken, superwagieToken);
  assert.equal(exchangeCount, 0);

  // 4. Cross-app exchange mints an AgentWiki-scoped token (exchanged: true)
  const crossRes = await app.inject({
    method: "POST",
    url: "/api/device/exchange",
    headers: { authorization: `Bearer ${superwagieToken}` },
    payload: { appId: agentWikiId },
  });
  assert.equal(crossRes.statusCode, 200);
  const crossBody = crossRes.json();
  assert.equal(crossBody.status, "issued");
  assert.equal(crossBody.exchanged, true);
  assert.equal(crossBody.appId, agentWikiId);
  assert.deepEqual(crossBody.provider, { id: "agentwiki", name: "AgentWiki" });
  assert.notEqual(crossBody.accessToken, superwagieToken);
  assert.match(crossBody.accessToken, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(exchangeCount, 1);
  assert.ok(profileGrants.has(`00000000-0000-4000-8000-000000000003:${agentWikiId}`));

  // 5. Exchanged AgentWiki token resolves with AgentWiki provider via /api/device/session
  const awSess = await app.inject({
    method: "GET",
    url: "/api/device/session",
    headers: { authorization: `Bearer ${crossBody.accessToken}` },
  });
  assert.equal(awSess.statusCode, 200);
  assert.deepEqual(awSess.json().provider, { id: "agentwiki", name: "AgentWiki" });

  // 6. Logging out the exchanged AgentWiki token leaves the SuperWagie device token alive
  const logoutAw = await app.inject({
    method: "POST",
    url: "/api/device/logout",
    headers: { authorization: `Bearer ${crossBody.accessToken}` },
  });
  assert.equal(logoutAw.statusCode, 204);
  assert.equal(
    (await app.inject({
      method: "GET",
      url: "/api/device/session",
      headers: { authorization: `Bearer ${crossBody.accessToken}` },
    })).statusCode,
    401,
  );
  assert.equal(
    (await app.inject({
      method: "GET",
      url: "/api/device/session",
      headers: { authorization: `Bearer ${superwagieToken}` },
    })).statusCode,
    200,
  );

  // 7. Rate limit guard (>= 30 exchanges/min) returns 429 slow_down
  exchangeCount = 30;
  const rateLimited = await app.inject({
    method: "POST",
    url: "/api/device/exchange",
    headers: { authorization: `Bearer ${superwagieToken}` },
    payload: { appId: agentWikiId },
  });
  assert.equal(rateLimited.statusCode, 429);
  assert.equal(rateLimited.headers["retry-after"], "60");
  assert.deepEqual(rateLimited.json(), { error: "slow_down" });
});
