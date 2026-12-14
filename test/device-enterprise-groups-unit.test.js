import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import fastify from 'fastify';
import { registerDeviceAuth, requireDeviceGrant } from '../src/device-auth.js';
import { registerDeviceEnterpriseGroups } from '../src/enterprise-groups.js';

const superwagieId = '909e1319-20f9-492c-a659-5d3d24bdcf9a';
const knowispId = 'd5d870f8-71d9-4195-8ec6-42f56cb11082';
const personalAccountId = '10000000-0000-4000-8000-000000000001';
const enterpriseAccountId = '10000000-0000-4000-8000-000000000002';
const ownerUserId = '20000000-0000-4000-8000-000000000001';
const adminUserId = '20000000-0000-4000-8000-000000000002';
const memberUserId = '20000000-0000-4000-8000-000000000003';
const deptRdId = '30000000-0000-4000-8000-000000000001';
const deptSalesId = '30000000-0000-4000-8000-000000000002';
const teamAiId = '30000000-0000-4000-8000-000000000003';

function sha256Hex(token) {
  return createHash('sha256').update(token).digest('hex');
}

function buildHarness(t) {
  const tokens = {
    personal: randomBytes(32).toString('base64url'),
    owner: randomBytes(32).toString('base64url'),
    admin: randomBytes(32).toString('base64url'),
    member: randomBytes(32).toString('base64url'),
  };

  const accounts = new Map([
    [personalAccountId, { id: personalAccountId, kind: 'personal', name: '个人账户' }],
    [enterpriseAccountId, { id: enterpriseAccountId, kind: 'enterprise', name: '灵犀科技' }],
  ]);
  const users = new Map([
    [ownerUserId, { id: ownerUserId, name: '梅总', email: 'owner@example.test', phone: '' }],
    [adminUserId, { id: adminUserId, name: '管理员', email: 'admin@example.test', phone: '' }],
    [memberUserId, { id: memberUserId, name: '研发成员', email: 'member@example.test', phone: '' }],
  ]);
  const enterpriseMembers = new Map([
    [ownerUserId, { userId: ownerUserId, role: 'owner', accessTier: 'paid' }],
    [adminUserId, { userId: adminUserId, role: 'admin', accessTier: 'paid' }],
    [memberUserId, { userId: memberUserId, role: 'member', accessTier: 'paid' }],
  ]);
  const groups = [
    { id: teamAiId, accountId: enterpriseAccountId, name: 'AI 组', parentId: deptRdId },
    { id: deptSalesId, accountId: enterpriseAccountId, name: '市场部', parentId: null },
    { id: deptRdId, accountId: enterpriseAccountId, name: '研发部', parentId: null },
  ];
  const groupMembers = [
    { accountId: enterpriseAccountId, groupId: teamAiId, userId: memberUserId },
    { accountId: enterpriseAccountId, groupId: deptSalesId, userId: adminUserId },
  ];

  const grantsByHash = new Map([
    [sha256Hex(tokens.personal), { appId: knowispId, accountId: personalAccountId, userId: ownerUserId }],
    [sha256Hex(tokens.owner), { appId: knowispId, accountId: enterpriseAccountId, userId: ownerUserId }],
    [sha256Hex(tokens.admin), { appId: knowispId, accountId: enterpriseAccountId, userId: adminUserId }],
    [sha256Hex(tokens.member), { appId: knowispId, accountId: enterpriseAccountId, userId: memberUserId }],
  ]);

  const query = async (sql, params = []) => {
    const trimmed = sql.trim();
    if (trimmed === 'BEGIN' || trimmed === 'COMMIT' || trimmed === 'ROLLBACK') {
      return { rowCount: 0, rows: [] };
    }
    if (sql.includes('FROM device_authorizations d') && sql.includes('d.app_id = ANY($2::uuid[])')) {
      const [tokenHash, allowedIds] = params;
      const grant = grantsByHash.get(Buffer.from(tokenHash).toString('hex'));
      if (!grant || !allowedIds.includes(grant.appId)) return { rowCount: 0, rows: [] };
      const account = accounts.get(grant.accountId);
      const user = users.get(grant.userId);
      const membership = account.kind === 'enterprise' ? enterpriseMembers.get(grant.userId) : null;
      if (account.kind === 'enterprise' && !membership) return { rowCount: 0, rows: [] };
      return {
        rowCount: 1,
        rows: [{
          grantId: '40000000-0000-4000-8000-000000000001',
          appId: grant.appId,
          appName: 'Knowisp',
          accountId: account.id,
          accountKind: account.kind,
          accountName: account.name,
          memberRole: membership?.role ?? null,
          userId: user.id,
          sessionId: '50000000-0000-4000-8000-000000000001',
          issuer: 'https://auth.quukk.com/oidc',
          subject: user.id,
          encryptedOidcTokens: null,
          name: user.name,
          email: user.email,
          phone: user.phone,
          expiresAt: new Date(Date.now() + 3600_000),
          accessTier: membership?.accessTier ?? 'paid',
          profileSharing: true,
          appAuthorized: true,
        }],
      };
    }
    if (sql.includes("FROM accounts WHERE id = $1 AND kind = 'enterprise'")) {
      const account = accounts.get(params[0]);
      if (!account || account.kind !== 'enterprise') return { rowCount: 0, rows: [] };
      return { rowCount: 1, rows: [{ id: account.id, name: account.name }] };
    }
    if (sql.includes('SELECT role FROM enterprise_members')) {
      const member = enterpriseMembers.get(params[1]);
      if (params[0] !== enterpriseAccountId || !member) return { rowCount: 0, rows: [] };
      return { rowCount: 1, rows: [{ role: member.role }] };
    }
    if (sql.includes('WITH RECURSIVE visible(id, parent_id)')) {
      const [accountId, userId] = params;
      const joinedIds = new Set(
        groupMembers.filter(m => m.accountId === accountId && m.userId === userId).map(m => m.groupId),
      );
      const visibleIds = new Set(joinedIds);
      const byId = new Map(groups.filter(g => g.accountId === accountId).map(g => [g.id, g]));
      let grew = true;
      while (grew) {
        grew = false;
        for (const id of [...visibleIds]) {
          const parentId = byId.get(id)?.parentId;
          if (parentId && !visibleIds.has(parentId)) {
            visibleIds.add(parentId);
            grew = true;
          }
        }
      }
      const rows = [...visibleIds]
        .map(id => byId.get(id))
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
        .map(g => ({ id: g.id, name: g.name, parentId: g.parentId, joined: joinedIds.has(g.id) }));
      return { rowCount: rows.length, rows };
    }
    if (sql.includes('FROM enterprise_groups g WHERE g.account_id = $1')) {
      const [accountId] = params;
      const rows = groups
        .filter(g => g.accountId === accountId)
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
        .map(g => ({
          id: g.id,
          name: g.name,
          parentId: g.parentId,
          memberIds: groupMembers
            .filter(m => m.accountId === accountId && m.groupId === g.id)
            .map(m => m.userId)
            .sort(),
        }));
      return { rowCount: rows.length, rows };
    }
    if (sql.includes('FROM enterprise_members m JOIN users u ON u.id = m.user_id')) {
      const includeRole = sql.includes('m.role');
      const rows = [...enterpriseMembers.values()]
        .map(m => {
          const u = users.get(m.userId);
          return includeRole ? { id: u.id, name: u.name, role: m.role } : { id: u.id, name: u.name };
        })
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      return { rowCount: rows.length, rows };
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  };

  const pool = {
    query,
    async connect() {
      return { query, release() {} };
    },
  };

  const app = fastify();
  t.after(() => app.close());

  const nativeAppIds = new Set([superwagieId, knowispId]);
  registerDeviceAuth(app, pool, {
    deviceAppId: superwagieId,
    nativeAppIds,
    origin: new URL('https://unihub.quukk.com'),
    sessionKey: randomBytes(32),
    readUserSession: async () => null,
    write: {},
  });
  registerDeviceEnterpriseGroups(app, pool, { preHandler: requireDeviceGrant(pool) });

  return { app, tokens, enterpriseMembers };
}

test('GET /api/device/session returns accountKind, accountName, and memberRole for Knowisp tokens', async t => {
  const { app, tokens } = buildHarness(t);

  const personalRes = await app.inject({
    method: 'GET',
    url: '/api/device/session',
    headers: { authorization: `Bearer ${tokens.personal}` },
  });
  assert.equal(personalRes.statusCode, 200);
  const personal = personalRes.json();
  assert.equal(personal.accountKind, 'personal');
  assert.equal(personal.accountName, '个人账户');
  assert.equal(personal.memberRole, null);
  assert.deepEqual(personal.provider, { id: 'knowisp', name: 'Knowisp' });

  const ownerRes = await app.inject({
    method: 'GET',
    url: '/api/device/session',
    headers: { authorization: `Bearer ${tokens.owner}` },
  });
  assert.equal(ownerRes.statusCode, 200);
  assert.equal(ownerRes.json().accountKind, 'enterprise');
  assert.equal(ownerRes.json().accountName, '灵犀科技');
  assert.equal(ownerRes.json().memberRole, 'owner');

  const memberRes = await app.inject({
    method: 'GET',
    url: '/api/device/session',
    headers: { authorization: `Bearer ${tokens.member}` },
  });
  assert.equal(memberRes.statusCode, 200);
  assert.equal(memberRes.json().memberRole, 'member');
});

test('GET /api/device/enterprise/groups enforces personal rejection and owner/admin vs member scoping', async t => {
  const { app, tokens, enterpriseMembers } = buildHarness(t);

  // Unauthenticated
  assert.equal((await app.inject({ method: 'GET', url: '/api/device/enterprise/groups' })).statusCode, 401);

  // Personal account rejected with 403 enterprise_unavailable
  const personalRes = await app.inject({
    method: 'GET',
    url: '/api/device/enterprise/groups',
    headers: { authorization: `Bearer ${tokens.personal}` },
  });
  assert.equal(personalRes.statusCode, 403);
  assert.equal(personalRes.headers['cache-control'], 'private, no-store');
  assert.deepEqual(personalRes.json(), { error: 'enterprise_unavailable' });

  // Owner & Admin receive full department tree + memberIds + members with role (and no email/phone)
  for (const [token, expectedRole] of [[tokens.owner, 'owner'], [tokens.admin, 'admin']]) {
    const res = await app.inject({
      method: 'GET',
      url: '/api/device/enterprise/groups',
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    const body = res.json();
    assert.equal(body.accountId, enterpriseAccountId);
    assert.equal(body.accountName, '灵犀科技');
    assert.equal(body.memberRole, expectedRole);
    assert.equal(body.canManage, true);
    assert.deepEqual(body.groups, [
      { id: teamAiId, name: 'AI 组', parentId: deptRdId, memberIds: [memberUserId] },
      { id: deptSalesId, name: '市场部', parentId: null, memberIds: [adminUserId] },
      { id: deptRdId, name: '研发部', parentId: null, memberIds: [] },
    ]);
    assert.deepEqual(
      [...body.members].sort((a, b) => a.id.localeCompare(b.id)),
      [
        { id: ownerUserId, name: '梅总', role: 'owner' },
        { id: adminUserId, name: '管理员', role: 'admin' },
        { id: memberUserId, name: '研发成员', role: 'member' },
      ],
    );
    assert.ok(body.members.every(m => !Object.hasOwn(m, 'email') && !Object.hasOwn(m, 'phone')));
  }

  // Regular member only receives their joined groups + ancestor chain up to top-level department
  const memberRes = await app.inject({
    method: 'GET',
    url: '/api/device/enterprise/groups',
    headers: { authorization: `Bearer ${tokens.member}` },
  });
  assert.equal(memberRes.statusCode, 200);
  const memberBody = memberRes.json();
  assert.equal(memberBody.accountId, enterpriseAccountId);
  assert.equal(memberBody.accountName, '灵犀科技');
  assert.equal(memberBody.memberRole, 'member');
  assert.equal(memberBody.canManage, false);
  assert.equal(Object.hasOwn(memberBody, 'members'), false);
  assert.deepEqual(memberBody.groups, [
    { id: teamAiId, name: 'AI 组', parentId: deptRdId, joined: true },
    { id: deptRdId, name: '研发部', parentId: null, joined: false },
  ]);
  assert.ok(memberBody.groups.every(g => !Object.hasOwn(g, 'memberIds')));

  // Demoted admin immediately loses full directory access
  enterpriseMembers.get(adminUserId).role = 'member';
  const demotedRes = await app.inject({
    method: 'GET',
    url: '/api/device/enterprise/groups',
    headers: { authorization: `Bearer ${tokens.admin}` },
  });
  assert.equal(demotedRes.statusCode, 200);
  assert.equal(demotedRes.json().canManage, false);
  assert.equal(demotedRes.json().memberRole, 'member');
  assert.equal(Object.hasOwn(demotedRes.json(), 'members'), false);
  assert.deepEqual(demotedRes.json().groups, [
    { id: deptSalesId, name: '市场部', parentId: null, joined: true },
  ]);
});
