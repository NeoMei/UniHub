import React, { useEffect, useState } from 'react';
import { apiRequest } from '../lib/api.js';

export function GatewayEndpoint({ example = false }) {
  const [origin, setOrigin] = useState(undefined);
  useEffect(() => {
    let version = 0;
    async function refresh() {
      const current = ++version;
      try {
        const { data } = await apiRequest('/api/public/gateway-endpoint');
        if (current === version) setOrigin(data.origin ?? null);
      } catch {
        if (current === version) setOrigin(null);
      }
    }
    refresh();
    window.addEventListener('focus', refresh);
    return () => { version++; window.removeEventListener('focus', refresh); };
  }, []);
  if (!origin) return <p role="status">{origin === null ? '接入地址暂不可用。' : '正在读取接入地址…'}</p>;
  if (example) return <pre className="overflow-x-auto rounded-xl bg-[#142B35] p-4 text-xs leading-relaxed text-[#F3F8FA]">
    {`curl -s ${origin}/v1/models \\\n  -H "Authorization: Bearer uh_live_your_unified_api_key"`}
  </pre>;
  return <dl className="space-y-2 text-sm">
    <div><dt>OpenAI 兼容 Base URL</dt><dd><code>{origin}/v1</code></dd></div>
    <div><dt>多模态与 OCR 根地址</dt><dd><code>{origin}</code></dd></div>
  </dl>;
}
