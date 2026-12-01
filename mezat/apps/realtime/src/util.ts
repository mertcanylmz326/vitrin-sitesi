import { createHash } from 'node:crypto';
import Decimal from 'decimal.js';
import { config } from './config';
import { BidError } from './errors';

const MONEY_RE = /^\d{1,10}(\.\d{1,2})?$/;

/** İstemciden gelen tutarı doğrular: pozitif, en çok 2 ondalık, üst sınırlı. */
export function parseMoney(v: unknown, field: string): Decimal {
  if (typeof v !== 'string' || !MONEY_RE.test(v)) {
    throw new BidError('INVALID_AMOUNT', `${field}: geçersiz tutar.`);
  }
  const d = new Decimal(v);
  if (d.lte(0) || d.gt(config.MAX_BID_AMOUNT)) {
    throw new BidError('INVALID_AMOUNT', `${field}: tutar izin verilen aralıkta değil.`);
  }
  return d;
}

/** Prisma.Decimal -> decimal.js (sınırda tek tipe indirgeme). */
export const toDec = (x: { toString(): string }): Decimal => new Decimal(x.toString());
export const money = (d: Decimal): string => d.toFixed(2);

/** Teklif geçmişinde gösterilecek anonim etiket: "A***n #7f". Kimlik sızdırmaz. */
export function maskName(name: string | null | undefined, userId: string): string {
  const n = (name ?? 'Kullanıcı').trim() || 'Kullanıcı';
  const tag = createHash('sha256').update(userId + config.MASK_SALT).digest('hex').slice(0, 2);
  const tail = n.length > 1 ? n.slice(-1) : '';
  return `${n.charAt(0).toLocaleUpperCase('tr')}***${tail} #${tag}`;
}
