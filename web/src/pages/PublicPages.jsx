import React from 'react';
import { ArrowRight, CheckCircle2, Globe2, Layers, Shield, Sparkles } from 'lucide-react';
import { NavLink } from '../components/Layout.jsx';
export { DocsPage } from './DocsPage.jsx';

export function HomePage({ publicApps, regionInfo, session, onNavigate }) {
  const regionText = regionInfo?.region === 'us' ? '北美服务区 (US · USD)' : '中国大陆服务区 (CN · CNY)';
  return (
    <div className="mx-auto max-w-6xl space-y-12 px-4 py-12 sm:px-6">
      <section className="rounded-3xl border border-[#DEE8EC] bg-white p-8 shadow-xs sm:p-12">
        <div className="grid items-center gap-8 lg:grid-cols-[1.2fr_0.8fr]">
          <div className="space-y-5">
            <span className="inline-flex items-center gap-2 rounded-full bg-[#35C4A3]/15 px-3.5 py-1 text-xs font-semibold text-[#087F8C]">
              <Globe2 className="h-3.5 w-3.5" />
              {regionText} · 全云端模型网关直连
            </span>
            <h1 className="text-3xl font-bold tracking-tight text-[#142B35] sm:text-4xl">
              一个归一（UniHub）账户，统一管理全系 AI 应用的身份、钱包、席位与 API Key
            </h1>
            <p className="text-base leading-relaxed text-[#142B35]/75">
              个人开发与企业团队各自拥有独立现金账本与积分池；微信/支付宝与 Stripe 按区合规收款；
              面向聊天、生图、OCR 等云端 API 提供统一鉴权与可核对的逐笔预扣结算。
            </p>
            <div className="flex flex-wrap gap-3 pt-2">
              {session?.user ? (
                <NavLink
                  href="/console"
                  onNavigate={onNavigate}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#087F8C] px-5 py-3 text-sm font-semibold text-white hover:bg-[#066973]"
                >
                  进入个人 / 企业控制台
                  <ArrowRight className="h-4 w-4" />
                </NavLink>
              ) : (
                <>
                  <a
                    href="/register"
                    className="inline-flex items-center gap-2 rounded-xl bg-[#087F8C] px-5 py-3 text-sm font-semibold text-white hover:bg-[#066973]"
                  >
                    注册归一（UniHub）账号
                    <ArrowRight className="h-4 w-4" />
                  </a>
                  <a
                    href="/login"
                    className="inline-flex items-center gap-2 rounded-xl border border-[#087F8C] bg-white px-5 py-3 text-sm font-semibold text-[#087F8C] hover:bg-[#F3F8FA]"
                  >
                    已有账号登录
                  </a>
                </>
              )}
              <NavLink
                href="/docs"
                onNavigate={onNavigate}
                className="inline-flex items-center gap-2 rounded-xl border border-[#DEE8EC] bg-[#F3F8FA] px-5 py-3 text-sm font-semibold text-[#142B35] hover:border-[#087F8C]"
              >
                查看应用接入与 API 文档
              </NavLink>
            </div>
          </div>
          <div className="rounded-2xl border border-[#DEE8EC] bg-[#F3F8FA] p-6 space-y-4">
            <div className="flex items-center gap-3">
              <img src="/assets/unihub-icon-v1.png" alt="归一 UniHub" className="h-10 w-10 rounded-xl" />
              <div>
                <div className="text-sm font-bold text-[#142B35]">可追溯双账户账本</div>
                <div className="text-xs text-[#142B35]/65">百万分之一积分精度 · 不可变版本快照</div>
              </div>
            </div>
            <ul className="space-y-2.5 text-sm text-[#142B35]/80">
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#087F8C]" />
                <span>个人订阅升档 / 月转年按未用基础积分精确折算返还现金</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#087F8C]" />
                <span>企业按应用独立分席位、设成员周期上限，并发分配零超配</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#087F8C]" />
                <span>统一模型目录与按次两层锁版结算，拒绝隐藏 Truncation</span>
              </li>
            </ul>
          </div>
        </div>
      </section>

      <section className="grid gap-6 md:grid-cols-3">
        {[
          {
            icon: Shield,
            title: '双区强隔离身份与账库',
            desc: '中国大陆区（CNY + 微信/支付宝）与北美区（USD + Stripe）账库、凭证与回调严格物理与校验隔离。',
          },
          {
            icon: Layers,
            title: '版本化商品与 4D 模型定价',
            desc: '每次单卡上架/下架仅影响对应卡片；历史订单与在途预扣始终绑定成交或授权瞬间的不可变快照。',
          },
          {
            icon: Sparkles,
            title: '全云端多模态 API 统一网关',
            desc: '百炼文本向量、重排、VL 多模态向量、DeepSeek 4.1 Flash 聊天、Seedream 5.5 生图与 PaddleOCR-VL 1.6 文档解析同一 API Key 通行。',
          },
        ].map((item) => (
          <div key={item.title} className="rounded-2xl border border-[#DEE8EC] bg-white p-6">
            <item.icon className="mb-3 h-6 w-6 text-[#087F8C]" />
            <h2 className="mb-2 text-base font-bold text-[#142B35]">{item.title}</h2>
            <p className="text-sm leading-relaxed text-[#142B35]/70">{item.desc}</p>
          </div>
        ))}
      </section>

      <section className="space-y-4">
        <h2 className="text-lg font-bold text-[#142B35]">已接入归一（UniHub）生态应用</h2>
        {publicApps.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#DEE8EC] bg-white p-6 text-sm text-[#142B35]/65">
            平台尚未启用公开展示应用，运营可在管理后台登记 SuperWagie 或 DocFlow AI。
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {publicApps.map((app) => (
              <div key={app.id} className="rounded-2xl border border-[#DEE8EC] bg-white p-5">
                <div className="text-base font-bold text-[#142B35]">{app.name}</div>
                <p className="mt-1 text-sm text-[#142B35]/70">{app.description || '支持归一（UniHub）统一登录与积分计费'}</p>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export function AboutPage() {
  return (
    <div className="mx-auto max-w-4xl space-y-8 px-4 py-10 sm:px-6">
      <div className="space-y-2">
        <h1 className="text-2xl font-bold text-[#142B35]">关于归一（UniHub）与开源组件声明</h1>
        <p className="text-sm text-[#142B35]/75">归一（UniHub）致力于以透明、可审计、可独立演进的微核架构支撑多应用身份、计费与全云端模型网关接入。</p>
      </div>
      <section className="rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-3 text-sm text-[#142B35]/80">
        <h2 className="text-base font-bold text-[#142B35]">开源组件与许可证合规说明</h2>
        <p>归一（UniHub）核心后端采用独立业务服务与版本化内网协议设计，底层依赖或按需集成以下开源软件并严格保留其版权声明与许可证：</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>身份认证服务基于 <strong>Logto OSS</strong>（MPL-2.0），按部署区独立签发身份。</li>
          <li>模型网关侧基于 <strong>LLMRouter / New API 衍生网关组件</strong>（AGPL-3.0），保留上游 <code className="font-mono text-xs">NOTICE</code> 与署名，面向对应网络用户提供匹配运行版本的完整对应源码。</li>
          <li>企业对账与出账按需适配 <strong>Lago OSS</strong>（AGPL-3.0），通过异步防抖队列隔离运行。</li>
        </ul>
      </section>
    </div>
  );
}

export function BrandPage() {
  const swatches = [
    { name: '主青色 Primary Teal', hex: '#087F8C', bgClass: 'bg-[#087F8C]' },
    { name: '辅薄荷 Mint Accent', hex: '#35C4A3', bgClass: 'bg-[#35C4A3]' },
    { name: '深海灰 Dark Ink', hex: '#142B35', bgClass: 'bg-[#142B35]' },
    { name: '浅冰底 Surface', hex: '#F3F8FA', bgClass: 'bg-[#F3F8FA]' },
    { name: '边框灰 Border', hex: '#DEE8EC', bgClass: 'bg-[#DEE8EC]' },
  ];
  return (
    <div className="mx-auto max-w-4xl space-y-8 px-4 py-10 sm:px-6">
      <div className="space-y-2">
        <h1 className="text-2xl font-bold text-[#142B35]">归一（UniHub）品牌与视觉规范</h1>
        <p className="text-sm leading-relaxed text-[#142B35]/75">
          产品中文名称为 <strong>归一</strong>，英文名称为 <strong>UniHub</strong>（区分大小写）。中文界面使用“归一”，双语展示使用“归一（UniHub）”。圆角 U 表达统一入口，中心薄荷节点表达个人、团队及多款产品围绕同一身份与账户中心连接。
        </p>
      </div>
      <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        <div className="rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-4">
          <div className="text-xs font-semibold text-[#142B35]/60">中英文横版主标志</div>
          <div className="flex h-16 items-center">
            <img src="/assets/unihub-logo-cn-v1.png" alt="UniHub · 归一 中英文横版主标志" className="h-9 w-auto max-w-full object-contain" />
          </div>
          <p className="text-xs text-[#142B35]/65">中文站点顶栏、控制台与认证页标准组合，以薄荷圆点自然连接英文与定制几何中文“归一”。</p>
        </div>
        <div className="rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-4">
          <div className="text-xs font-semibold text-[#142B35]/60">英文横版标志</div>
          <div className="flex h-16 items-center">
            <img src="/assets/unihub-logo-v1.png" alt="UniHub 英文横版标志" className="h-14 w-auto max-w-full object-contain" />
          </div>
          <p className="text-xs text-[#142B35]/65">适用于纯英文界面、国际站点与对外开发文档场景。</p>
        </div>
        <div className="rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-4">
          <div className="text-xs font-semibold text-[#142B35]/60">方形图标徽标</div>
          <div className="flex h-16 items-center">
            <img src="/assets/unihub-icon-v1.png" alt="归一 UniHub 方形图标" className="h-11 w-11 rounded-xl" />
          </div>
          <p className="text-xs text-[#142B35]/65">用于 Favicon、页脚徽标与紧凑型收起导航。</p>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-5">
        {swatches.map((s) => (
          <div key={s.hex} className="rounded-xl border border-[#DEE8EC] bg-white p-3">
            <div className={`mb-2 h-14 rounded-lg border border-[#DEE8EC] ${s.bgClass}`} />
            <div className="text-xs font-semibold text-[#142B35]">{s.name}</div>
            <div className="font-mono text-xs text-[#142B35]/65">{s.hex}</div>
          </div>
        ))}
      </div>
      <div className="rounded-2xl border border-[#DEE8EC] bg-white p-5 space-y-2 text-xs text-[#142B35]/75">
        <div className="text-sm font-semibold text-[#142B35]">标识使用规范</div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>✓ 保持原始纵横比与安全留白；中文文案统一用「归一」，双语用「归一（UniHub）」。</div>
          <div>✗ 禁止拉伸变形、更换字体或添加投影渐变；保持中英文大小写规范。</div>
        </div>
      </div>
      <div className="rounded-2xl border border-[#DEE8EC] bg-white p-5 space-y-3 text-xs text-[#142B35]/75">
        <div className="flex items-center justify-between gap-2">
          <div className="text-sm font-semibold text-[#142B35]">quukk 旗下平台与产品品牌规范</div>
          <a href="/en/brand/" className="font-medium text-[#087F8C] hover:underline">English Brand Guide →</a>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-2 leading-relaxed">
          <a href="https://www.quukk.com/brand.html" className="text-[#087F8C] hover:underline">quukk 品牌与标志</a>
          <a href="https://www.superwagie.com/brand/" className="text-[#087F8C] hover:underline">犇马 SuperWagie 品牌与标志</a>
          <a href="https://agentwiki.quukk.com/brand/" className="text-[#087F8C] hover:underline">天枢 AgentWiki 品牌与标志</a>
          <a href="https://www.xuangene.com/brand/" className="text-[#087F8C] hover:underline">璇玑 XuanGene 品牌与标志</a>
          <a href="https://www.quukk.com/brands/knowisp/" className="text-[#087F8C] hover:underline">灵犀 Knowisp 品牌与标志</a>
          <a href="https://agentsbb.quukk.com/brand/" className="text-[#087F8C] hover:underline">虾说 AgentsBB 品牌与标志</a>
          <a href="https://tender.quukk.com/brand/" className="text-[#087F8C] hover:underline">估界 Tender Radar 品牌与标志</a>
          <a href="https://biddinginfo.quukk.com/brand/" className="text-[#087F8C] hover:underline">标讯雷达 BiddingInfo 品牌与标志</a>
          <a href="https://llmrouter.quukk.com/brand/" className="text-[#087F8C] hover:underline">万流 LLMRouter 品牌与标志</a>
          <a href="https://apirouter.quukk.com/brand/" className="text-[#087F8C] hover:underline">百源 APIRouter 品牌与标志</a>
        </div>
      </div>
    </div>
  );
}
