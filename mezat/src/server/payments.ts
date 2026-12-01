import { PaymentStatus, Prisma } from '@prisma/client';
import { env } from '@/lib/env';
import { prisma } from '@/lib/db';
import { allocate, D } from './commission';
import { billingIdentity, markOrderPaid, OrderError } from './orders';
import { paymentProvider } from './payments/index';
import type { BasketItem } from './payments/provider';

interface Snap { fullName: string; phone: string; city: string; district: string; addressLine: string; postalCode: string | null }
interface BillingSnap { customerType: string; fullName: string; companyName?: string | null; tcknEnc?: string | null; taxNumberEnc?: string | null; city: string; district: string; addressLine: string; postalCode: string | null }

/** Ödeme sağlayıcının barındırılan sayfasına yönlendirme adresini üretir. Kart verisi bu uygulamaya gelmez. */
export async function startPayment(userId: string, groupId: string, ip: string): Promise<{ redirectUrl: string }> {
  const orders = await prisma.order.findMany({
    where: { checkoutGroupId: groupId, buyerId: userId, status: 'AWAITING_PAYMENT' },
    include: { items: true, seller: true, buyer: { select: { id: true, name: true, email: true, phone: true, createdAt: true, lastLoginAt: true } } },
  });
  const first = orders[0];
  if (!first) throw new OrderError('Ödenecek sipariş bulunamadı.');
  if (orders.some((o) => o.paymentDueAt && o.paymentDueAt <= new Date())) throw new OrderError('Ödeme süresi doldu.');

  const provider = paymentProvider();
  const basket: BasketItem[] = [];
  for (const o of orders) {
    const key = o.seller.paymentSubMerchantKey;
    if (!key) throw new OrderError('Satıcının ödeme hesabı henüz hazır değil. Lütfen daha sonra deneyin.');
    const shared = D(o.serviceFeeAmount).plus(D(o.feesVatAmount)).plus(D(o.shippingDeduction));
    const shares = allocate(shared, o.items.map((i) => D(i.lineTotal)));
    o.items.forEach((it, idx) =>
      basket.push({
        id: it.id, name: it.titleSnapshot, category: 'Bit Pazarı', price: D(it.lineTotal).toFixed(2), subMerchantKey: key,
        subMerchantPrice: D(it.lineTotal).minus(D(it.commissionAmount)).minus(shares[idx]!).toFixed(2),
      }),
    );
    if (D(o.shippingFee).gt(0)) basket.push({ id: `ship-${o.id}`, name: 'Kargo', category: 'Kargo', price: D(o.shippingFee).toFixed(2), subMerchantKey: key, subMerchantPrice: '0.00' });
  }
  const total = orders.reduce((a, o) => a.plus(D(o.buyerTotal)), D(0));
  const sum = basket.reduce((a, b) => a.plus(D(b.price)), D(0));
  if (!sum.eq(total)) throw new Error(`Sepet kalemleri toplamı (${sum}) sipariş toplamına (${total}) eşit değil`);

  const d = first.deliveryAddressSnapshot as unknown as Snap;
  const b = first.billingAddressSnapshot as unknown as BillingSnap;
  const [name, ...rest] = (first.buyer.name ?? 'Müşteri').split(' ');
  const init = await provider.createCheckout({
    conversationId: groupId, totalPrice: total.toFixed(2), callbackUrl: `${env().APP_URL}/api/payments/callback`, ip,
    buyer: {
      id: first.buyer.id, name: name ?? 'Müşteri', surname: rest.join(' ') || '-', email: first.buyer.email, phone: first.buyer.phone ?? '+905000000000',
      identityNumber: billingIdentity(b), registeredAt: first.buyer.createdAt, lastLoginAt: first.buyer.lastLoginAt ?? new Date(), address: d.addressLine, city: d.city,
    },
    shippingAddress: { contactName: d.fullName, city: d.city, address: `${d.addressLine} ${d.district}`, zipCode: d.postalCode ?? undefined },
    billingAddress: { contactName: b.companyName ?? b.fullName, city: b.city, address: `${b.addressLine} ${b.district}`, zipCode: b.postalCode ?? undefined },
    items: basket,
  });

  for (const o of orders) {
    const conversationId = `${groupId}:${o.id}`;
    const data = { provider: provider.name.toUpperCase(), amount: o.buyerTotal, ipAddress: ip, rawResponse: { token: init.token } as Prisma.InputJsonValue };
    await prisma.payment.upsert({
      where: { conversationId },
      create: { orderId: o.id, conversationId, status: PaymentStatus.INITIATED, ...data },
      update: { status: PaymentStatus.INITIATED, failureCode: null, failureMessage: null, ...data },
    });
  }
  return { redirectUrl: init.redirectUrl };
}

