import { randomBytes, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { readConfig } from '../config.js';
import { validateDraftInput } from '../commerce/validation.js';
import { resolveCommerceVersion } from '../commerce/versions.js';
import { transaction } from '../database.js';
import { superWagieCnCards } from './superwagie-cn-cards.js';

export async function syncSuperWagieCnPersonalCreditPacks(pool, {
  operatorUserId,
  region,
  currency,
  dryRun = false,
  includeMemberships = false,
}) {
  if (region !== 'cn' || currency !== 'CNY') {
    throw new Error(`Expected cn/CNY deployment for WorkBuddy CN credit packs, got ${region}/${currency}`);
  }
  const desiredPacks = includeMemberships
    ? [...superWagieCnCards.personalCards]
    : superWagieCnCards.personalCards.filter((card) => card.productType === 'credit_pack');

  return transaction(pool, async (connection) => {
    const { rows: [app] } = await connection.query(
      'SELECT id, name FROM apps WHERE name = $1 FOR NO KEY UPDATE',
      ['SuperWagie'],
    );
    if (!app) throw new Error('SuperWagie app not found');

    const currentVersion = await resolveCommerceVersion(connection, {
      appId: app.id, accountKind: 'personal', region, at: new Date(),
    });
    const currentSnapshot = currentVersion?.cardsSnapshot ?? [];
    const snapshotByTier = new Map(currentSnapshot.map((card) => [card.tierId, card]));
    const parsedPacks = desiredPacks.map((spec) => {
      const parsed = validateDraftInput({ accountKind: 'personal', ...spec });
      if (!parsed) throw new Error(`Invalid SuperWagie credit pack card: ${spec.tierId}`);
      return parsed;
    });

    if (dryRun) {
      const planned = new Map(snapshotByTier);
      for (const parsed of parsedPacks) {
        const existing = planned.get(parsed.tierId);
        planned.set(parsed.tierId, {
          cardId: existing?.cardId ?? '(new)',
          productType: parsed.productType,
          tierId: parsed.tierId,
          tierRank: parsed.tierRank,
          rule: parsed.rule,
          display: parsed.display,
        });
      }
      const nextSnapshot = [...planned.values()].sort(
        (a, b) => (a.tierRank - b.tierRank) || String(a.cardId).localeCompare(String(b.cardId)),
      );
      return {
        dryRun: true,
        appId: app.id,
        changed: JSON.stringify(currentSnapshot) !== JSON.stringify(nextSnapshot),
        packs: parsedPacks.map((p) => ({
          tierId: p.tierId,
          priceMinor: p.rule.priceMinor,
          memberPriceMinor: p.rule.memberPriceMinor ?? null,
          packCredits: p.rule.packCredits,
          packEligibility: p.rule.packEligibility,
        })),
      };
    }

    for (const parsed of parsedPacks) {
      const { rows: [draft] } = await connection.query(`
        INSERT INTO product_card_drafts (
          id, app_id, account_kind, region, currency, product_type,
          tier_id, tier_rank, publish_status, rule_json, display_json, updated_by
        ) VALUES ($1, $2, 'personal', $3, $4, $5, $6, $7, 'published', $8::jsonb, $9::jsonb, $10)
        ON CONFLICT (app_id, account_kind, region, tier_id) DO UPDATE
          SET tier_rank = EXCLUDED.tier_rank,
              publish_status = 'published',
              rule_json = EXCLUDED.rule_json,
              display_json = EXCLUDED.display_json,
              updated_by = EXCLUDED.updated_by,
              updated_at = statement_timestamp()
        RETURNING *`, [
        randomUUID(), app.id, region, currency, parsed.productType,
        parsed.tierId, parsed.tierRank, JSON.stringify(parsed.rule), JSON.stringify(parsed.display), operatorUserId,
      ]);

      snapshotByTier.set(draft.tier_id, {
        cardId: draft.id,
        productType: draft.product_type,
        tierId: draft.tier_id,
        tierRank: draft.tier_rank,
        rule: draft.rule_json,
        display: draft.display_json,
      });
    }

    const cardsSnapshot = [...snapshotByTier.values()].sort(
      (a, b) => (a.tierRank - b.tierRank) || a.cardId.localeCompare(b.cardId),
    );
    if (JSON.stringify(currentSnapshot) === JSON.stringify(cardsSnapshot)) {
      return {
        dryRun: false,
        appId: app.id,
        changed: false,
        versionId: currentVersion?.id ?? null,
        versionCode: currentVersion?.versionCode ?? null,
      };
    }

    const shortApp = app.id.replaceAll('-', '').slice(0, 4);
    const versionId = randomUUID();
    const versionCode = `ver_${shortApp}_${region}_p_${randomBytes(3).toString('hex')}`;
    await connection.query(`
      INSERT INTO commerce_versions (
        id, version_code, app_id, account_kind, region, currency,
        effective_at, cards_snapshot, change_summary, published_by
      ) VALUES ($1, $2, $3, 'personal', $4, $5, statement_timestamp(), $6::jsonb, $7, $8)`, [
      versionId,
      versionCode,
      app.id,
      region,
      currency,
      JSON.stringify(cardsSnapshot),
      includeMemberships
        ? `Sync SuperWagie CN personal memberships & credit packs (${cardsSnapshot.length} cards, >=200% margin)`
        : 'Sync SuperWagie CN personal credit packs (4 tiers)',
      operatorUserId,
    ]);

    return {
      dryRun: false,
      appId: app.id,
      changed: true,
      versionId,
      versionCode,
      cardCount: cardsSnapshot.length,
    };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--dry-run' && arg !== '--all-cards')) {
    throw new Error('Expected --dry-run, --all-cards, or no arguments');
  }
  const dryRun = args.includes('--dry-run');
  const includeMemberships = args.includes('--all-cards');
  const config = readConfig(process.env);
  const pool = new pg.Pool({ connectionString: config.databaseUrl, connectionTimeoutMillis: 5000 });
  try {
    const { rows: [operator] } = await pool.query(`
      SELECT user_id FROM oidc_identities WHERE issuer = $1 AND subject = ANY($2)
      ORDER BY user_id LIMIT 1`, [config.issuer.href, [...config.operatorSubjects]]);
    if (!operator) throw new Error('A registered deployment operator is required to sync product cards');
    const result = await syncSuperWagieCnPersonalCreditPacks(pool, {
      operatorUserId: operator.user_id,
      region: config.region,
      currency: config.currency,
      dryRun,
      includeMemberships,
    });
    console.log(JSON.stringify({ ok: true, ...result }, null, 2));
  } finally {
    await pool.end();
  }
}
