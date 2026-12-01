import type { DocumentType } from '@prisma/client';
import { prisma } from '@/lib/db';
import { audit } from './audit';
import { OrderError } from './orders';
import { paymentProvider } from './payments/index';

export const DOC_LABEL: Record<DocumentType, string> = {
  TAX_PLATE: 'Vergi levhası', SIGNATURE_CIRCULAR: 'İmza sirküleri', TRADE_REGISTRY_GAZETTE: 'Ticaret sicil gazetesi',
  IBAN_PROOF: 'IBAN belgesi (banka yazısı)', IDENTITY_CARD: 'Kimlik fotokopisi', ACTIVITY_CERTIFICATE: 'Faaliyet belgesi', OTHER: 'Diğer',
};
export const requiredDocs = (customerType: 'INDIVIDUAL' | 'CORPORATE'): DocumentType[] =>
  customerType === 'CORPORATE' ? ['TAX_PLATE', 'SIGNATURE_CIRCULAR', 'TRADE_REGISTRY_GAZETTE', 'IBAN_PROOF'] : ['TAX_PLATE', 'IDENTITY_CARD', 'IBAN_PROOF'];

/** Satıcıyı onaylar: tüm zorunlu belgeler onaylı olmalı; ödeme sağlayıcıda alt üye işyeri açılır; kullanıcı SELLER olur. */
export async function approveSeller(sellerId: string, adminId: string): Promise<void> {
  const s = await prisma.sellerProfile.findUniqueOrThrow({ where: { id: sellerId }, include: { documents: true, user: true } });
  if (s.status !== 'PENDING_REVIEW' && s.status !== 'NEEDS_REVISION') throw new OrderError('Başvuru incelenebilir durumda değil.');
  const missing = requiredDocs(s.customerType).filter((t) => !s.documents.some((d) => d.type === t && d.status === 'APPROVED'));
  if (missing.length) throw new OrderError(`Onaylı belge eksik: ${missing.map((m) => DOC_LABEL[m]).join(', ')}`);

  let key = s.paymentSubMerchantKey;
  if (!key) {
    key = await paymentProvider().registerSubMerchant({
      externalId: s.id, legalName: s.legalName, storeName: s.storeName, email: s.contactEmail, phone: s.contactPhone, address: s.businessAddress,
      iban: s.iban, taxOffice: s.taxOffice, taxNumber: s.taxNumber, isCompany: s.customerType === 'CORPORATE',
    });
  }
  await prisma.$transaction(async (tx) => {
    await tx.sellerProfile.update({ where: { id: sellerId }, data: { status: 'APPROVED', reviewedById: adminId, reviewedAt: new Date(), rejectionReason: null, revisionNote: null, paymentSubMerchantKey: key } });
    await tx.user.update({ where: { id: s.userId }, data: { role: 'SELLER' } });
    await tx.notification.create({ data: { userId: s.userId, type: 'SELLER_APPLICATION_UPDATE', title: 'Mağazanız onaylandı', body: 'Artık ürün ve mezat ekleyebilirsiniz.', data: { sellerId } } });
    await audit(tx, { actorId: adminId, action: 'SELLER_APPROVED', entityType: 'SellerProfile', entityId: sellerId });
  });
}

export async function decideSeller(sellerId: string, adminId: string, decision: 'REJECTED' | 'NEEDS_REVISION' | 'SUSPENDED', note: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const s = await tx.sellerProfile.update({
      where: { id: sellerId },
      data: { status: decision, reviewedById: adminId, reviewedAt: new Date(), rejectionReason: decision === 'NEEDS_REVISION' ? null : note, revisionNote: decision === 'NEEDS_REVISION' ? note : null },
    });
    if (decision === 'SUSPENDED') await tx.auction.updateMany({ where: { sellerId, status: 'SCHEDULED' }, data: { status: 'CANCELLED' } });
    await tx.notification.create({ data: { userId: s.userId, type: 'SELLER_APPLICATION_UPDATE', title: decision === 'NEEDS_REVISION' ? 'Başvurunuzda eksik var' : decision === 'SUSPENDED' ? 'Mağazanız askıya alındı' : 'Başvurunuz reddedildi', body: note, data: { sellerId } } });
    await audit(tx, { actorId: adminId, action: `SELLER_${decision}`, entityType: 'SellerProfile', entityId: sellerId, after: { note } });
  });
}
