import React, { useEffect, useState } from 'react';
import { apiRequest, formatDateTime, formatMoney } from '../lib/api.js';
import { Header, Panel, PlatformPage } from './AdminOperations.jsx';

const CHANNEL_NAMES = {
  wechat: '微信收款',
  alipay: '支付宝收款',
};

const WITHDRAWAL_STATUS_LABELS = {
  pending: '待打款',
  paid: '已打款',
  rejected: '已驳回',
};

const COMMISSION_STATUS_LABELS = {
  pending: '待结算（7天保护期）',
  settled: '已结算',
  partially_reversed: '部分退费冲销',
  reversed: '已全额退费关闭',
};

const ADMIN_ERRORS = {
  partner_has_clawback_arrears_reject_first: '该合伙人存在退费待抵扣欠款，请先驳回此提现单以自动冲抵欠款，再由合伙人按剩余净额重新发起提现。',
  rejection_reason_required: '请填写驳回原因，以便合伙人核对修改收款信息。',
  withdrawal_not_pending: '该提现单已被处理，请刷新列表。',
  operator_required: '需要平台管理员权限。',
};

export function AdminAffiliatesPage({ session, onNavigate }) {
  return <PlatformPage session={session} onNavigate={onNavigate} view={AffiliatesAdminView} />;
}

