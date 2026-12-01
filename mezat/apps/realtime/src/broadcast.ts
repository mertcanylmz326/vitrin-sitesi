import type { Server } from 'socket.io';
import { S2C, type BidView } from './events';
import type { PlaceBidResult } from './auction-engine';
import type { AuctionSnapshot } from './snapshot';

let io: Server | null = null;
export const initBroadcaster = (server: Server) => { io = server; };

export const rooms = {
  auction: (id: string) => `auction:${id}`,
  user: (id: string) => `user:${id}`,
  lobby: 'lobby',
} as const;

/** Redis adapter sayesinde hangi instance'tan çağrılırsa çağrılsın tüm odaya ulaşır. */
export function broadcastBidResult(auctionId: string, r: PlaceBidResult): void {
  if (!io || r.kind === 'REPLAY') return;
  const room = io.to(rooms.auction(auctionId));
  for (const bid of r.newBids) room.emit(S2C.BID, { auctionId, bid } satisfies { auctionId: string; bid: BidView });
  room.emit(S2C.STATE, r.snapshot);
  if (r.extended) room.emit(S2C.EXTENDED, { auctionId, endsAt: r.snapshot.endsAt, extensionCount: r.snapshot.extensionCount });
  if (r.outbidUserId) {
    io.to(rooms.user(r.outbidUserId)).emit(S2C.OUTBID, {
      auctionId,
      currentPrice: r.snapshot.currentPrice,
      minNextBid: r.snapshot.minNextBid,
    });
  }
}

export function broadcastStarted(s: AuctionSnapshot): void {
  io?.to(rooms.auction(s.id)).to(rooms.lobby).emit(S2C.STARTED, s);
}

export function broadcastEnded(
  s: AuctionSnapshot,
  outcome: { sold: boolean; winnerId?: string; paymentDueAt?: Date },
): void {
  if (!io) return;
  io.to(rooms.auction(s.id)).to(rooms.lobby).emit(S2C.ENDED, { ...s, sold: outcome.sold });
  if (outcome.sold && outcome.winnerId) {
    io.to(rooms.user(outcome.winnerId)).emit(S2C.WON, {
      auctionId: s.id,
      finalPrice: s.currentPrice,
      paymentDueAt: outcome.paymentDueAt?.toISOString(),
    });
  }
}
