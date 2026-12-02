import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  formatInviteSender,
  inviteReturnTo,
  maskInviteEmail,
  maskInvitePhone,
  previewEnterpriseInvite,
  readInviteSenderAvatar,
  resolveInvitePagePreview,
} from '../src/billing/seats.js';
import { buildPageUrl } from '../src/portal.js';

const validToken = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEF';

test('maskInviteEmail and maskInvitePhone protect personal details while preserving verification context', () => {
  assert.equal(maskInviteEmail('a@acme.cn'), '*@acme.cn');
  assert.equal(maskInviteEmail('ab@acme.cn'), 'a*@acme.cn');
  assert.equal(maskInviteEmail('neo@quukk.com'), 'n***@quukk.com');
  assert.equal(maskInviteEmail('zhangsan@acme.cn'), 'zh***n@acme.cn');
  assert.equal(maskInviteEmail('not-an-email'), '');
  assert.equal(maskInvitePhone('13800138000'), '138****8000');
  assert.equal(maskInvitePhone('+8613800138000'), '+86138****8000');
  assert.equal(maskInvitePhone('abc'), '');
});

test('formatInviteSender formats inviter name, masked email hint, and role without duplication', () => {
  assert.deepEqual(
    formatInviteSender({ name: '张三', email: 'zhangsan@acme.cn', role: 'owner' }),
    { name: '张三', emailHint: 'zh***n@acme.cn', role: 'owner' },
  );
  assert.deepEqual(
    formatInviteSender({ name: 'neo@quukk.com', email: 'neo@quukk.com', role: 'admin' }),
    { name: 'n***@quukk.com', emailHint: null, role: 'admin' },
  );
  assert.deepEqual(
    formatInviteSender({ name: '13800138000', email: '', role: 'owner' }),
    { name: '138****8000', emailHint: null, role: 'owner' },
  );
  assert.deepEqual(
    formatInviteSender({ name: '', email: 'ops@acme.cn', role: 'admin' }),
    { name: 'o***@acme.cn', emailHint: null, role: 'admin' },
  );
  assert.deepEqual(
    formatInviteSender({ name: '', email: '', role: null }),
    { name: '企业管理员', emailHint: null, role: null },
  );
});

test('inviteReturnTo only accepts safe base64url invite paths and buildPageUrl preserves return_to', () => {
  const path = `/invite/${validToken}`;
  assert.equal(inviteReturnTo(path), path);
  for (const bad of [
    '/invite/short',
    `/invite/${validToken}?next=https://evil.test`,
    `/invite/${validToken}/../admin`,
    '//evil.test/invite/' + validToken,
    '/console/enterprise',
    '',
    null,
  ]) {
    assert.equal(inviteReturnTo(bad), null, String(bad));
  }
  assert.equal(
    buildPageUrl('/login', { returnTo: path }),
    `/login?return_to=${encodeURIComponent(path)}`,
  );
  assert.equal(
    buildPageUrl('/register', { returnTo: path }),
    `/register?return_to=${encodeURIComponent(path)}`,
  );
});

test('previewEnterpriseInvite and resolveInvitePagePreview return trust context only for active invites', async () => {
  const future = new Date(Date.now() + 86_400_000).toISOString();
  const past = new Date(Date.now() - 60_000).toISOString();
  const baseRow = {
    region: 'cn',
    role: 'member',
    access_tier: 'paid',
    expires_at: future,
    claimed_by: null,
    account_name: '星河科技有限公司',
    inviter_name: '林远',
    inviter_email: 'linyuan@xinghe.cn',
    inviter_avatar_available: true,
    inviter_profile_version: 3n,
    inviter_role: 'owner',
  };
  const mockPool = (rows) => ({ query: async () => ({ rows }) });

  const valid = await previewEnterpriseInvite(mockPool([baseRow]), { token: validToken, region: 'cn' });
  assert.deepEqual(valid, {
    status: 'valid',
    enterpriseName: '星河科技有限公司',
    inviter: {
      name: '林远',
      emailHint: 'li***n@xinghe.cn',
      role: 'owner',
      avatarAvailable: true,
      avatarUrl: `/api/invites/${validToken}/inviter-avatar?v=3`,
    },
    role: 'member',
    accessTier: 'paid',
    expiresAt: future,
  });

  const avatar = await readInviteSenderAvatar(
    mockPool([{ region: 'cn', expires_at: future, claimed_by: null, bytes: Buffer.from([1, 2, 3]), content_type: 'image/png' }]),
    { token: validToken, region: 'cn' },
  );
  assert.equal(avatar.contentType, 'image/png');
  assert.deepEqual(avatar.bytes, Buffer.from([1, 2, 3]));
  await assert.rejects(
    readInviteSenderAvatar(mockPool([{ region: 'cn', expires_at: past, claimed_by: null, bytes: Buffer.from([1]), content_type: 'image/png' }]), { token: validToken, region: 'cn' }),
    (err) => err.code === 'invite_expired' && err.status === 409,
  );

  // Non-active invites never leak enterprise or inviter details
  assert.deepEqual(
    await resolveInvitePagePreview(mockPool([]), { token: 'too-short', region: 'cn' }),
    { status: 'invalid' },
  );
  assert.deepEqual(
    await resolveInvitePagePreview(mockPool([]), { token: validToken, region: 'cn' }),
    { status: 'not_found' },
  );
  assert.deepEqual(
    await resolveInvitePagePreview(mockPool([{ ...baseRow, region: 'us' }]), { token: validToken, region: 'cn' }),
    { status: 'region_mismatch' },
  );
  assert.deepEqual(
    await resolveInvitePagePreview(mockPool([{ ...baseRow, claimed_by: 'u-1' }]), { token: validToken, region: 'cn' }),
    { status: 'already_claimed' },
  );
  assert.deepEqual(
    await resolveInvitePagePreview(mockPool([{ ...baseRow, expires_at: past }]), { token: validToken, region: 'cn' }),
    { status: 'expired' },
  );
});

