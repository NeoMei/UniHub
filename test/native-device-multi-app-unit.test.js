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
              userId: "00000000-0000-4000-8000-000000000003",
              sessionId: "00000000-0000-4000-8000-000000000004",
              issuer: "https://auth.quukk.com/oidc",
              subject: "sub-1",
              encryptedOidcTokens: null,
              name: "Alice",
              email: "alice@example.com",
              phone: "8613800138000",
              expiresAt: new Date(Date.now() + 3600_000),
              accessTier: "paid",
              profileSharing: true,
              appAuthorized: true,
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
});
