'use server';

import { ProductCondition } from '@prisma/client';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { fail, optStr, str, zodFail, type ActionState } from '@/lib/action';
import { prisma } from '@/lib/db';
import { requireSeller } from '@/lib/rbac';
import { randomSuffix, slugify } from '@/lib/utils';
import { moneySchema } from '@/lib/validators';
import { saveUpload } from '@/server/storage';

const schema = z.object({
  title: z.string().trim().min(5, 'Başlık en az 5 karakter').max(120),
  categoryId: z.string().min(1, 'Kategori seçin'),
  description: z.string().trim().min(30, 'Açıklama en az 30 karakter').max(5000),
  condition: z.nativeEnum(ProductCondition),
  listingType: z.enum(['FIXED_PRICE', 'AUCTION']),
  price: moneySchema.optional().or(z.literal('').transform(() => undefined)),
  stock: z.coerce.number().int().min(1).max(10_000).default(1),
  era: z.string().trim().max(60).optional(),
  originCountry: z.string().trim().max(60).optional(),
  provenance: z.string().trim().max(1000).optional(),
  authenticityNote: z.string().trim().max(1000).optional(),
  weightGrams: z.coerce.number().int().min(1).max(200_000).optional().or(z.literal('').transform(() => undefined)),
  desi: z.coerce.number().min(0.1).max(999).optional().or(z.literal('').transform(() => undefined)),
});

async function saveImages(fd: FormData, productId: string, startOrder: number): Promise<number> {
  const files = fd.getAll('images').filter((f): f is File => f instanceof File && f.size > 0).slice(0, 8);
  let order = startOrder;
  for (const f of files) {
    const s = await saveUpload(f, 'product');
    await prisma.productImage.create({ data: { productId, url: `/api/files/${s.key}`, fileKey: s.key, sortOrder: order, isPrimary: order === 0 } });
    order++;
  }
  return files.length;
}

export async function createProductAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const { seller } = await requireSeller();
  const p = schema.safeParse(Object.fromEntries(fd));
  if (!p.success) return zodFail(p.error);
  if (p.data.listingType === 'FIXED_PRICE' && (!p.data.price || Number(p.data.price) <= 0)) return fail('Sabit fiyatlı ürün için fiyat girin.', { price: ['Fiyat gerekli'] });
  const files = fd.getAll('images').filter((f) => f instanceof File && f.size > 0);
  if (files.length === 0) return fail('En az bir ürün görseli yükleyin.', { images: ['En az 1 görsel gerekli'] });

  const cat = await prisma.category.findFirst({ where: { id: p.data.categoryId, isActive: true } });
  if (!cat) return fail('Kategori geçersiz.');
  const product = await prisma.product.create({
    data: {
      sellerId: seller.id, categoryId: cat.id, title: p.data.title, slug: `${slugify(p.data.title)}-${randomSuffix(5)}`, description: p.data.description,
      condition: p.data.condition, listingType: p.data.listingType, status: 'PENDING_REVIEW', price: p.data.listingType === 'FIXED_PRICE' ? p.data.price : null,
      stock: p.data.listingType === 'AUCTION' ? 1 : p.data.stock, isAntique: p.data.condition === 'ANTIQUE', era: p.data.era, originCountry: p.data.originCountry,
      provenance: p.data.provenance, authenticityNote: p.data.authenticityNote, weightGrams: p.data.weightGrams, desi: p.data.desi,
    },
  });
  try { await saveImages(fd, product.id, 0); } catch (e) {
    await prisma.product.delete({ where: { id: product.id } });
    return fail(e instanceof Error ? e.message : 'Görsel yüklenemedi.');
  }
  redirect('/seller/products');
}

/** Düzenleme: metin değişirse ürün yeniden incelemeye gider; yalnızca fiyat/stok değişirse yayında kalır. */
export async function updateProductAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const { seller } = await requireSeller();
  const id = str(fd, 'id');
  const cur = await prisma.product.findFirst({ where: { id, sellerId: seller.id, deletedAt: null }, include: { images: true } });
  if (!cur) return fail('Ürün bulunamadı.');
  if (cur.status === 'SOLD') return fail('Satılmış ürün düzenlenemez.');
  const p = schema.safeParse({ ...Object.fromEntries(fd), listingType: cur.listingType });
  if (!p.success) return zodFail(p.error);
  if (cur.listingType === 'FIXED_PRICE' && (!p.data.price || Number(p.data.price) <= 0)) return fail('Fiyat gerekli.', { price: ['Fiyat gerekli'] });
  if (cur.listingType === 'AUCTION' && (await prisma.auction.count({ where: { productId: id, status: { in: ['SCHEDULED', 'LIVE', 'ENDED_PENDING_PAYMENT'] } } })) > 0) return fail('Planlı/canlı mezatı olan ürün düzenlenemez.');

  const textChanged = cur.title !== p.data.title || cur.description !== p.data.description || cur.condition !== p.data.condition || cur.categoryId !== p.data.categoryId || fd.getAll('images').some((f) => f instanceof File && f.size > 0);
  await prisma.product.update({
    where: { id },
    data: {
      title: p.data.title, description: p.data.description, condition: p.data.condition, categoryId: p.data.categoryId, price: cur.listingType === 'FIXED_PRICE' ? p.data.price : null,
      stock: cur.listingType === 'AUCTION' ? 1 : p.data.stock, isAntique: p.data.condition === 'ANTIQUE', era: p.data.era, originCountry: p.data.originCountry,
      provenance: p.data.provenance, authenticityNote: p.data.authenticityNote, weightGrams: p.data.weightGrams, desi: p.data.desi,
      ...(textChanged ? { status: 'PENDING_REVIEW' as const, rejectionReason: null, reviewedAt: null } : {}),
    },
  });
  try { await saveImages(fd, id, cur.images.length); } catch (e) { return fail(e instanceof Error ? e.message : 'Görsel yüklenemedi.'); }
  revalidatePath('/seller/products');
  return { ok: true, message: textChanged ? 'Kaydedildi. Değişiklikler yönetici onayından sonra yayına girer.' : 'Kaydedildi.' };
}

export async function archiveProductAction(fd: FormData) {
  const { seller } = await requireSeller();
  const id = str(fd, 'id');
  const busy = await prisma.auction.count({ where: { productId: id, status: { in: ['SCHEDULED', 'LIVE', 'ENDED_PENDING_PAYMENT'] } } });
  if (busy === 0) await prisma.product.updateMany({ where: { id, sellerId: seller.id, status: { not: 'SOLD' } }, data: { status: 'ARCHIVED', deletedAt: new Date() } });
  revalidatePath('/seller/products');
}
void optStr;
