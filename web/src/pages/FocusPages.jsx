import React, { useState } from 'react';
import { apiRequest } from '../lib/api.js';
import { NavLink } from '../components/Layout.jsx';

export function HandoffActions({ handoff }) {
  if (!handoff) return null;
  const product = [handoff.skuId, handoff.tierId].filter(Boolean).join(' · ');
  return (
    <section aria-label="外部应用交接" className="rounded-2xl border border-[#087F8C] bg-white p-5 space-y-4">
      <div className="text-sm text-[#142B35]">
        来源应用：<span className="font-semibold">{handoff.appName}</span>
        {product && <span className="ml-3 text-xs text-[#142B35]/65">商品上下文：<span className="font-mono">{product}</span></span>}
      </div>
      <div className="flex flex-wrap gap-3">
        <a href={handoff.returnUrl} className="rounded-xl bg-[#087F8C] px-4 py-2.5 text-sm font-semibold text-white">
          完成并返回来源应用
        </a>
        <a href={handoff.returnUrl} className="rounded-xl border border-[#DEE8EC] px-4 py-2.5 text-sm text-[#142B35]">
          取消并返回来源应用
        </a>
      </div>
    </section>
  );
}

export function InviteClaimPage({ token, session, onNavigate, onRefreshSession }) {
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  async function claim() {
    try {
      const res = await apiRequest(`/api/invites/${encodeURIComponent(token)}/claim`, {
        method: 'POST', csrf: session.csrf, body: {},
      });
      await onRefreshSession();
      setStatus(`已成功加入企业（身份：${res.data.role}），请切换到该企业账户并联系管理员分配应用席位。`);
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="mx-auto max-w-lg px-4 py-12">
      <div className="rounded-3xl border border-[#DEE8EC] bg-white p-8 space-y-5 shadow-xs">
        <img src="/assets/unihub-logo-v1.png" alt="UniHub" className="h-7 w-auto" />
        <h1 className="text-xl font-bold text-[#142B35]">企业邀请认领</h1>
        {!session?.user ? (
          <div className="space-y-4">
            <p className="text-sm text-[#142B35]/75">请先登录您的 UniHub 个人身份后完成企业邀请认领。</p>
            <div className="flex flex-wrap gap-3">
              <a href="/login" className="inline-block rounded-xl bg-[#087F8C] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#066973]">登录 UniHub</a>
              <a href="/register" className="inline-block rounded-xl border border-[#087F8C] bg-white px-5 py-2.5 text-sm font-semibold text-[#087F8C] hover:bg-[#F3F8FA]">注册新账号</a>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {status && <div className="rounded-xl bg-[#35C4A3]/15 p-3 text-sm">{status}</div>}
            {error && <div className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</div>}
            <div className="flex gap-3">
              <button type="button" onClick={claim} className="rounded-xl bg-[#087F8C] px-5 py-2.5 text-sm font-semibold text-white">
                确认加入企业
              </button>
              <NavLink href="/console/enterprise" onNavigate={onNavigate} className="rounded-xl border border-[#DEE8EC] px-4 py-2.5 text-sm">
                进入控制台
              </NavLink>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
