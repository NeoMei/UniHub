import React, { useId } from 'react';
import { editionLabel, packDuration, priceLabel, statusLabels, typeLabel } from './adminProductForm.js';

export function ProductStatus({ status }) {
  return <span className="pc-badge" data-tone={status}>{statusLabels[status]}</span>;
}

export function ProductActions({ card, busy, onAction }) {
  return <div className="pc-actions">
    {['published', 'modified'].includes(card.publishStatus) &&
      <button disabled={busy} onClick={() => onAction('unpublish', card)}>下架</button>}
    {card.publishStatus !== 'published' && <button className="pc-primary" disabled={busy} onClick={() => onAction('publish', card)}>
      {{ modified: '更新上架', new: '上架', offline: '重新上架' }[card.publishStatus]}
    </button>}
  </div>;
}

export function ProductFace({ card, kind, currency, children }) {
  const { display, rule } = card;
  const pack = card.productType === 'credit_pack';
  const tags = pack
    ? [rule.packCredits != null && rule.packCredits + ' 积分', (rule.validDays != null || rule.validMonths != null) && packDuration(rule) + '有效',
      packEligibilityLabel(rule)]
    : [typeLabel(card), rule.carryoverPolicy === 'carryover_next' ? '可结转' : '不结转', kind === 'enterprise' ? '增席对齐到期日' : '升档立即生效'];
  return <>
    <h4>{display.name || '待填写商品名称'}</h4>
    <strong className="pc-price">{priceLabel(card, kind, currency)}</strong>
    <div className="pc-actions">{tags.filter(Boolean).map(tag => <span key={tag} className="pc-badge">{tag}</span>)}</div>
    {display.description && <p className="pc-muted">{display.description}</p>}
    {display.benefits.length > 0 && <ul className="pc-benefits">{display.benefits.map((line, i) => <li key={i}>✓ {line}</li>)}</ul>}
    {children}
  </>;
}

const billingCycles = { monthly: '月付', yearly: '年付' };
const carryoverPolicies = { expire_each_cycle: '月度到期清零不结转', carryover_next: '允许结转至下一周期' };
const downgradePolicies = { period_end: '续费边界 / 周期末生效', forbidden: '不允许降档 / 减席' };
const eligibility = { active_member: '需同应用有效会员', any_user: '不限会员状态', min_tier_pro: '仅限指定最低档位' };

function packEligibilityLabel(rule) {
  if (rule.packEligibility === 'min_tier_pro') {
    return rule.minTierRank == null ? '最低会员档位待补齐' : '需同应用有效会员，档位排序 ≥ ' + rule.minTierRank;
  }
  return eligibility[rule.packEligibility ?? 'active_member'];
}

function Field({ label, value, onChange, error, options, multiline, decimal, numeric }) {
  const id = useId();
  const props = {
    id, value, 'aria-invalid': Boolean(error), 'aria-describedby': error ? id + '-error' : undefined,
    onChange: event => onChange(event.target.value),
  };
  return <div className="pc-field">
    <label htmlFor={id}>{label}</label>
    {options ? <select {...props}>{Object.entries(options).map(([key, name]) => <option value={key} key={key}>{name}</option>)}</select>
      : multiline ? <textarea {...props} rows={multiline} />
      : <input {...props} inputMode={decimal ? 'decimal' : numeric ? 'numeric' : undefined} />}
    {error && <small id={id + '-error'} className="pc-error">{error}</small>}
  </div>;
}

