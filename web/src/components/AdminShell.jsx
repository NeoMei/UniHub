import React, { useEffect, useRef } from 'react';
import { Blocks, CreditCard, FileCheck2, LayoutDashboard, LogOut, Package, Server, SlidersHorizontal } from 'lucide-react';
import { adminGroups } from '../lib/admin-navigation.js';
import { NavLink } from './Layout.jsx';

const icons = {
  overview: LayoutDashboard, apps: Blocks, products: Package, routes: SlidersHorizontal,
  reconciliation: FileCheck2, subsystems: Server, payments: CreditCard,
};

export function AdminShell({ page, session, appId, kind, onNavigate, children }) {
  const groups = adminGroups(session, appId, kind);
  const scope = session.isPlatformOperator ? '全平台与全部应用' : session.operatorApps?.map(app => app.name).join('、');
  const name = session.user?.name || session.user?.email || session.user?.id;
  const navRef = useRef(null);
  useEffect(() => {
    const nav = navRef.current;
    const current = nav.querySelector('[aria-current="page"]');
    if (current && nav.scrollWidth > nav.clientWidth) {
      const offset = current.getBoundingClientRect().left - nav.getBoundingClientRect().left;
      if (offset < 0 || offset + current.offsetWidth > nav.clientWidth) nav.scrollLeft += offset;
    }
  }, [page]);
  return (
    <div className="operator-shell">
      <header className="operator-topbar">
        <div className="operator-brand">
          <NavLink href="/" onNavigate={onNavigate}><img src="/assets/unihub-logo-v1.png" alt="归一 UniHub" /></NavLink>
          <div className="operator-brand-meta">
            <div><strong>归一 · 统一身份与账户中心</strong> <span className="operator-region">{session.region} / {session.currency}</span></div>
            <div className="operator-site-links"><NavLink href="/" onNavigate={onNavigate}>产品主页</NavLink><NavLink href="/docs" onNavigate={onNavigate}>使用手册</NavLink><NavLink href="/about" onNavigate={onNavigate}>关于</NavLink></div>
          </div>
        </div>
        <div className="operator-user">
          {scope && <div className="operator-scope"><strong>{session.isPlatformOperator ? '平台管理员' : '应用运营'}</strong><span>权限范围</span><b>{scope}</b></div>}
          <span className="operator-avatar" aria-hidden="true">{Array.from(name || 'U')[0]}</span>
          <span className="operator-identity">{name}</span>
          <NavLink href="/console" onNavigate={onNavigate}>返回门户</NavLink>
          <form method="post" action="/logout"><input type="hidden" name="csrf" value={session.csrf || ''} /><button type="submit" aria-label="退出登录" title="退出登录"><LogOut size={16} /></button></form>
        </div>
      </header>
      <div className="operator-body">
        <aside className="operator-sidebar">
          <nav ref={navRef} aria-label="运营后台导航">
            {groups.map(group => (
              <div key={group.label || 'overview'} className="operator-nav-group">
                {group.label && <h2>{group.label}</h2>}
                {group.items.map(item => {
                  const Icon = icons[item.page];
                  return <NavLink key={item.page} href={item.href} onNavigate={onNavigate} active={page === item.page} className="operator-nav-item"><Icon size={16} aria-hidden="true" />{item.label}</NavLink>;
                })}
              </div>
            ))}
          </nav>
        </aside>
        <main className="operator-content">{children}</main>
      </div>
      <footer className="operator-footer"><span>UniHub 运维视图</span>{session.isPlatformOperator && <a href="/admin/integrations/subsystems#open-source-notice">开源合规声明与 NOTICE</a>}<span>{session.region} / {session.currency}</span></footer>
    </div>
  );
}
