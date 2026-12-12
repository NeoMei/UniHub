import React, { useEffect, useState } from 'react';
import { Boxes, Check, Lock } from 'lucide-react';

const STORAGE_KEY = 'unihub.console.selectedAppId';

export function readSavedAppId(publicApps = []) {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const saved = window.sessionStorage.getItem(STORAGE_KEY);
      if (saved && publicApps.some((app) => app.id === saved)) {
        return saved;
      }
    }
  } catch {
    // Ignore storage access errors in restricted webviews or SSR.
  }
  return '';
}

export function rememberPreferredAppId(appId) {
  if (!appId) return;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(STORAGE_KEY, appId);
    }
  } catch {
    // Ignore storage write errors.
  }
}

export function usePreferredAppId(publicApps = [], handoffAppId = '') {
  // Always initialize deterministically from props so SSR and hydrateRoot match identically.
  const [appId, setAppId] = useState(handoffAppId ?? publicApps[0]?.id ?? '');

  useEffect(() => {
    if (handoffAppId) {
      setAppId(handoffAppId);
      return;
    }
    const saved = readSavedAppId(publicApps);
    if (saved) {
      setAppId((current) => (current === saved ? current : saved));
    } else if (!appId && publicApps[0]?.id) {
      setAppId(publicApps[0].id);
    }
  }, [publicApps, handoffAppId]);

  function selectAppId(nextId) {
    setAppId(nextId);
    if (!handoffAppId && nextId) {
      rememberPreferredAppId(nextId);
    }
  }

  return [appId, selectAppId];
}

export function formatAppSubtitle(description) {
  const cleaned = String(description || '')
    .replace(/\s*[（(]https?:\/\/[^)）]+[)）]\s*$/i, '')
    .trim();
  return cleaned || '支持归一（UniHub）统一登录与计费';
}

export function getAppMonogram(name) {
  const raw = String(name || '').trim();
  if (!raw) return 'AP';
  if (/[\u4e00-\u9fff]/.test(raw)) {
    return raw.slice(0, 1);
  }
  const words = raw.split(/[\s_-]+/).filter(Boolean);
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }
  const capitals = raw.replace(/[^A-Z]/g, '');
  if (capitals.length >= 2) {
    return capitals.slice(0, 2);
  }
  return raw.slice(0, 2).toUpperCase();
}

export function ConnectedAppSwitcher({
  apps = [],
  value = '',
  onChange,
  disabled = false,
  variant = 'cards',
  label = '选择接入应用',
  hint = '点击任意应用卡片即可切换查看',
  lockedHint = '当前由来源应用交接锁定',
  allOption = null,
  renderBadge = null,
}) {
  function handleSelect(nextId) {
    if (disabled && nextId !== value) return;
    if (nextId !== 'all') {
      rememberPreferredAppId(nextId);
    }
    onChange?.(nextId);
  }

  if (!apps.length && !allOption) {
    return (
      <div className="rounded-2xl border border-dashed border-[#DEE8EC] bg-white px-4 py-3.5 text-xs text-[#536D77]">
        平台暂未启用公开接入应用。
      </div>
    );
  }

  if (variant === 'pills') {
    return (
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#536D77]">
            <Boxes aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[#087F8C]" />
            <span>{label}</span>
            <span className="rounded-full bg-[#087F8C]/10 px-2 py-0.5 text-[11px] font-semibold text-[#087F8C]">
              已接入 {apps.length} 款
            </span>
          </div>
          {disabled && (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#087F8C]">
              <Lock aria-hidden="true" className="h-3 w-3" />
              {lockedHint}
            </span>
          )}
        </div>

        <div
          role="radiogroup"
          aria-label={label}
          className="flex flex-wrap items-center gap-2"
        >
          {allOption && (
            <button
              type="button"
              role="radio"
              aria-checked={value === allOption.id}
              disabled={disabled && value !== allOption.id}
              onClick={() => handleSelect(allOption.id)}
              className={`inline-flex max-w-full items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                value === allOption.id
                  ? 'border-[#087F8C] bg-[#087F8C] text-white shadow-xs'
                  : 'border-[#DEE8EC] bg-[#F6FAFB] text-[#142B35] hover:border-[#087F8C]/60 hover:bg-white disabled:cursor-not-allowed disabled:opacity-55'
              }`}
            >
              <span className="truncate">{allOption.label}</span>
            </button>
          )}

          {apps.map((app) => {
            const active = value === app.id;
            const badge = renderBadge ? renderBadge(app, active) : null;
            return (
              <button
                key={app.id}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={disabled && !active}
                title={formatAppSubtitle(app.description)}
                onClick={() => handleSelect(app.id)}
                className={`inline-flex max-w-full items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? 'border-[#087F8C] bg-[#087F8C] text-white shadow-xs'
                    : 'border-[#DEE8EC] bg-[#F6FAFB] text-[#142B35] hover:border-[#087F8C]/60 hover:bg-white disabled:cursor-not-allowed disabled:opacity-55'
                }`}
              >
                <span className="truncate">{app.name}</span>
                {badge}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <section className="rounded-2xl border border-[#DEE8EC] bg-white p-4 sm:p-5 space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <Boxes aria-hidden="true" className="h-4 w-4 shrink-0 text-[#087F8C]" />
          <span className="text-sm font-bold text-[#142B35]">{label}</span>
          <span className="rounded-full bg-[#087F8C]/10 px-2.5 py-0.5 text-xs font-semibold text-[#087F8C]">
            已接入 {apps.length} 款应用
          </span>
        </div>
        {disabled ? (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-[#087F8C]">
            <Lock aria-hidden="true" className="h-3.5 w-3.5" />
            {lockedHint}
          </span>
        ) : (
          <span className="text-xs text-[#536D77]">{hint}</span>
        )}
      </div>

      <div
        role="radiogroup"
        aria-label={label}
        className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3"
      >
        {apps.map((app) => {
          const active = value === app.id;
          const subtitle = formatAppSubtitle(app.description);
          const badge = renderBadge ? renderBadge(app, active) : null;
          return (
            <button
              key={app.id}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={disabled && !active}
              onClick={() => handleSelect(app.id)}
              className={`group flex min-w-0 items-start gap-3 rounded-xl border p-3 text-left transition ${
                active
                  ? 'border-[#087F8C] bg-[#F2FAF9] ring-1 ring-[#087F8C]'
                  : 'border-[#DEE8EC] bg-white hover:border-[#087F8C]/50 hover:bg-[#F8FCFD] disabled:cursor-not-allowed disabled:opacity-55'
              }`}
            >
              <span
                aria-hidden="true"
                className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-xs font-bold tracking-tight transition ${
                  active
                    ? 'bg-[#087F8C] text-white'
                    : 'bg-[#F3F8FA] text-[#087F8C] group-hover:bg-[#087F8C]/15'
                }`}
              >
                {getAppMonogram(app.name)}
              </span>

              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-1.5">
                  <span className="truncate text-sm font-bold text-[#142B35]">
                    {app.name}
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1">
                    {badge}
                    {active && (
                      <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-[#087F8C] text-white">
                        <Check aria-hidden="true" className="h-2.5 w-2.5 stroke-[3]" />
                      </span>
                    )}
                  </span>
                </span>
                <span className="mt-0.5 block truncate text-xs text-[#536D77]">
                  {subtitle}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
