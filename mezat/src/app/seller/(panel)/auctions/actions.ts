'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { fail, optStr, str, zodFail, type ActionState } from '@/lib/action';
import { prisma } from '@/lib/db';
import { requireSeller } from '@/lib/rbac';
import { parseIstanbulLocal } from '@/lib/utils';
import { moneySchema } from '@/lib/validators';
import { getSettings } from '@/server/settings';

const schema = z.object({
  productId: z.string().min(1, 'Ürün seçin'),
  startingPrice: moneySchema,
  minIncrement: moneySchema,
  reservePrice: moneySchema.optional().or(z.literal('').transform(() => undefined)),
  startsAt: z.string(),
  endsAt: z.string(),
  streamUrl: z.string().url().max(300).optional().or(z.literal('').transform(() => undefined)),
});

export async function createAuctionAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const { seller } = await requireSeller();
  const p = schema.safeParse(Object.fromEntries(fd));
  if (!p.success) return zodFail(p.error);
  const d = p.data;
  const starting = Number(d.startingPrice);
  const inc = Number(d.minIncrement);
  const reserve = d.reservePrice ? Number(d.reservePrice) : null;
  if (starting <= 0) return fail('Başlangıç fiyatı sıfırdan büyük olmalı.', { startingPrice: ['Geçersiz'] });
  if (inc < 1) return fail('Minimum artış en az 1 TL olmalı.', { minIncrement: ['En az 1 TL'] });
  if (reserve !== null && reserve < starting) return fail('Rezerv fiyat başlangıç fiyatından düşük olamaz.', { reservePrice: ['Başlangıçtan düşük olamaz'] });
  const startsAt = parseIstanbulLocal(d.startsAt);
  const endsAt = parseIstanbulLocal(d.endsAt);
  if (!startsAt || !endsAt) return fail('Tarih/saat geçersiz.');
  if (startsAt.getTime() < Date.now() + 5 * 60_000) return fail('Başlangıç en az 5 dakika sonrası olmalı.', { startsAt: ['En az 5 dk sonrası'] });
  if (endsAt.getTime() < startsAt.getTime() + 10 * 60_000) return fail('Mezat en az 10 dakika sürmeli.', { endsAt: ['Başlangıçtan en az 10 dk sonra'] });
  if (endsAt.getTime() > startsAt.getTime() + 14 * 86_400_000) return fail('Mezat en fazla 14 gün sürebilir.', { endsAt: ['En fazla 14 gün'] });

  const product = await prisma.product.findFirst({ where: { id: d.productId, sellerId: seller.id, listingType: 'AUCTION', deletedAt: null, status: { in: ['APPROVED', 'ACTIVE'] } } });
  if (!product) return fail('Ürün mezata uygun değil (onaylı mezat ürünü olmalı).');
  if (await prisma.auction.count({ where: { productId: product.id, status: { in: ['SCHEDULED', 'LIVE', 'ENDED_PENDING_PAYMENT'] } } })) return fail('Bu ürün için zaten planlı/canlı bir mezat var.');

  const s = await getSettings();
  const a = await prisma.auction.create({
    data: {
      productId: product.id, sellerId: seller.id, status: 'SCHEDULED', startingPrice: d.startingPrice, minIncrement: d.minIncrement, reservePrice: d.reservePrice ?? null,
      currentPrice: d.startingPrice, startsAt, endsAt, originalEndsAt: endsAt, antiSnipingWindowSec: 10, antiSnipingExtendSec: 15, maxExtensions: 60,
      paymentWindowHours: s.paymentWindowHours, streamUrl: d.streamUrl ?? null, streamProvider: d.streamUrl ? 'external' : null,
    },
  });
  redirect(`/seller/auctions/${a.id}`);
}

/** Kilit altında iptal: teklif geldiyse (yarışla birlikte) iptal edilemez. */
export async function cancelAuctionAction(fd: FormData) {
  const { seller } = await requireSeller();
  const id = str(fd, 'id');
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Auction" WHERE id = ${id} FOR UPDATE`;
    const a = await tx.auction.findFirst({ where: { id, sellerId: seller.id } });
    if (!a || !['SCHEDULED', 'LIVE'].includes(a.status) || a.bidCount > 0) return;
    await tx.auction.update({ where: { id }, data: { status: 'CANCELLED', closedAt: new Date(), version: { increment: 1 } } });
  });
  revalidatePath(`/seller/auctions/${id}`);
}

export async function updateStreamAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const { seller } = await requireSeller();
  const url = optStr(fd, 'streamUrl');
  if (url && !z.string().url().safeParse(url).success) return fail('Geçerli bir bağlantı girin.');
  const r = await prisma.auction.updateMany({ where: { id: str(fd, 'id'), sellerId: seller.id, status: { in: ['SCHEDULED', 'LIVE'] } }, data: { streamUrl: url ?? null, streamProvider: url ? 'external' : null } });
  return r.count ? { ok: true, message: 'Yayın bağlantısı güncellendi.' } : fail('Güncellenemedi.');
}
