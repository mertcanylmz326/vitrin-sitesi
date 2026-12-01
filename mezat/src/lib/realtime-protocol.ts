/** apps/realtime/src/events.ts ile aynı protokol (tip bağımsızlığı için kopya). */
export const C2S = { JOIN: 'auction:join', LEAVE: 'auction:leave', BID: 'bid:place', SYNC: 'time:sync' } as const;
export const S2C = {
  STATE: 'auction:state', BID: 'auction:bid', EXTENDED: 'auction:extended', STARTED: 'auction:started',
  ENDED: 'auction:ended', OUTBID: 'bid:outbid', WON: 'bid:won',
} as const;

export interface BidView { id: string; sequence: number; amount: string; type: 'MANUAL' | 'PROXY'; bidderTag: string; createdAt: string }
export interface Snapshot {
  id: string; status: string; currentPrice: string; minNextBid: string; bidCount: number; endsAt: string;
  extensionCount: number; leaderTag: string | null; serverTime: string;
}
export type Ack<T = Record<string, unknown>> = ({ ok: true } & T) | { ok: false; code: string; message: string; data?: Record<string, unknown> };