function AffiliatesAdminView({ session }) {
  const [summary, setSummary] = useState(null);
  const [tab, setTab] = useState('withdrawals');
  const [withdrawalFilter, setWithdrawalFilter] = useState('pending');
  const [commissionFilter, setCommissionFilter] = useState('all');
  const [withdrawals, setWithdrawals] = useState([]);
  const [partners, setPartners] = useState([]);
  const [commissions, setCommissions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState('');
  const [previewQr, setPreviewQr] = useState(null);
  const [actionModal, setActionModal] = useState(null); // { kind: 'pay' | 'reject', withdrawal }
  const [payoutRefInput, setPayoutRefInput] = useState('');
  const [adminNoteInput, setAdminNoteInput] = useState('');
  const [copiedId, setCopiedId] = useState('');

  async function loadData() {
    setLoading(true);
    setError('');
    try {
      const [sumRes, wdRes, ptRes, cmRes] = await Promise.all([
        apiRequest('/api/admin/affiliates/summary'),
        apiRequest(`/api/admin/affiliates/withdrawals?status=${encodeURIComponent(withdrawalFilter)}`),
        apiRequest('/api/admin/affiliates/partners'),
        apiRequest(`/api/admin/affiliates/commissions?status=${encodeURIComponent(commissionFilter)}`),
      ]);
      setSummary(sumRes.data);
      setWithdrawals(wdRes.data?.withdrawals ?? []);
      setPartners(ptRes.data?.partners ?? []);
      setCommissions(cmRes.data?.commissions ?? []);
    } catch (err) {
      setError(ADMIN_ERRORS[err?.code] || '读取分销管理数据失败，请刷新重试。');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
  }, [withdrawalFilter, commissionFilter]);

  function copyAccount(id, text) {
    if (!text || !navigator.clipboard) return;
    navigator.clipboard.writeText(text).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? '' : prev)), 2000);
    }).catch(() => {});
  }

  function openAction(kind, withdrawal) {
    setActionModal({ kind, withdrawal });
    setPayoutRefInput('');
    setAdminNoteInput(
      kind === 'reject' && withdrawal.hasArrearsAlert
        ? '关联充值订单发生退费冲销，释放提现资金优先抵扣退费差额，请按抵扣后净可提余额重新提交。'
        : '',
    );
    setError('');
    setNotice('');
  }

  async function submitWithdrawalAction(e) {
    e.preventDefault();
    if (!actionModal) return;
    const { kind, withdrawal } = actionModal;
    if (kind === 'reject' && !adminNoteInput.trim()) {
      setError(ADMIN_ERRORS.rejection_reason_required);
      return;
    }
    setBusyId(withdrawal.id);
    setError('');
    setNotice('');
    try {
      if (kind === 'pay') {
        await apiRequest(`/api/admin/affiliates/withdrawals/${withdrawal.id}/mark-paid`, {
          method: 'POST',
          csrf: session.csrf,
          body: {
            payoutReference: payoutRefInput.trim(),
            adminNote: adminNoteInput.trim(),
          },
        });
        setNotice(`已确认提现单 ${withdrawal.withdrawalNo} 打款完成。`);
      } else {
        await apiRequest(`/api/admin/affiliates/withdrawals/${withdrawal.id}/reject`, {
          method: 'POST',
          csrf: session.csrf,
          body: {
            adminNote: adminNoteInput.trim(),
          },
        });
        setNotice(`已驳回提现单 ${withdrawal.withdrawalNo}，锁定资金已退回/冲抵欠款。`);
      }
      setActionModal(null);
      await loadData();
    } catch (err) {
      setError(ADMIN_ERRORS[err?.code] || '提现单操作失败，请刷新重试。');
    } finally {
      setBusyId('');
    }
  }

  async function togglePartnerStatus(partner) {
    const nextStatus = partner.status === 'active' ? 'suspended' : 'active';
    setBusyId(partner.id);
    setError('');
    setNotice('');
    try {
      await apiRequest(`/api/admin/affiliates/partners/${partner.id}`, {
        method: 'PATCH',
        csrf: session.csrf,
        body: { status: nextStatus },
      });
      setNotice(`已将合伙人 ${partner.referralCode} 状态更新为${nextStatus === 'active' ? '正常' : '已暂停'}。`);
      await loadData();
    } catch (err) {
      setError(ADMIN_ERRORS[err?.code] || '更新合伙人状态失败。');
    } finally {
      setBusyId('');
    }
  }

  const currency = summary?.currency || session.currency || 'CNY';

  return (
    <div className="admin-page ops-page">
      <Header
        title="分销与提现管理"
        description="核对分销合伙人提现申请、扫码/手动打款结单，以及审计全站 10% 现金充值分账与退费冲销流水"
      >
        <button type="button" className="admin-action" onClick={loadData}>
          刷新数据
        </button>
      </Header>

      {error && <p role="alert" className="ops-feedback warn">{error}</p>}
      {notice && <p role="status" className="ops-feedback">{notice}</p>}

      {summary && (
        <div className="ops-metrics">
          <div className="ops-metric">
            <span>待处理提现申请</span>
            <strong data-tone={summary.pendingWithdrawalCount > 0 ? 'warn' : 'good'}>
              {summary.pendingWithdrawalCount} 笔
            </strong>
            <small>待打款总额 {formatMoney(summary.pendingWithdrawalMinor, currency)}</small>
          </div>

          <div className="ops-metric">
            <span>分销合伙人与归因用户</span>
            <strong>{summary.partnerCount} 位合伙人</strong>
            <small>累计注册绑定 {summary.referredUserCount} 位新用户</small>
          </div>

          <div className="ops-metric">
            <span>待结算与可提现池</span>
            <strong>{formatMoney(summary.totalAvailableCommissionMinor, currency)}</strong>
            <small>7天保护期冻结中 {formatMoney(summary.totalPendingCommissionMinor, currency)}</small>
          </div>

          <div className="ops-metric">
            <span>累计已打款与退费待抵扣</span>
            <strong>{formatMoney(summary.totalWithdrawnMinor, currency)}</strong>
            <small>退费待抵扣欠款 {formatMoney(summary.totalArrearsMinor, currency)}</small>
          </div>
        </div>
      )}

      <div className="my-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setTab('withdrawals')}
          className={tab === 'withdrawals' ? 'admin-action primary' : 'admin-action'}
        >
          提现审核与打款{summary?.pendingWithdrawalCount > 0 ? `（待处理 ${summary.pendingWithdrawalCount}）` : ''}
        </button>
        <button
          type="button"
          onClick={() => setTab('partners')}
          className={tab === 'partners' ? 'admin-action primary' : 'admin-action'}
        >
          合伙人列表（{partners.length}）
        </button>
        <button
          type="button"
          onClick={() => setTab('commissions')}
          className={tab === 'commissions' ? 'admin-action primary' : 'admin-action'}
        >
          分销账单与退费审计
        </button>
      </div>

      {/* QR Image Preview Box */}
      {previewQr && (
        <Panel
          title={`收款二维码预览 · ${previewQr.withdrawalNo}（${CHANNEL_NAMES[previewQr.payoutChannel]}）`}
          note={`收款人：${previewQr.recipientName} · 账号：${previewQr.accountIdentifier} · 打款金额：${formatMoney(previewQr.amountMinor, previewQr.currency)}`}
          action={
            <button type="button" className="admin-action" onClick={() => setPreviewQr(null)}>
              关闭二维码
            </button>
          }
        >
          <div className="flex flex-col items-center justify-center py-4">
            <img
              src={previewQr.qrUrl}
              alt={`${previewQr.recipientName} 的收款二维码`}
              className="max-h-80 w-auto rounded-xl border border-[#DEE8EC] bg-white p-2"
            />
            <p className="mt-2 text-xs text-[#536D77]">
              请使用{previewQr.payoutChannel === 'wechat' ? '微信' : '支付宝'}扫码向 <strong>{previewQr.recipientName}</strong> 转账{' '}
              <strong>{formatMoney(previewQr.amountMinor, previewQr.currency)}</strong>，完成后点击「确认已打款」。
            </p>
          </div>
        </Panel>
      )}

      {/* Action Confirmation Box */}
      {actionModal && (
        <Panel
          title={
            actionModal.kind === 'pay'
              ? `确认线下已打款 · ${actionModal.withdrawal.withdrawalNo}`
              : `驳回提现申请 · ${actionModal.withdrawal.withdrawalNo}`
          }
          note={`合伙人：${actionModal.withdrawal.partnerUser.name || actionModal.withdrawal.referralCode} · 金额：${formatMoney(actionModal.withdrawal.amountMinor, actionModal.withdrawal.currency)} · 渠道：${CHANNEL_NAMES[actionModal.withdrawal.payoutChannel]}（${actionModal.withdrawal.recipientName} / ${actionModal.withdrawal.accountIdentifier}）`}
        >
          <form onSubmit={submitWithdrawalAction} className="space-y-3 py-2">
            {actionModal.kind === 'pay' && (
              <div>
                <label htmlFor="admin-payout-ref" className="block text-xs font-semibold text-[#142B35]">
                  微信 / 支付宝转账单号（选填，便于对账备查）
                </label>
                <input
                  id="admin-payout-ref"
                  type="text"
                  maxLength={160}
                  value={payoutRefInput}
                  onChange={(e) => setPayoutRefInput(e.target.value)}
                  placeholder="如 20261211200040011100..."
                  className="mt-1 w-full rounded-lg border border-[#DEE8EC] bg-white px-3 py-2 text-sm"
                />
              </div>
            )}

            <div>
              <label htmlFor="admin-payout-note" className="block text-xs font-semibold text-[#142B35]">
                {actionModal.kind === 'pay' ? '打款备注（选填）' : '驳回原因（必填，合伙人可见）'}
              </label>
              <input
                id="admin-payout-note"
                type="text"
                required={actionModal.kind === 'reject'}
                maxLength={500}
                value={adminNoteInput}
                onChange={(e) => setAdminNoteInput(e.target.value)}
                placeholder={actionModal.kind === 'pay' ? '例如：已通过微信收款码转账' : '例如：收款码无法识别或实名信息不符，请更新后重新申请'}
                className="mt-1 w-full rounded-lg border border-[#DEE8EC] bg-white px-3 py-2 text-sm"
              />
            </div>

            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={busyId === actionModal.withdrawal.id}
                className="admin-action primary"
              >
                {busyId === actionModal.withdrawal.id
                  ? '处理中...'
                  : actionModal.kind === 'pay'
                    ? '确认已完成转账'
                    : '确认驳回并退回资金'}
              </button>
              <button
                type="button"
                onClick={() => setActionModal(null)}
                className="admin-action"
              >
                取消
              </button>
            </div>
          </form>
        </Panel>
      )}

      {tab === 'withdrawals' && (
        <Panel
          title="提现申请列表"
          note="线下通过微信扫码或支付宝转账完成后，点击「确认已打款」结单"
          action={
            <div className="flex flex-wrap gap-1.5">
              {[
                ['pending', '待打款'],
                ['paid', '已打款'],
                ['rejected', '已驳回'],
                ['all', '全部'],
              ].map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setWithdrawalFilter(val)}
                  className={withdrawalFilter === val ? 'admin-action primary' : 'admin-action'}
                >
                  {label}
                </button>
              ))}
            </div>
          }
        >
          {loading ? (
            <p className="ops-state">正在读取提现申请…</p>
          ) : withdrawals.length === 0 ? (
            <p className="ops-state">当前筛选条件下暂无提现申请。</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[840px] text-left text-sm">
                <thead>
                  <tr className="border-b border-[#DEE8EC] text-xs font-semibold text-[#536D77]">
                    <th className="py-2.5 pr-3">提现单号 / 申请时间</th>
                    <th className="py-2.5 pr-3">分销合伙人</th>
                    <th className="py-2.5 pr-3">提现金额</th>
                    <th className="py-2.5 pr-3">收款渠道与账号快照</th>
                    <th className="py-2.5 pr-3">状态</th>
                    <th className="py-2.5">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFF4F6]">
                  {withdrawals.map((w) => (
                    <tr key={w.id}>
                      <td className="py-3 pr-3">
                        <div className="font-mono text-xs font-semibold text-[#142B35]">{w.withdrawalNo}</div>
                        <div className="text-xs text-[#536D77]">{formatDateTime(w.createdAt)}</div>
                      </td>
                      <td className="py-3 pr-3 text-xs">
                        <div className="font-semibold text-[#142B35]">
                          {w.partnerUser.name || '未命名用户'}{' '}
                          <code className="rounded bg-[#F3F8FA] px-1.5 py-0.5 text-[#087F8C]">{w.referralCode}</code>
                        </div>
                        <div className="text-[#536D77]">
                          {w.partnerUser.email || w.partnerUser.phone || w.partnerUser.id}
                        </div>
                      </td>
                      <td className="py-3 pr-3 text-base font-bold text-[#087F8C]">
                        {formatMoney(w.amountMinor, w.currency)}
                      </td>
                      <td className="py-3 pr-3 text-xs">
                        <div className="font-semibold text-[#142B35]">
                          {CHANNEL_NAMES[w.payoutChannel]} · {w.recipientName}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          <code className="rounded bg-[#F6FAFB] px-1.5 py-0.5 text-[#142B35]">{w.accountIdentifier}</code>
                          <button
                            type="button"
                            onClick={() => copyAccount(w.id, w.accountIdentifier)}
                            className="ops-link"
                          >
                            {copiedId === w.id ? '已复制' : '复制账号'}
                          </button>
                          {w.hasQr && (
                            <button
                              type="button"
                              onClick={() => setPreviewQr(w)}
                              className="ops-link font-semibold"
                            >
                              查看收款码
                            </button>
                          )}
                        </div>
                        {w.hasArrearsAlert && (
                          <div role="alert" className="mt-1.5 rounded border border-red-300 bg-red-50 px-2 py-1 text-[11px] font-semibold text-red-800">
                            退费预警：合伙人当前存在 {formatMoney(w.partnerArrearsMinor, w.currency)} 退费待抵扣欠款，请先驳回此单自动冲抵欠款！
                          </div>
                        )}
                      </td>
                      <td className="py-3 pr-3 text-xs">
                        <span className={`ops-badge ${w.status === 'pending' ? 'warn' : ''}`}>
                          {WITHDRAWAL_STATUS_LABELS[w.status] || w.status}
                        </span>
                        {w.payoutReference && <div className="mt-1 text-[#536D77]">单号：{w.payoutReference}</div>}
                        {w.adminNote && <div className="mt-0.5 text-[#536D77]">说明：{w.adminNote}</div>}
                      </td>
                      <td className="py-3 text-xs">
                        {w.status === 'pending' ? (
                          <div className="flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              disabled={w.hasArrearsAlert || busyId === w.id}
                              onClick={() => openAction('pay', w)}
                              className="admin-action primary disabled:opacity-40"
                            >
                              确认已打款
                            </button>
                            <button
                              type="button"
                              disabled={busyId === w.id}
                              onClick={() => openAction('reject', w)}
                              className="admin-action"
                            >
                              驳回
                            </button>
                          </div>
                        ) : (
                          <span className="text-[#536D77]">{formatDateTime(w.processedAt)}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {tab === 'partners' && (
        <Panel title="分销合伙人名录" note="管理所有已开通合伙人的推广规模、资金四桶余额与资格状态">
          {loading ? (
            <p className="ops-state">正在读取合伙人列表…</p>
          ) : partners.length === 0 ? (
            <p className="ops-state">暂无已注册开通的分销合伙人。</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-left text-sm">
                <thead>
                  <tr className="border-b border-[#DEE8EC] text-xs font-semibold text-[#536D77]">
                    <th className="py-2.5 pr-3">合伙人 / 分销码</th>
                    <th className="py-2.5 pr-3">绑定用户 / 净充值额</th>
                    <th className="py-2.5 pr-3">待结算（7天）</th>
                    <th className="py-2.5 pr-3">可提现 / 提现中</th>
                    <th className="py-2.5 pr-3">已提现 / 待抵扣</th>
                    <th className="py-2.5 pr-3">状态</th>
                    <th className="py-2.5">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFF4F6]">
                  {partners.map((p) => (
                    <tr key={p.id}>
                      <td className="py-3 pr-3 text-xs">
                        <div className="font-semibold text-[#142B35]">
                          {p.user.name || '未命名'}{' '}
                          <code className="rounded bg-[#F3F8FA] px-1.5 py-0.5 text-[#087F8C]">{p.referralCode}</code>
                        </div>
                        <div className="text-[#536D77]">{p.user.email || p.user.phone || p.user.id}</div>
                      </td>
                      <td className="py-3 pr-3 text-xs">
                        <div className="font-semibold text-[#142B35]">{p.referredUsers} 人</div>
                        <div className="text-[#536D77]">净充值 {formatMoney(p.netRechargeVolumeMinor, p.currency)}</div>
                      </td>
                      <td className="py-3 pr-3 text-xs font-medium text-[#142B35]">
                        {formatMoney(p.pendingMinor, p.currency)}
                      </td>
                      <td className="py-3 pr-3 text-xs">
                        <div className="font-bold text-[#087F8C]">{formatMoney(p.availableMinor, p.currency)}</div>
                        <div className="text-[#536D77]">锁定中 {formatMoney(p.withdrawingMinor, p.currency)}</div>
                      </td>
                      <td className="py-3 pr-3 text-xs">
                        <div className="text-[#142B35]">已打款 {formatMoney(p.totalWithdrawnMinor, p.currency)}</div>
                        {BigInt(p.arrearsMinor) > 0n && (
                          <div className="font-semibold text-red-700">
                            待抵扣 {formatMoney(p.arrearsMinor, p.currency)}
                          </div>
                        )}
                      </td>
                      <td className="py-3 pr-3 text-xs">
                        <span className={`ops-badge ${p.status === 'suspended' ? 'warn' : ''}`}>
                          {p.status === 'active' ? '正常' : '已暂停'}
                        </span>
                      </td>
                      <td className="py-3 text-xs">
                        <button
                          type="button"
                          disabled={busyId === p.id}
                          onClick={() => togglePartnerStatus(p)}
                          className="admin-action"
                        >
                          {p.status === 'active' ? '暂停资格' : '恢复资格'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {tab === 'commissions' && (
        <Panel
          title="全站分销账单与退费冲销流水"
          note="逐笔核对个人现金充值 10% 分佣、7 天冻结解冻时间与退费自动冲销金额"
          action={
            <div className="flex flex-wrap gap-1.5">
              {[
                ['all', '全部'],
                ['pending', '待结算'],
                ['settled', '已结算'],
                ['partially_reversed', '部分退费'],
                ['reversed', '全额退费'],
              ].map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setCommissionFilter(val)}
                  className={commissionFilter === val ? 'admin-action primary' : 'admin-action'}
                >
                  {label}
                </button>
              ))}
            </div>
          }
        >
          {loading ? (
            <p className="ops-state">正在读取分销账单…</p>
          ) : commissions.length === 0 ? (
            <p className="ops-state">暂无分销账单流水。</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-left text-sm">
                <thead>
                  <tr className="border-b border-[#DEE8EC] text-xs font-semibold text-[#536D77]">
                    <th className="py-2.5 pr-3">时间 / 来源产品 / 渠道</th>
                    <th className="py-2.5 pr-3">合伙人</th>
                    <th className="py-2.5 pr-3">充值用户</th>
                    <th className="py-2.5 pr-3">充值实付 / 已退费</th>
                    <th className="py-2.5 pr-3">有效分佣 / 已冲销</th>
                    <th className="py-2.5">状态与解冻时间</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFF4F6]">
                  {commissions.map((c) => (
                    <tr key={c.id}>
                      <td className="py-3 pr-3 text-xs">
                        <div className="text-[#142B35]">{formatDateTime(c.createdAt)}</div>
                        <div className="font-medium text-[#087F8C]">{c.sourceAppName || '归一共享钱包'}</div>
                        <div className="font-mono text-[11px] text-[#536D77]">
                          {c.paymentProvider} · {c.providerTradeNo || c.paymentOrderId.slice(0, 8)}
                        </div>
                      </td>
                      <td className="py-3 pr-3 text-xs">
                        <div className="font-semibold text-[#142B35]">{c.partnerUser.name || '-'}</div>
                        <code className="text-[#087F8C]">{c.referralCode}</code>
                      </td>
                      <td className="py-3 pr-3 text-xs">
                        <div className="text-[#142B35]">{c.referredUser.name || '-'}</div>
                        <div className="text-[#536D77]">{c.referredUser.email || c.referredUser.phone || c.referredUser.id}</div>
                      </td>
                      <td className="py-3 pr-3 text-xs">
                        <div className="font-semibold text-[#142B35]">{formatMoney(c.paidBaseMinor, c.currency)}</div>
                        {BigInt(c.refundedBaseMinor) > 0n && (
                          <div className="font-semibold text-orange-700">
                            已退 -{formatMoney(c.refundedBaseMinor, c.currency)}
                          </div>
                        )}
                      </td>
                      <td className="py-3 pr-3 text-xs">
                        <div className="font-bold text-[#087F8C]">{formatMoney(c.effectiveCommissionMinor, c.currency)}</div>
                        {BigInt(c.reversedCommissionMinor) > 0n && (
                          <div className="text-orange-700">
                            已冲销 -{formatMoney(c.reversedCommissionMinor, c.currency)}
                          </div>
                        )}
                      </td>
                      <td className="py-3 text-xs">
                        <span className={`ops-badge ${c.status === 'pending' ? 'warn' : ''}`}>
                          {COMMISSION_STATUS_LABELS[c.status] || c.status}
                        </span>
                        <div className="mt-1 text-[11px] text-[#536D77]">
                          {c.settledAt ? `结算于 ${formatDateTime(c.settledAt)}` : `解冻于 ${formatDateTime(c.settleAfter)}`}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}
    </div>
  );
}
