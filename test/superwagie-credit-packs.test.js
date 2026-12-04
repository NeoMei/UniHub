import assert from 'node:assert/strict';
import test from 'node:test';
import { creditPackPriceMinor, validateDraftInput, validateProductRule } from '../src/commerce/validation.js';
import { superWagieCnCards } from '../src/seed/superwagie-cn-cards.js';

test('SuperWagie CN personal credit packs match WorkBuddy 4-tier catalog and validate cleanly', () => {
  const packs = superWagieCnCards.personalCards.filter((card) => card.productType === 'credit_pack');
  assert.deepEqual(packs.map((card) => ({
    tierId: card.tierId,
    tierRank: card.tierRank,
    packCredits: card.rule.packCredits,
    priceMinor: card.rule.priceMinor,
    memberPriceMinor: card.rule.memberPriceMinor ?? null,
    validMonths: card.rule.validMonths,
    packEligibility: card.rule.packEligibility,
  })), [
    { tierId: 'pack_200', tierRank: 80, packCredits: 200, priceMinor: 1000, memberPriceMinor: null, validMonths: 1, packEligibility: 'any_user' },
    { tierId: 'pack_1000', tierRank: 90, packCredits: 1000, priceMinor: 5000, memberPriceMinor: null, validMonths: 1, packEligibility: 'any_user' },
    { tierId: 'pack_5000', tierRank: 100, packCredits: 5000, priceMinor: 25000, memberPriceMinor: 22000, validMonths: 1, packEligibility: 'any_user' },
    { tierId: 'pack_10000', tierRank: 110, packCredits: 10000, priceMinor: 50000, memberPriceMinor: 42000, validMonths: 1, packEligibility: 'any_user' },
  ]);

  for (const card of superWagieCnCards.personalCards) {
    assert.ok(validateDraftInput({ accountKind: 'personal', ...card }), `personal card ${card.tierId} should validate`);
  }
  for (const card of superWagieCnCards.enterpriseCards) {
    assert.ok(validateDraftInput({ accountKind: 'enterprise', ...card }), `enterprise card ${card.tierId} should validate`);
  }
});

test('creditPackPriceMinor applies memberPriceMinor only for active members and rejects invalid rules', () => {
  const discountedRule = validateProductRule('credit_pack', {
    priceMinor: 25000,
    memberPriceMinor: 22000,
    packCredits: 5000,
    validMonths: 1,
    packEligibility: 'any_user',
  });
  assert.deepEqual(discountedRule, {
    priceMinor: 25000,
    memberPriceMinor: 22000,
    packCredits: 5000,
    validMonths: 1,
    packEligibility: 'any_user',
  });
  assert.equal(creditPackPriceMinor(discountedRule, false), 25000);
  assert.equal(creditPackPriceMinor(discountedRule, true), 22000);

  const flatRule = validateProductRule('credit_pack', {
    priceMinor: 1000,
    packCredits: 200,
    validMonths: 1,
    packEligibility: 'any_user',
  });
  assert.equal(creditPackPriceMinor(flatRule, false), 1000);
  assert.equal(creditPackPriceMinor(flatRule, true), 1000);

  for (const invalidMemberPrice of [-1, 25001, 220.5, '22000']) {
    assert.equal(validateProductRule('credit_pack', {
      priceMinor: 25000,
      memberPriceMinor: invalidMemberPrice,
      packCredits: 5000,
      validMonths: 1,
      packEligibility: 'any_user',
    }), null);
  }
});
