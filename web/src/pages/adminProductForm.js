import { formatMoney } from '../lib/api.js';

export const statusLabels = { new: '未上架', published: '已上架', modified: '有修改 · 待更新', offline: '已下架' };
export const editionLabel = kind => kind === 'enterprise' ? '企业版' : '个人版';
export const typeLabel = card => card.productType === 'credit_pack' ? '积分包' : card.rule.billingCycle === 'yearly' ? '年付' : '月付';
export const byRank = (a, b) => a.tierRank - b.tierRank || a.id.localeCompare(b.id);

export function priceLabel(card, kind, currency) {
  if (card.rule.priceMinor == null) return '待填写售价';
  const price = formatMoney(card.rule.priceMinor, currency);
  if (card.productType === 'credit_pack') {
    if (card.rule.memberPriceMinor != null && card.rule.memberPriceMinor < card.rule.priceMinor) {
      return `${price}（会员 ${formatMoney(card.rule.memberPriceMinor, currency)}）· 一次性`;
    }
    return price + ' · 一次性';
  }
  return price + (kind === 'enterprise' ? ' / 席 / ' : ' / ') + (card.rule.billingCycle === 'yearly' ? '年' : '月');
}

function moneyText(minor) {
  if (minor == null) return '';
  const value = BigInt(minor);
  return String(value / 100n) + '.' + String(value % 100n).padStart(2, '0');
}

function parseMoney(text) {
  if (!/^\d{1,14}(\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  const minor = Number(BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0')));
  return Number.isSafeInteger(minor) ? minor : null;
}

export function packDuration(rule) {
  return rule.validMonths != null ? rule.validMonths + ' 个月' : rule.validDays + ' 天';
}

export function toProductForm(card) {
  const { rule = {}, display = {} } = card;
  return {
    productType: card.productType, tierId: card.tierId ?? '', tierRank: String(card.tierRank ?? 0),
    price: moneyText(rule.priceMinor), recurringPrice: moneyText(rule.recurringPriceMinor),
    memberPrice: moneyText(rule.memberPriceMinor),
    billingCycle: rule.billingCycle ?? 'monthly', baseCredits: String(rule.baseCredits ?? ''),
    bonusCredits: String(rule.bonusCredits ?? 0), carryoverPolicy: rule.carryoverPolicy ?? 'expire_each_cycle',
    downgradePolicy: rule.downgradePolicy ?? 'period_end', packEligibility: rule.packEligibility ?? 'active_member',
    minTierRank: String(rule.minTierRank ?? ''),
    entitlementKeys: (rule.entitlementKeys ?? []).join('\n'),
    packCredits: String(rule.packCredits ?? ''), validDays: String(rule.validMonths ?? rule.validDays ?? ''),
    validityUnit: rule.validMonths != null ? 'months' : 'days',
    name: display.name ?? '', description: display.description ?? '', benefits: (display.benefits ?? []).join('\n'),
  };
}

export function copyProductForm(form, usedTierIds) {
  let suffix = '_copy';
  let serial = 1;
  while (usedTierIds.has(form.tierId.slice(0, 64 - suffix.length) + suffix)) suffix = '_copy' + (++serial);
  return {
    ...form, tierId: form.tierId.slice(0, 64 - suffix.length) + suffix,
    name: form.name.slice(0, 116) + '（副本）', tierRank: String(Math.min(100000, Number(form.tierRank) + 5)),
  };
}

export function readProductForm(form, accountKind) {
  const errors = {};
  const integer = (key, label, min, max = Number.MAX_SAFE_INTEGER) => {
    const text = form[key].trim();
    const value = Number(text);
    if (/^\d+$/.test(text) && Number.isSafeInteger(value) && value >= min && value <= max) return value;
    errors[key] = max === Number.MAX_SAFE_INTEGER
      ? label + '须为' + (min === 0 ? '非负整数' : '正整数')
      : label + '须为 ' + min + ' 至 ' + max + ' 的整数';
    return null;
  };
  const tierId = form.tierId.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(tierId)) errors.tierId = '编码须为 1 至 64 个字符，以字母或数字开头，可含点、下划线和短横线';
  const tierRank = integer('tierRank', '排序', 0, 100000);
  const priceMinor = parseMoney(form.price.trim());
  if (priceMinor === null) errors.price = '请输入非负售价，最多两位小数，金额须在可结算范围内';
  const rule = { priceMinor, packEligibility: form.packEligibility };
  if (form.packEligibility === 'min_tier_pro') {
    if (form.productType === 'credit_pack') rule.minTierRank = integer('minTierRank', '最低会员档位排序', 0, 100000);
    else errors.packEligibility = '最低会员档位须在积分包上配置，请清除会员卡上的旧门槛。';
  }
  if (form.productType === 'credit_pack') {
    if (form.memberPrice?.trim()) {
      const memberPrice = parseMoney(form.memberPrice.trim());
      if (memberPrice == null || (priceMinor != null && memberPrice > priceMinor)) {
        errors.memberPrice = '会员专享价须为有效金额，且不超过原价';
      } else {
        rule.memberPriceMinor = memberPrice;
      }
    }
    rule.packCredits = integer('packCredits', '到账积分', 1);
    if (form.validityUnit === 'months') rule.validMonths = integer('validDays', '有效期（月）', 1, 120);
    else rule.validDays = integer('validDays', '有效期（天）', 1, 3650);
  } else {
    if (form.recurringPrice?.trim()) {
      const recurring = parseMoney(form.recurringPrice.trim());
      if (recurring == null || recurring > priceMinor) errors.recurringPrice = '连续订阅价须为有效金额，且不超过单次售价';
      else rule.recurringPriceMinor = recurring;
    }
    const keys = form.entitlementKeys.trim().split(/[\s,，]+/).filter(Boolean);
    if (keys.length > 32 || keys.some(key => !/^[a-zA-Z0-9_.:-]+=[a-zA-Z0-9_.:-]+$/.test(key))) {
      errors.entitlementKeys = '最多 32 个权益键，每项使用 Key=Value，以空格、逗号或换行分隔';
    }
    Object.assign(rule, {
      billingCycle: form.billingCycle, baseCredits: integer('baseCredits', '基础积分', 0),
      bonusCredits: integer('bonusCredits', '赠送积分', 0), carryoverPolicy: form.carryoverPolicy,
      downgradePolicy: form.downgradePolicy, entitlementKeys: [...new Set(keys)],
    });
  }
  const name = form.name.trim();
  const description = form.description.trim();
  const benefits = form.benefits.split('\n').map(line => line.trim()).filter(Boolean);
  if (!name || name.length > 120 || name.includes('\0')) errors.name = '请填写商品名称，最多 120 个字符';
  if (description.length > 600 || description.includes('\0')) errors.description = '商品描述须为有效文本，最多 600 个字符';
  if (benefits.length > 20 || benefits.some(line => line.length > 200 || line.includes('\0'))) errors.benefits = '权益描述最多 20 行，每行最多 200 个有效字符';
  return { errors, card: { accountKind, productType: form.productType, tierId, tierRank, rule, display: { name, description, benefits } } };
}
