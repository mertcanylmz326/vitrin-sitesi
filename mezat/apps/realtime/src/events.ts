/** İstemci <-> sunucu protokolü. Next.js tarafında da import edilebilir (saf tipler). */

export const C2S = {
  JOIN: 'auction:join',
  LEAVE: 'auction:leave',
  BID: 'bid:place',
  SYNC: 'time:sync',
  LOBBY_JOIN: 'lobby:join',
} as const;

export const S2C = {
  STATE: 'auction:state', // her teklif/değişiklikte güncel fiyat, bitiş, lider
  BID: 'auction:bid', // teklif geçmişine eklenecek her teklif (sırayla)
  EXTENDED: 'auction:extended', // anti-sniping uzatması
  STARTED: 'auction:started',
  ENDED: 'auction:ended',
  OUTBID: 'bid:outbid', // yalnızca geçilen kullanıcıya (user:{id} odası)
  WON: 'bid:won', // yalnızca kazanana
} as const;

export interface BidView {
  id: string;
  sequence: number;
  amount: string;
  type: 'MANUAL' | 'PROXY';
  bidderTag: string;
  createdAt: string;
}

export type Ack<T extends object = Record<string, unknown>> =
  | ({ ok: true } & T)
  | { ok: false; code: string; message: string; data?: Record<string, unknown> };

export interface PlaceBidPayload {
  auctionId: string;
  /** "125.50" biçiminde string; float ASLA gönderilmez. */
  amount: string;
  /** Otomatik maksimum teklif (isteğe bağlı). */
  maxAmount?: string;
  /** İstemci üretir (uuid). Ağ yeniden denemesinde aynı teklifin iki kez işlenmesini önler. */
  idempotencyKey: string;
  /** Olağandışı yüksek tutar (yanlış sıfır) için kullanıcı onayı. */
  confirmHighAmount?: boolean;
}
