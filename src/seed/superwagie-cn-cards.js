// China individual and SaaS seat tariffs calibrated for >= 200% full-cost net profit margin
// (after 100% upstream AI burn + gateway infra + 10% partner commission + 0.6% payment fee)
const plans = [
  { name: 'Pro', rank: 20, benefit: '全五类云 API 模型目录接入', monthly: 99, recurringMonth: 70, yearly: 840, recurringYear: 672, base: 2000, bonus: 800 },
  { name: 'Max', rank: 40, benefit: '高额度优先调度', monthly: 199, recurringMonth: 140, yearly: 1680, recurringYear: 1344, base: 4000, bonus: 1800 },
  { name: 'Ultra', rank: 60, benefit: '高并发配额支持', monthly: 999, recurringMonth: 700, yearly: 8400, recurringYear: 6720, base: 20000, bonus: 10000 },
];

function membership(plan, yearly) {
  const cycle = yearly ? 'yearly' : 'monthly';
  const label = yearly ? '年付' : '月付';
  return {
    tierId: plan.name.toLowerCase() + '_' + cycle,
    tierRank: plan.rank + (yearly ? 10 : 0), productType: 'membership',
    rule: {
      billingCycle: cycle, priceMinor: 100 * (yearly ? plan.yearly : plan.monthly),
      recurringPriceMinor: 100 * (yearly ? plan.recurringYear : plan.recurringMonth),
      baseCredits: plan.base, bonusCredits: plan.bonus,
    },
    display: {
      name: plan.name + ' ' + label, description: yearly ? '分 12 期按月发放积分' : '每月发放订阅积分',
      benefits: [`每月 ${plan.base.toLocaleString('en-US')} 基础积分 + ${plan.bonus.toLocaleString('en-US')} 限时赠送积分`, '本期积分在月度周期结束时到期', plan.benefit],
    },
  };
}

function personalPack({ credits, price, memberPrice, discountLabel, summary, rank }) {
  const hasMemberPrice = memberPrice != null && memberPrice < price;
  return {
    tierId: 'pack_' + credits,
    tierRank: rank,
    productType: 'credit_pack',
    rule: {
      packCredits: credits,
      priceMinor: price * 100,
      ...(hasMemberPrice ? { memberPriceMinor: memberPrice * 100 } : {}),
      validMonths: 1,
      packEligibility: 'any_user',
    },
    display: {
      name: '加量积分包 ' + credits.toLocaleString('en-US'),
      description: hasMemberPrice
        ? `${summary}，会员享 ${discountLabel}，有效期 1 个月`
        : `${summary}，有效期 1 个月`,
      benefits: [
        '到账即可使用',
        ...(hasMemberPrice ? [`有效会员享 ¥${memberPrice} 专享价（${discountLabel}）`] : []),
        '不限会员状态，先到期先扣',
      ],
    },
  };
}

function enterprisePack(credits, price, rank) {
  return {
    tierId: 'ent_pack_' + credits, tierRank: rank, productType: 'credit_pack',
    rule: { packCredits: credits, priceMinor: price * 100, validMonths: 6, packEligibility: 'active_member' },
    display: {
      name: '企业共享池积分包 ' + credits.toLocaleString('en-US'),
      description: '有效会员可加购，有效期 6 个月',
      benefits: ['团队共享使用', '先到期先扣'],
    },
  };
}

const personalPacks = [
  { credits: 200, price: 10, summary: '灵活补充', rank: 80 },
  { credits: 1000, price: 50, summary: '日常加量', rank: 90 },
  { credits: 5000, price: 250, memberPrice: 220, discountLabel: '8.8 折', summary: '高频使用', rank: 100 },
  { credits: 10000, price: 500, memberPrice: 420, discountLabel: '8.4 折', summary: '重度使用', rank: 110 },
];

const enterprisePacks = [[2000, 100], [5000, 245], [10000, 480], [50000, 2375], [200000, 9200]];

export const superWagieCnCards = {
  personalCards: [
    ...plans.flatMap(plan => [membership(plan, false), membership(plan, true)]),
    ...personalPacks.map(personalPack),
  ],
  enterpriseCards: [
    ...['monthly', 'yearly'].map(cycle => ({
      tierId: cycle === 'monthly' ? 'ent_monthly' : 'ent_yearly', tierRank: cycle === 'monthly' ? 100 : 110,
      productType: 'membership', rule: {
        billingCycle: cycle, priceMinor: cycle === 'monthly' ? 19800 : 237600, baseCredits: 2000, bonusCredits: 0,
      },
      display: {
        name: 'Enterprise 席位' + (cycle === 'monthly' ? '月付' : '年付'), description: '按席位订阅企业共享积分池',
        benefits: ['每席每月 2,000 基础积分', '支持席位分配与成员限额'],
      },
    })),
    ...enterprisePacks.map(([credits, price], index) => enterprisePack(credits, price, 170 + index * 10)),
  ],
};