/**
 * Sağlayıcı geri dönüşünü (callback) kesinleştirir. IDEMPOTENT: aynı token birden çok gelebilir.
 * Tutar sağlayıcının bildirdiği tutarla birebir doğrulanmadan sipariş "ödendi" olmaz.
 */
export async function finalizeCheckout(token: string): Promise<{ ok: boolean; groupId: string | null; message?: string }> {
  const provider = paymentProvider();
  const result = await provider.retrieveCheckout(token);
  const groupId = result.conversationId ?? null;
  if (!groupId) return { ok: false, groupId, message: 'Ödeme oturumu doğrulanamadı.' };

  const payments = await prisma.payment.findMany({ where: { conversationId: { startsWith: `${groupId}:` } }, include: { order: { include: { items: true } } } });
  if (payments.length === 0) return { ok: false, groupId, message: 'Ödeme kaydı bulunamadı.' };
  if (payments.every((p) => p.status === 'SUCCEEDED')) return { ok: true, groupId };

  if (!result.success) {
    await prisma.payment.updateMany({ where: { conversationId: { startsWith: `${groupId}:` }, status: { not: 'SUCCEEDED' } }, data: { status: PaymentStatus.FAILED, failureMessage: result.failure?.slice(0, 250) } });
    return { ok: false, groupId, message: result.failure ?? 'Ödeme tamamlanamadı.' };
  }

  const expected = payments.reduce((a, p) => a.plus(D(p.amount)), D(0));
  if (!result.paidPrice || !D(result.paidPrice).eq(expected)) {
    await prisma.auditLog.create({ data: { action: 'PAYMENT_AMOUNT_MISMATCH', entityType: 'CheckoutGroup', entityId: groupId, after: { expected: expected.toFixed(2), paid: result.paidPrice ?? null, paymentId: result.paymentId ?? null } } });
    await prisma.payment.updateMany({ where: { conversationId: { startsWith: `${groupId}:` } }, data: { status: PaymentStatus.FAILED, failureCode: 'AMOUNT_MISMATCH', failureMessage: 'Tutar uyuşmazlığı: yönetici incelemesi gerekli' } });
    return { ok: false, groupId, message: 'Ödeme tutarı doğrulanamadı. Destek ekibimiz sizinle iletişime geçecek.' };
  }

  const itemTx = Object.fromEntries(result.items.map((i) => [i.itemId, i.transactionId]));
  await prisma.$transaction(async (tx) => {
    for (const p of payments) {
      const claimed = await tx.payment.updateMany({
        where: { id: p.id, status: { not: PaymentStatus.SUCCEEDED } },
        data: {
          status: PaymentStatus.SUCCEEDED, providerPaymentId: result.paymentId, paidAt: new Date(), threeDsCompleted: true,
          cardLast4: result.cardLast4, cardAssociation: result.cardAssociation, rawResponse: { token, itemTx } as Prisma.InputJsonValue,
        },
      });
      if (claimed.count !== 1) continue; // başka bir istek zaten işledi
      for (const it of p.order.items) {
        const t = itemTx[it.id];
        if (t) await tx.orderItem.update({ where: { id: it.id }, data: { providerItemTransactionId: t } });
      }
      await markOrderPaid(tx, p.orderId);
    }
  }, { timeout: 20_000 });
  return { ok: true, groupId };
}