export function ProductEditor({ card, form, errors, showErrors, fieldErrors, dirty, kind, currency, busy, onEdit, onAction, onSave }) {
  const pack = card.productType === 'credit_pack';
  const enterprise = kind === 'enterprise';
  const valid = !Object.keys(errors).length && !Object.keys(fieldErrors).length;
  function field(key, label, extra = {}) {
    return <Field label={label} value={form[key]} onChange={value => onEdit({ [key]: value })}
      error={fieldErrors[key] || (showErrors && errors[key])} {...extra} />;
  }
  function generateCopy() {
    const period = billingCycles[form.billingCycle];
    const pool = enterprise ? '企业共享积分池' : '个人应用积分池';
    const description = pack ? '一次性加购积分，支付后发放至' + pool + '。'
      : editionLabel(kind) + period + (enterprise ? '席位订阅。' : '会员订阅。');
    const benefits = pack ? '到账 ' + form.packCredits + ' 积分，' + packDuration(card.rule) + '有效\n' + packEligibilityLabel(card.rule)
      : (enterprise ? '每席' : '') + '每月发放 ' + form.baseCredits + ' 基础积分及 ' + form.bonusCredits + ' 赠送积分\n' + carryoverPolicies[form.carryoverPolicy];
    onEdit({ description, benefits });
  }
  const { productType, tierId, tierRank, rule, display } = card;
  const snapshot = { ...(card.local ? {} : { cardId: card.id }), productType, tierId, tierRank, rule, display };
  return <div className="pc-editor">
    <fieldset className="pc-column" disabled={busy}>
      <section className="pc-panel">
        <header className="pc-heading"><h3>A. 结构化计费规则</h3><span className="pc-badge" data-tone="accent">{pack ? '独立积分包' : '会员订阅'} · {editionLabel(kind)}</span></header>
        <div className="pc-fields">
          {field('tierId', pack ? '商品编码 (sku_id)' : '稳定档位 ID (tier_id)')}
          {field('tierRank', pack ? '展示排序 (rank)' : '档位排序 (tier_rank)', { numeric: true })}
          {!pack && field('billingCycle', '计费账期', { options: billingCycles })}
          {field('price', '售价（' + currency + (enterprise && !pack ? ' / 席' : '') + '）', { decimal: true })}
          {pack ? <>
            {field('memberPrice', '会员专享价（可选，' + currency + '）', { decimal: true })}
            {field('packCredits', '到账积分', { numeric: true })}
            {field('validityUnit', '有效期单位', { options: { days: '天', months: '月' } })}
            {field('validDays', '有效期（' + (form.validityUnit === 'months' ? '月' : '天') + '）', { numeric: true })}
          </> : <>
            {field('recurringPrice', '连续订阅价（可选，' + currency + '）', { decimal: true })}
            {field('baseCredits', '月均基础积分', { numeric: true })}
            {field('bonusCredits', '月均赠送积分', { numeric: true })}
            {field('carryoverPolicy', '积分结转策略', { options: carryoverPolicies })}
            {field('downgradePolicy', enterprise ? '企业减席 / 换档策略' : '降档 / 年转月策略', { options: downgradePolicies })}
          </>}
          {pack && field('packEligibility', '购买资格门槛', { options: eligibility })}
          {pack && form.packEligibility === 'min_tier_pro' &&
            field('minTierRank', '最低会员档位排序 (tier_rank)', { numeric: true, error: fieldErrors.minTierRank || errors.minTierRank })}
          {!pack && <div className="pc-field">
            <span>积分包购买资格</span>
            {form.packEligibility === 'min_tier_pro' ? <>
              <small className="pc-error">{errors.packEligibility}</small>
              <button onClick={() => onEdit({ packEligibility: 'active_member' })}>清除会员卡旧门槛</button>
            </> : <span>在对应积分包上设置</span>}
          </div>}
        </div>
        <p className="pc-note"><strong>平台内置规则　</strong>{pack
          ? '积分包独立到期，优先扣减最早到期批次，不参与套餐升级折算。'
          : enterprise ? '企业增席对齐原到期日，按剩余天数补差并补发当期共享积分。' : '升档或月转年在付款确认后生效，旧套餐按未用基础积分折算退回原钱包。'}</p>
        {!pack && field('entitlementKeys', '应用功能权益键（Key=Value）', { multiline: 2 })}
      </section>
      <section className="pc-panel">
        <header className="pc-heading"><h3>B. 面向用户的展示文案</h3>
          <button disabled={Object.keys(errors).some(key => !['name', 'benefits', 'description', 'tierId', 'tierRank'].includes(key))}
            onClick={generateCopy}>按 A 区规则生成文案初稿</button>
        </header>
        {field('name', '商品名称')}
        {field('description', '商品描述（对客商品简介）', { multiline: 2 })}
        {field('benefits', '面向用户的权益描述文案（每行一条）', { multiline: 3 })}
        <div className="pc-actions pc-end">
          {dirty && <span className="pc-muted">有未保存的输入</span>}
          <button className="pc-primary" disabled={!dirty} onClick={onSave}>保存草稿</button>
        </div>
      </section>
    </fieldset>
    <aside className="pc-column">
      <section className="pc-panel">
        <header className="pc-row"><h3>① 当前商品卡预览</h3><ProductStatus status={card.publishStatus} /></header>
        <div className="pc-face">
          <ProductFace card={card} kind={kind} currency={currency}>
            <footer className="pc-row"><span className="pc-muted">{card.publishStatus === 'published' ? '已在用户货架生效' : '仅上架当前商品卡'}</span>
              <ProductActions card={card} busy={busy} onAction={onAction} /></footer>
          </ProductFace>
        </div>
      </section>
      <section className="pc-panel">
        <header className="pc-row"><h3>② 本卡落库快照预览</h3><span className="pc-badge" data-tone={valid ? 'published' : 'modified'}>{valid ? '校验通过' : '待完善'}</span></header>
        <pre>{JSON.stringify(snapshot, null, 2)}</pre>
      </section>
    </aside>
  </div>;
}
