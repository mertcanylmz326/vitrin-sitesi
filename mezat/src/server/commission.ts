import type { Prisma } from '@prisma/client';
import type Decimal from 'decimal.js';
import { prisma } from '@/lib/db';
import { D } from './breakdown';
import { SETTING_DEFAULTS } from './settings';

export * from './breakdown';

// ---------------------------------------------------------------------------
// KURAL ÇÖZÜMLEME (DB)
// ---------------------------------------------------------------------------

export interface ResolvedRule { commissionPct: Decimal; serviceFee: Decimal; shippingDeductionPct: Decimal; ruleId: string | null }

/**
 * Öncelik: satıcı (+4) > kategori (+2) > liste tipi (+1); eşitlikte `priority`.
 * Satıcıya özel `commissionOverridePct` varsa komisyon yüzdesini ezer.
 */
export async function resolveRule(
  db: Prisma.TransactionClient | typeof prisma,
  p: { categoryId: string; sellerId: string; listingType: 'FIXED_PRICE' | 'AUCTION'; at?: Date },
): Promise<ResolvedRule> {
  const at = p.at ?? new Date();
  const [rules, seller] = await Promise.all([
    db.commissionRule.findMany({
      where: {
        isActive: true,
        validFrom: { lte: at },
        OR: [{ validTo: null }, { validTo: { gte: at } }],
        AND: [
          { OR: [{ categoryId: p.categoryId }, { categoryId: null }] },
          { OR: [{ sellerId: p.sellerId }, { sellerId: null }] },
          { OR: [{ listingType: p.listingType }, { listingType: null }] },
        ],
      },
    }),
    db.sellerProfile.findUnique({ where: { id: p.sellerId }, select: { commissionOverridePct: true } }),
  ]);
  const score = (r: (typeof rules)[number]) => (r.sellerId ? 4 : 0) + (r.categoryId ? 2 : 0) + (r.listingType ? 1 : 0);
  const best = [...rules].sort((a, b) => score(b) - score(a) || b.priority - a.priority)[0];

  const defPct = await db.platformSetting.findUnique({ where: { key: 'defaultCommissionPct' } });
  const fallbackPct = typeof defPct?.value === 'number' ? defPct.value : SETTING_DEFAULTS.defaultCommissionPct;

  return {
    commissionPct: seller?.commissionOverridePct ? D(seller.commissionOverridePct) : best ? D(best.commissionPct) : D(fallbackPct),
    serviceFee: best ? D(best.serviceFee) : D(0),
    shippingDeductionPct: best ? D(best.shippingDeductionPct) : D(0),
    ruleId: best?.id ?? null,
  };
}
