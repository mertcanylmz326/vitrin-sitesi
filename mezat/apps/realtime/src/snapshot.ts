import type { AuctionStatus } from '@prisma/client';
import type Decimal from 'decimal.js';
import { money } from './util';

export interface AuctionSnapshot {
  id: string;
  status: AuctionStatus;
  currentPrice: string;
  /** Şu an verilebilecek en düşük teklif. */
  minNextBid: string;
  bidCount: number;
  endsAt: string;
  extensionCount: number;
  leaderTag: string | null;
  /** Geri sayım senkronu için sunucu (DB) saati. */
  serverTime: string;
}

export function buildSnapshot(i: {
  id: string;
  status: AuctionStatus;
  startingPrice: Decimal;
  minIncrement: Decimal;
  currentPrice: Decimal;
  bidCount: number;
  endsAt: Date;
  extensionCount: number;
  leaderTag: string | null;
  now: Date;
}): AuctionSnapshot {
  const minNext = i.bidCount === 0 ? i.startingPrice : i.currentPrice.plus(i.minIncrement);
  return {
    id: i.id,
    status: i.status,
    currentPrice: money(i.currentPrice),
    minNextBid: money(minNext),
    bidCount: i.bidCount,
    endsAt: i.endsAt.toISOString(),
    extensionCount: i.extensionCount,
    leaderTag: i.leaderTag,
    serverTime: i.now.toISOString(),
  };
}
