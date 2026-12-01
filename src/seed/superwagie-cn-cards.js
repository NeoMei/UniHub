// China individual and SaaS seat tariffs: https://www.workbuddy.cn/docs/plugin/产品简介/版本说明
const plans = [
  { name: 'Pro', rank: 20, benefit: '全五类云 API 模型目录接入', monthly: 99, recurringMonth: 70, yearly: 840, recurringYear: 672, base: 2000, bonus: 2000 },
  { name: 'Max', rank: 40, benefit: '高额度优先调度', monthly: 199, recurringMonth: 140, yearly: 1680, recurringYear: 1344, base: 4000, bonus: 5000 },
  { name: 'Ultra', rank: 60, benefit: '高并发配额支持', monthly: 999, recurringMonth: 700, yearly: 8400, recurringYear: 6720, base: 20000, bonus: 30000 },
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

function pack(credits, price, enterprise, rank) {
  const months = enterprise ? 6 : 1;
  return {
    tierId: (enterprise ? 'ent_pack_' : 'pack_') + credits, tierRank: rank, productType: 'credit_pack',
    rule: { packCredits: credits, priceMinor: price * 100, validMonths: months, packEligibility: 'active_member' },
    display: {
      name: (enterprise ? '企业共享池积分包 ' : '加量积分包 ') + credits.toLocaleString('en-US'),
      description: '有效会员可加购，有效期 ' + months + ' 个月',
      benefits: [enterprise ? '团队共享使用' : '到账即可使用', '先到期先扣'],
    },
  };
}

const enterprisePacks = [[2000, 100], [5000, 245], [10000, 480], [50000, 2375], [200000, 9200]];

export const superWagieCnCards = {
  personalCards: [...plans.flatMap(plan => [membership(plan, false), membership(plan, true)]), pack(1000, 50, false, 90)],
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
    ...enterprisePacks.map(([credits, price], index) => pack(credits, price, true, 170 + index * 10)),
  ],
};