test('SSR invite page renders enterprise, inviter, role, and return_to links cleanly', async () => {
  const { renderPage } = await import('../web/dist/server/entry-server.cjs');
  const expiresAt = '2026-12-09T09:00:00.000Z';
  const url = new URL(`/invite/${validToken}`, 'https://unihub.quukk.com');

  const anonHtml = renderPage({
    session: null,
    publicApps: [],
    regionInfo: { region: 'cn', currency: 'CNY' },
    invitePreview: {
      token: validToken,
      status: 'valid',
      enterpriseName: '星河科技有限公司',
      inviter: {
        name: '林远',
        emailHint: 'li***n@xinghe.cn',
        role: 'owner',
        avatarAvailable: true,
        avatarUrl: `/api/invites/${validToken}/inviter-avatar?v=3`,
      },
      role: 'member',
      accessTier: 'paid',
      expiresAt,
    },
  }, url);
  assert.match(anonHtml, /邀请你加入「星河科技有限公司」/);
  assert.match(anonHtml, /林远/);
  assert.match(anonHtml, /企业所有者/);
  assert.match(anonHtml, /li\*\*\*n@xinghe\.cn/);
  assert.ok(anonHtml.includes(`src="/api/invites/${validToken}/inviter-avatar?v=3"`));
  assert.match(anonHtml, /企业成员/);
  assert.match(anonHtml, /付费成员/);
  assert.ok(anonHtml.includes(`href="/login?return_to=${encodeURIComponent(`/invite/${validToken}`)}"`));
  assert.ok(anonHtml.includes(`href="/register?return_to=${encodeURIComponent(`/invite/${validToken}`)}"`));

  const signedInHtml = renderPage({
    session: {
      user: { id: 'u-2', name: '陈明', email: 'chenming@example.com' },
      accounts: [],
      csrf: 'csrf-1',
    },
    publicApps: [],
    regionInfo: { region: 'cn', currency: 'CNY' },
    invitePreview: {
      token: validToken,
      status: 'valid',
      enterpriseName: '星河科技有限公司',
      inviter: {
        name: '林远',
        emailHint: 'li***n@xinghe.cn',
        role: 'owner',
        avatarAvailable: true,
        avatarUrl: `/api/invites/${validToken}/inviter-avatar?v=3`,
      },
      role: 'admin',
      accessTier: 'free',
      expiresAt,
    },
  }, url);
  assert.match(signedInHtml, /当前登录账号/);
  assert.match(signedInHtml, /陈明/);
  assert.match(signedInHtml, /确认加入「星河科技有限公司」/);
  assert.match(signedInHtml, /企业管理员/);
  assert.match(signedInHtml, /免费成员/);

  const expiredHtml = renderPage({
    session: null,
    publicApps: [],
    regionInfo: { region: 'cn', currency: 'CNY' },
    invitePreview: { token: validToken, status: 'expired' },
  }, url);
  assert.match(expiredHtml, /该企业邀请链接已过期/);
  assert.doesNotMatch(expiredHtml, /星河科技有限公司/);
  assert.doesNotMatch(expiredHtml, /登录并接受邀请/);
});
