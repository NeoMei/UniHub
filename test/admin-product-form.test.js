import assert from 'node:assert/strict';
import test from 'node:test';
import { validateDraftInput } from '../src/commerce/validation.js';
import { copyProductForm, readProductForm, toProductForm } from '../web/src/pages/adminProductForm.js';

const pack = {
  accountKind: 'personal', productType: 'credit_pack', tierId: 'verified_pack', tierRank: 2,
  rule: { priceMinor: 101, packCredits: 10, validDays: 4, packEligibility: 'any_user' },
  display: { name: '验证包', description: '', benefits: ['独立积分'] },
};

test('商品表单匹配服务端规则，金额可精确往返，字段错误保留原输入', () => {
  for (const product of [pack, {
    ...pack, rule: { priceMinor: 5000, packCredits: 1000, validMonths: 1 },
  }, {
    ...pack, rule: { priceMinor: 25000, memberPriceMinor: 22000, packCredits: 5000, validMonths: 1, packEligibility: 'any_user' },
  }, {
    ...pack, accountKind: 'enterprise', productType: 'membership',
    rule: { priceMinor: Number.MAX_SAFE_INTEGER, recurringPriceMinor: 67200, billingCycle: 'yearly', baseCredits: 0, entitlementKeys: ['app:key=on'] },
  }]) {
    const form = toProductForm(product);
    const { card, errors } = readProductForm(form, product.accountKind);
    assert.deepEqual(errors, {});
    assert.deepEqual(card, validateDraftInput(product));
    assert.deepEqual(validateDraftInput(card), card);
  }
  const invalid = { ...toProductForm(pack), price: '', validDays: '3651', packCredits: '0', tierId: '中文', name: '', tierRank: '-1' };
  const before = structuredClone(invalid);
  assert.deepEqual(Object.keys(readProductForm(invalid, 'personal').errors).sort(), ['name', 'packCredits', 'price', 'tierId', 'tierRank', 'validDays']);
  assert.deepEqual(invalid, before);
  const form = toProductForm({ ...pack, tierId: 'a'.repeat(64) });
  const copy = copyProductForm(form, new Set(['a'.repeat(59) + '_copy']));
  assert.equal(copy.tierId, 'a'.repeat(58) + '_copy2');
  assert.deepEqual(readProductForm(copy, 'personal').errors, {});
  const badMemberPrice = readProductForm({ ...toProductForm(pack), price: '250.00', memberPrice: '251.00' }, 'personal');
  assert.match(badMemberPrice.errors.memberPrice, /会员专享价/);
});

test('最低会员档位须显式填写，切换购买资格移除门槛，旧配置允许纠正', () => {
  const restricted = { ...pack, rule: { ...pack.rule, packEligibility: 'min_tier_pro' } };
  for (const bad of [undefined, null, '20', -1, 1.5, 100001]) {
    assert.equal(validateDraftInput({ ...restricted, rule: { ...restricted.rule, minTierRank: bad } }), null);
  }
  const form = toProductForm(restricted);
  assert.equal(form.minTierRank, '');
  assert.match(readProductForm(form, 'personal').errors.minTierRank, /最低会员档位/);
  for (const value of [0, 37, 100000]) {
    const { card, errors } = readProductForm({ ...form, minTierRank: String(value) }, 'personal');
    assert.deepEqual(errors, {});
    assert.equal(validateDraftInput(card).rule.minTierRank, value);
    assert.equal(toProductForm(card).minTierRank, String(value));
    const open = readProductForm({ ...form, minTierRank: String(value), packEligibility: 'any_user' }, 'personal');
    assert.ok(!Object.hasOwn(open.card.rule, 'minTierRank'));
    assert.ok(!Object.hasOwn(validateDraftInput({ ...card, rule: { ...card.rule, packEligibility: 'active_member' } }).rule, 'minTierRank'));
  }
  const member = { ...restricted, productType: 'membership', rule: { ...restricted.rule, billingCycle: 'monthly', baseCredits: 1, minTierRank: 37 } };
  assert.equal(validateDraftInput(member), null);
  assert.match(readProductForm(toProductForm(member), 'enterprise').errors.packEligibility, /积分包/);
});
