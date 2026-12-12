import React, { useEffect, useState } from 'react';
import { apiRequest } from '../lib/api.js';

export function GatewayEndpoint({ example = false, gateway = 'llmrouter' }) {
  const [origin, setOrigin] = useState(undefined);
  const isApiRouter = gateway === 'apirouter';
  useEffect(() => {
    let version = 0;
    setOrigin(undefined);
    async function refresh() {
      const current = ++version;
      const endpoint = isApiRouter
        ? '/api/public/gateway-endpoint?gateway=apirouter'
        : '/api/public/gateway-endpoint';
      try {
        const { data } = await apiRequest(endpoint);
        if (current === version) setOrigin(data.origin ?? null);
      } catch {
        if (current === version) setOrigin(null);
      }
    }
    refresh();
    window.addEventListener('focus', refresh);
    return () => { version++; window.removeEventListener('focus', refresh); };
  }, [isApiRouter]);
  if (!origin) return <p role="status">{origin === null ? '接入地址暂不可用。' : '正在读取接入地址…'}</p>;
  if (example) {
    return (
      <pre className="overflow-x-auto rounded-xl bg-[#142B35] p-4 text-xs leading-relaxed text-[#F3F8FA]">
        {isApiRouter
          ? `curl -s -X POST ${origin}/v1/bidding/projects/search \\\n  -H "Authorization: Bearer uh_live_your_unified_api_key" \\\n  -H "Content-Type: application/json" \\\n  -d '{"keyword":"资产评估","page":1}'`
          : `curl -s ${origin}/v1/models \\\n  -H "Authorization: Bearer uh_live_your_unified_api_key"`}
      </pre>
    );
  }
  if (isApiRouter) {
    return (
      <dl className="space-y-2 text-sm">
        <div><dt>REST API 接入基址</dt><dd><code>{origin}/v1</code></dd></div>
        <div><dt>Streamable HTTP MCP 服务端点</dt><dd><code>{origin}/mcp</code></dd></div>
      </dl>
    );
  }
  return <dl className="space-y-2 text-sm">
    <div><dt>OpenAI 兼容 Base URL</dt><dd><code>{origin}/v1</code></dd></div>
    <div><dt>多模态与 OCR 根地址</dt><dd><code>{origin}</code></dd></div>
  </dl>;
}
