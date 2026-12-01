'use server';

import { Prisma, type DocumentType } from '@prisma/client';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { fail, optStr, str, zodFail, type ActionState } from '@/lib/action';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/rbac';
import { slugify, randomSuffix } from '@/lib/utils';
import { isValidIban, isValidTckn, isValidVkn, phoneSchema } from '@/lib/validators';
import { requiredDocs } from '@/server/sellers';
import { saveUpload } from '@/server/storage';

const schema = z.object({
  storeName: z.string().trim().min(3, 'Mağaza adı en az 3 karakter').max(60),
  legalName: z.string().trim().min(3).max(150),
  customerType: z.enum(['INDIVIDUAL', 'CORPORATE']),
  taxNumber: z.string().trim(),
  taxOffice: z.string().trim().min(2).max(60),
  mersisNo: z.string().trim().optional(),
  tradeRegistryNo: z.string().trim().max(30).optional(),
  kepAddress: z.string().trim().email().optional().or(z.literal('').transform(() => undefined)),
  iban: z.string().trim(),
  ibanHolderName: z.string().trim().min(3).max(120),
  contactEmail: z.string().trim().email(),
  contactPhone: phoneSchema,
  businessAddress: z.string().trim().min(15, 'Açık adresi eksiksiz yazın').max(300),
  returnAddress: z.string().trim().min(15, 'İade adresini eksiksiz yazın').max(300),
  city: z.string().trim().min(2).max(40),
  district: z.string().trim().min(2).max(40),
  eInvoiceAlias: z.string().trim().max(120).optional(),
});

export async function submitApplicationAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const p = schema.safeParse(Object.fromEntries(fd));
  if (!p.success) return zodFail(p.error);
  const d = p.data;

  if (d.customerType === 'CORPORATE' ? !isValidVkn(d.taxNumber) : !isValidTckn(d.taxNumber)) {
    return fail(d.customerType === 'CORPORATE' ? 'Vergi numarası geçersiz.' : 'T.C. Kimlik No geçersiz.', { taxNumber: ['Geçerli bir numara girin'] });
  }
  if (!isValidIban(d.iban)) return fail('IBAN geçersiz.', { iban: ['Geçerli bir TR IBAN girin'] });
  if (d.customerType === 'CORPORATE' && (!d.mersisNo || !/^\d{16}$/.test(d.mersisNo))) return fail('Mersis numarası 16 haneli olmalı.', { mersisNo: ['16 haneli Mersis no girin'] });

  const existing = await prisma.sellerProfile.findUnique({ where: { userId: user.id }, include: { documents: true } });
  if (existing && !['DRAFT', 'NEEDS_REVISION', 'REJECTED'].includes(existing.status)) return fail('Başvurunuz zaten inceleniyor veya onaylı.');

  // Belgeleri doğrula ve yükle (yeni dosya yoksa mevcut onaylanmamış/bekleyen belge kullanılır)
  const needed = requiredDocs(d.customerType);
  const uploads: { type: DocumentType; saved: Awaited<ReturnType<typeof saveUpload>> }[] = [];
  for (const type of needed) {
    const f = fd.get(`doc_${type}`);
    if (f instanceof File && f.size > 0) {
      try { uploads.push({ type, saved: await saveUpload(f, 'seller-docs') }); } catch (e) { return fail(`${type}: ${e instanceof Error ? e.message : 'yüklenemedi'}`); }
    } else if (!existing?.documents.some((x) => x.type === type && x.status !== 'REJECTED')) {
      return fail('Tüm zorunlu belgeleri yüklemelisiniz.', { [`doc_${type}`]: ['Bu belge zorunlu'] });
    }
  }

  const data = {
    storeName: d.storeName, legalName: d.legalName, customerType: d.customerType, taxNumber: d.taxNumber, taxOffice: d.taxOffice,
    mersisNo: d.customerType === 'CORPORATE' ? d.mersisNo : null, tradeRegistryNo: optStr(fd, 'tradeRegistryNo') ?? null, kepAddress: d.kepAddress ?? null,
    iban: d.iban.replace(/\s+/g, '').toUpperCase(), ibanHolderName: d.ibanHolderName, contactEmail: d.contactEmail, contactPhone: d.contactPhone,
    businessAddress: d.businessAddress, returnAddress: d.returnAddress, city: d.city, district: d.district,
    isEInvoiceTaxpayer: fd.get('isEInvoiceTaxpayer') === 'on', eInvoiceAlias: d.eInvoiceAlias ?? null,
    status: 'PENDING_REVIEW' as const, submittedAt: new Date(), revisionNote: null, rejectionReason: null,
  };
  try {
    await prisma.$transaction(async (tx) => {
      const sp = existing
        ? await tx.sellerProfile.update({ where: { id: existing.id }, data })
        : await tx.sellerProfile.create({ data: { ...data, userId: user.id, slug: `${slugify(d.storeName)}-${randomSuffix(4)}` } });
      for (const u of uploads) {
        await tx.sellerDocument.deleteMany({ where: { sellerId: sp.id, type: u.type, status: { in: ['PENDING', 'REJECTED'] } } });
        await tx.sellerDocument.create({ data: { sellerId: sp.id, type: u.type, fileKey: u.saved.key, fileName: u.saved.fileName, mimeType: u.saved.mimeType, sizeBytes: u.saved.sizeBytes, checksum: u.saved.checksum } });
      }
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return fail('Bu vergi/Mersis numarası ile kayıtlı bir mağaza zaten var.');
    throw e;
  }
  redirect('/seller/apply');
}
