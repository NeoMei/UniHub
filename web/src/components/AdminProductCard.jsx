import React from 'react';
import { Boxes, CreditCard } from 'lucide-react';
import { formatMoney } from '../lib/api.js';

const statusText = { new: '草稿', published: '已上架', modified: '已上架 · 有修改', offline: '已下架' };
const number = new Intl.NumberFormat('zh-CN');

export function AdminProductCard({ card, currency, busy, onPublish, onDelete }) {
  const { display, publishStatus, rule, tierId } = card;
  const isPack = card.productType === 'credit_pack';
  const listed = publishStatus === 'published' || publishStatus === 'modified';
  const period = rule.billingCycle === 'yearly' ? '年' : '月';
  const unit = isPack ? '包' : card.accountKind === 'enterprise' ? '席 / ' + period : period;
  const Icon = isPack ? Boxes : CreditCard;
  return (
    <article className="admin-product">
      <header className="admin-product-header">
        <span className={'admin-product-icon' + (isPack ? ' pack' : '')}><Icon aria-hidden="true" size={18} /></span>
        <div className="min-w-0">
          <h3 className="break-words font-semibold">{display?.name || tierId}</h3>
          <span className="break-all font-mono text-xs text-[#536b76]">{tierId}</span>
        </div>
        <span className="admin-status" data-state={publishStatus}>{statusText[publishStatus] ?? publishStatus}</span>
      </header>
      <div className="admin-price">
        {formatMoney(rule.priceMinor, currency)}
        <span>/ {unit}</span>
      </div>
      <dl className="admin-product-facts">
        <div><dt>{isPack ? '包内积分' : '基础积分'}</dt><dd>{number.format(isPack ? rule.packCredits : rule.baseCredits)}</dd></div>
        <div><dt>{isPack ? '有效期' : '赠送积分'}</dt><dd>{isPack ? rule.validDays + ' 天' : number.format(rule.bonusCredits ?? 0)}</dd></div>
      </dl>
      <footer className="admin-product-actions">
        <button type="button" disabled={busy} className={listed ? 'admin-action' : 'admin-action accent'}
          onClick={() => onPublish(card.id, 'publish')}>{listed ? '重新发布' : '上架'}</button>
        <button type="button" disabled={busy} className="admin-action danger"
          onClick={() => listed ? onPublish(card.id, 'unpublish') : onDelete(card.id)}>{listed ? '下架' : '删除草稿'}</button>
      </footer>
    </article>
  );
}
