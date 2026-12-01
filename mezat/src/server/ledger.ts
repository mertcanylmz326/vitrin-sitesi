import type { LedgerEntryType, Prisma } from '@prisma/client';
import Decimal from 'decimal.js';
import { D } from './breakdown';

export interface LedgerInput { type: LedgerEntryType; amount: Decimal; orderId?: string; payoutId?: string; description: string }

/**
 * Satıcı cari hesabına kayıt ekler (append-only). Satıcı satırı kilitlenir; bakiye,
 * kilit altında mevcut kayıtların toplamından hesaplanır -> eşzamanlı yazımlarda sıra bozulmaz.
 * Alacak (+), borç (-).
 */
export async function appendLedger(tx: Prisma.TransactionClient, sellerId: string, entries: LedgerInput[]): Promise<Decimal> {
  await tx.$queryRaw`SELECT id FROM "SellerProfile" WHERE id = ${sellerId} FOR UPDATE`;
  const agg = await tx.ledgerEntry.aggregate({ where: { sellerId }, _sum: { amount: true } });
  const last = await tx.ledgerEntry.findFirst({ where: { sellerId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { createdAt: true } });
  let balance = agg._sum.amount ? D(agg._sum.amount) : D(0);
  let ts = Math.max(Date.now(), (last?.createdAt.getTime() ?? 0) + 1);
  for (const e of entries) {
    if (e.amount.isZero()) continue;
    balance = balance.plus(e.amount);
    await tx.ledgerEntry.create({
      data: {
        sellerId, type: e.type, amount: e.amount.toFixed(2), balanceAfter: balance.toFixed(2),
        orderId: e.orderId, payoutId: e.payoutId, description: e.description, createdAt: new Date(ts++),
      },
    });
  }
  return balance;
}

export async function sellerBalance(db: Prisma.TransactionClient | { ledgerEntry: Prisma.TransactionClient['ledgerEntry'] }, sellerId: string): Promise<Decimal> {
  const agg = await db.ledgerEntry.aggregate({ where: { sellerId }, _sum: { amount: true } });
  return agg._sum.amount ? D(agg._sum.amount) : D(0);
}
