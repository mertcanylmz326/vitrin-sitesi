import { Prisma, PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { config } from './config';

export const prisma = new PrismaClient({ log: [{ emit: 'stdout', level: 'error' }] });

/** Genel amaçlı Redis (rate limit, pub/sub). */
export const redis = new Redis(config.REDIS_URL);
/** BullMQ için ayrı bağlantı (maxRetriesPerRequest: null zorunlu). */
export const bullConnection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

type Tx = Prisma.TransactionClient;

/**
 * Mezat satırını transaction bitene kadar kilitler.
 * Aynı mezata gelen tüm teklifler / kapanış / başlatma bu noktada SIRAYA girer.
 * lock_timeout (çağıran SET LOCAL ile ayarlar) aşılırsa PG 55P03 hatası fırlar.
 */
export async function lockAuction(tx: Tx, auctionId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Auction" WHERE id = ${auctionId} FOR UPDATE`;
}

/**
 * Kilidi aldıktan SONRA veritabanı saatini okur.
 * now() transaction BAŞLANGIÇ zamanını verir (kilitte beklemişsek bayat olur);
 * clock_timestamp() gerçek anı verir. Bitiş kararı daima tek saatten (DB) verilir,
 * böylece uygulama sunucuları arasındaki saat farkı sonucu etkilemez.
 */
export async function dbNow(tx: Tx): Promise<Date> {
  const rows = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  return rows[0]!.now;
}
