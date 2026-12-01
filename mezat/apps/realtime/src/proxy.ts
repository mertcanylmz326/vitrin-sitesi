import Decimal from 'decimal.js';

/**
 * Proxy (otomatik maksimum) teklif çözümleyici - SAF fonksiyon, I/O yok.
 *
 * Model (eBay tarzı): Her katılımcının bir "maksimum"u vardır.
 *  - Elle teklif: max = teklif tutarı.
 *  - Proxy teklif: max = kullanıcının gizli tavanı.
 * Mevcut lider yalnızca aktif proxy'si varsa currentPrice'tan yüksek bir max'a sahiptir.
 * Eşitlikte önce teklif veren (lider) kazanır.
 *
 * Çıktı: veritabanına sırayla yazılacak teklifler (geçmişte görünecek merdiven).
 */

export type PlannedBidType = 'MANUAL' | 'PROXY';

export interface PlannedBid {
  userId: string;
  amount: Decimal;
  type: PlannedBidType;
}

export interface ResolveInput {
  increment: Decimal;
  /** Mevcut lider; yoksa (ilk teklif) null. max >= currentPrice olmalı. */
  leader: { userId: string; max: Decimal } | null;
  /** Yeni teklif veren. amount >= minimum geçerli teklif, max >= amount. */
  bidder: { userId: string; amount: Decimal; max: Decimal };
}

export interface ResolveResult {
  bids: PlannedBid[];
  winnerId: string;
  loserId: string | null;
  finalPrice: Decimal;
  /** Kazananın kalan gizli tavanı (finalPrice'a eşitse proxy tükenmiş demektir). */
  winnerMax: Decimal;
}

export function resolveBidding({ increment, leader, bidder }: ResolveInput): ResolveResult {
  const first: PlannedBid = { userId: bidder.userId, amount: bidder.amount, type: 'MANUAL' };

  if (!leader) {
    return {
      bids: [first],
      winnerId: bidder.userId,
      loserId: null,
      finalPrice: bidder.amount,
      winnerMax: bidder.max,
    };
  }
  if (leader.userId === bidder.userId) {
    throw new Error('resolveBidding: teklif veren zaten lider (çağıran taraf bunu ayırmalı)');
  }

  // 1) Yeni teklif veren, liderin tavanını AŞIYOR -> yeni kişi öne geçer.
  if (bidder.max.gt(leader.max)) {
    const bids: PlannedBid[] = [first];
    // Lider, tavanı teklif tutarının üstündeyse tavanına kadar karşılık verir;
    // yeni kişi de tavanının elverdiği ölçüde (lider tavanı + artış) üste çıkar.
    if (leader.max.gt(bidder.amount)) {
      bids.push({ userId: leader.userId, amount: leader.max, type: 'PROXY' });
      bids.push({
        userId: bidder.userId,
        amount: Decimal.min(bidder.max, leader.max.plus(increment)),
        type: 'PROXY',
      });
    }
    const last = bids[bids.length - 1]!;
    return {
      bids,
      winnerId: bidder.userId,
      loserId: leader.userId,
      finalPrice: last.amount,
      winnerMax: bidder.max,
    };
  }

  // 2) Lider tavanını koruyor (eşitlikte de lider kazanır).
  const bids: PlannedBid[] = [first];
  if (bidder.max.gt(bidder.amount)) {
    bids.push({ userId: bidder.userId, amount: bidder.max, type: 'PROXY' });
  }
  const counter = Decimal.min(leader.max, bidder.max.plus(increment));
  bids.push({ userId: leader.userId, amount: counter, type: 'PROXY' });
  return {
    bids,
    winnerId: leader.userId,
    loserId: bidder.userId,
    finalPrice: counter,
    winnerMax: leader.max,
  };
}
