'use server';

import Decimal from 'decimal.js';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { fail, ok, optStr, str, zodFail, type ActionState } from '@/lib/action';
import { prisma } from '@/lib/db';
import { requireAdmin } from '@/lib/rbac';
import { slugify } from '@/lib/utils';
import { addDisputeMessage, resolveDispute } from '@/server/disputes';
import { releaseEscrow } from '@/server/escrow';
import { OrderError } from '@/server/orders';
import { markPayoutPaid, rejectPayout } from '@/server/payouts';
import { refundOrder } from '@/server/refunds';
import { approveSeller, decideSeller } from '@/server/sellers';
import { SETTING_DEFAULTS, setSetting, type SettingKey } from '@/server/settings';
import { applyShipmentEvent } from '@/server/shipping';

const msg = (e: unknown) => (e instanceof Error ? e.message : 'İşlem başarısız.');
const guard = async (fn: () => Promise<void>, success: string, path?: string): Promise<ActionState> => {
  try { await fn(); } catch (e) { return fail(e instanceof OrderError || e instanceof Error ? msg(e) : 'İşlem başarısız.'); }
  if (path) revalidatePath(path);
  return ok(success);
};

// --- Satıcı ---------------------------------------------------------------
export async function approveSellerAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const a = await requireAdmin();
  return guard(() => approveSeller(str(fd, 'id'), a.id), 'Satıcı onaylandı.', `/admin/sellers/${str(fd, 'id')}`);
}
export async function decideSellerAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const a = await requireAdmin();
  const decision = z.enum(['REJECTED', 'NEEDS_REVISION', 'SUSPENDED']).safeParse(str(fd, 'decision'));
  const note = str(fd, 'note');
  if (!decision.success) return fail('Karar seçin.');
  if (note.length < 5) return fail('Satıcıya iletilecek açıklamayı yazın.');
  return guard(() => decideSeller(str(fd, 'id'), a.id, decision.data, note), 'Karar kaydedildi.', `/admin/sellers/${str(fd, 'id')}`);
}
export async function reviewDocumentAction(fd: FormData) {
  const a = await requireAdmin();
  const status = str(fd, 'status') === 'APPROVED' ? 'APPROVED' : 'REJECTED';
  await prisma.sellerDocument.update({ where: { id: str(fd, 'id') }, data: { status, reviewNote: optStr(fd, 'note') ?? null, reviewedById: a.id, reviewedAt: new Date() } });
  revalidatePath('/admin/sellers/' + str(fd, 'sellerId'));
}
export async function setSellerCommissionAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const a = await requireAdmin();
  const raw = optStr(fd, 'pct')?.replace(',', '.');
  if (raw && !(Number(raw) >= 0 && Number(raw) <= 50)) return fail('Komisyon 0-50 arasında olmalı.');
  const id = str(fd, 'id');
  await prisma.$transaction([
    prisma.sellerProfile.update({ where: { id }, data: { commissionOverridePct: raw ? raw : null } }),
    prisma.auditLog.create({ data: { actorId: a.id, action: 'SELLER_COMMISSION_OVERRIDE', entityType: 'SellerProfile', entityId: id, after: { pct: raw ?? null } } }),
  ]);
  return ok('Satıcıya özel komisyon güncellendi.');
}

// --- Ürün denetimi ----------------------------------------------------------
export async function approveProductAction(fd: FormData) {
  const a = await requireAdmin();
  const id = str(fd, 'id');
  const p = await prisma.product.findUnique({ where: { id }, include: { seller: { select: { userId: true } } } });
  if (!p || p.status !== 'PENDING_REVIEW') return;
  await prisma.$transaction([
    prisma.product.update({ where: { id }, data: p.listingType === 'FIXED_PRICE' ? { status: 'ACTIVE', publishedAt: new Date(), reviewedById: a.id, reviewedAt: new Date(), rejectionReason: null } : { status: 'APPROVED', reviewedById: a.id, reviewedAt: new Date(), rejectionReason: null } }),
    prisma.notification.create({ data: { userId: p.seller.userId, type: 'PRODUCT_REVIEW_RESULT', title: 'Ürününüz onaylandı', body: `"${p.title}" ${p.listingType === 'FIXED_PRICE' ? 'yayına alındı.' : 'onaylandı; mezat planlayabilirsiniz.'}`, data: { productId: id } } }),
    prisma.auditLog.create({ data: { actorId: a.id, action: 'PRODUCT_APPROVED', entityType: 'Product', entityId: id } }),
  ]);
  revalidatePath('/admin/products');
}
export async function rejectProductAction(fd: FormData) {
  const a = await requireAdmin();
  const id = str(fd, 'id');
  const reason = str(fd, 'reason').slice(0, 300) || 'Ürün yayın kurallarına uygun bulunmadı.';
  const p = await prisma.product.findUnique({ where: { id }, include: { seller: { select: { userId: true } } } });
  if (!p) return;
  await prisma.$transaction([
    prisma.product.update({ where: { id }, data: { status: 'REJECTED', rejectionReason: reason, reviewedById: a.id, reviewedAt: new Date() } }),
    prisma.auction.updateMany({ where: { productId: id, status: 'SCHEDULED' }, data: { status: 'CANCELLED' } }),
    prisma.notification.create({ data: { userId: p.seller.userId, type: 'PRODUCT_REVIEW_RESULT', title: 'Ürününüz reddedildi', body: `"${p.title}": ${reason}`, data: { productId: id } } }),
    prisma.auditLog.create({ data: { actorId: a.id, action: 'PRODUCT_REJECTED', entityType: 'Product', entityId: id, after: { reason } } }),
  ]);
  revalidatePath('/admin/products');
}

// --- Kategori / KDV / komisyon ----------------------------------------------
export async function createCategoryAction(_: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const p = z.object({ name: z.string().trim().min(2).max(60), parentId: z.string().optional(), vatRateId: z.string().min(1, 'KDV oranı seçin') }).safeParse(Object.fromEntries(fd));
  if (!p.success) return zodFail(p.error);
  const slug = slugify(p.data.name);
  if (await prisma.category.findUnique({ where: { slug } })) return fail('Bu isimde kategori var.');
  await prisma.category.create({ data: { name: p.data.name, slug, parentId: p.data.parentId || null, vatRateId: p.data.vatRateId } });
  revalidatePath('/admin/catalog');
  return ok('Kategori eklendi.');
}
export async function updateCategoryVatAction(fd: FormData) {
  const a = await requireAdmin();
  const id = str(fd, 'id');
  await prisma.$transaction([
    prisma.category.update({ where: { id }, data: { vatRateId: str(fd, 'vatRateId') } }),
    prisma.auditLog.create({ data: { actorId: a.id, action: 'CATEGORY_VAT_CHANGED', entityType: 'Category', entityId: id, after: { vatRateId: str(fd, 'vatRateId') } } }),
  ]);
  revalidatePath('/admin/catalog');
}
export async function toggleCategoryAction(fd: FormData) {
  await requireAdmin();
  const c = await prisma.category.findUnique({ where: { id: str(fd, 'id') } });
  if (c) await prisma.category.update({ where: { id: c.id }, data: { isActive: !c.isActive } });
  revalidatePath('/admin/catalog');
}
export async function createVatAction(_: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const pct = Number(str(fd, 'ratePct').replace(',', '.'));
  if (!(pct >= 0 && pct <= 30)) return fail('KDV oranı 0-30 arasında olmalı.');
  await prisma.vatRate.create({ data: { name: `KDV %${pct}`, ratePct: pct.toFixed(2) } });
  revalidatePath('/admin/catalog');
  return ok('KDV oranı eklendi.');
}
const ruleSchema = z.object({
  categoryId: z.string().optional(), sellerId: z.string().optional(), listingType: z.enum(['FIXED_PRICE', 'AUCTION']).optional().or(z.literal('').transform(() => undefined)),
  commissionPct: z.coerce.number().min(0).max(50), serviceFee: z.coerce.number().min(0).max(1000).default(0), shippingDeductionPct: z.coerce.number().min(0).max(20).default(0), priority: z.coerce.number().int().min(0).max(100).default(0),
});
export async function createRuleAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const a = await requireAdmin();
  const p = ruleSchema.safeParse(Object.fromEntries(fd));
  if (!p.success) return zodFail(p.error);
  const r = await prisma.commissionRule.create({ data: { categoryId: p.data.categoryId || null, sellerId: p.data.sellerId || null, listingType: p.data.listingType, commissionPct: p.data.commissionPct.toFixed(2), serviceFee: p.data.serviceFee.toFixed(2), shippingDeductionPct: p.data.shippingDeductionPct.toFixed(2), priority: p.data.priority } });
  await prisma.auditLog.create({ data: { actorId: a.id, action: 'COMMISSION_RULE_CREATED', entityType: 'CommissionRule', entityId: r.id, after: p.data } });
  revalidatePath('/admin/catalog');
  return ok('Komisyon kuralı eklendi. Yeni siparişlerde geçerlidir; mevcut siparişler değişmez.');
}
export async function toggleRuleAction(fd: FormData) {
  const a = await requireAdmin();
  const r = await prisma.commissionRule.findUnique({ where: { id: str(fd, 'id') } });
  if (!r) return;
  await prisma.$transaction([
    prisma.commissionRule.update({ where: { id: r.id }, data: { isActive: !r.isActive } }),
    prisma.auditLog.create({ data: { actorId: a.id, action: 'COMMISSION_RULE_TOGGLED', entityType: 'CommissionRule', entityId: r.id, after: { isActive: !r.isActive } } }),
  ]);
  revalidatePath('/admin/catalog');
}

// --- Ayarlar ------------------------------------------------------------------
export async function saveSettingsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const a = await requireAdmin();
  try {
    for (const key of Object.keys(SETTING_DEFAULTS) as SettingKey[]) {
      const def = SETTING_DEFAULTS[key];
      if (typeof def === 'boolean') await setSetting(key, fd.get(key) === 'on', a.id);
      else {
        const n = Number(str(fd, key).replace(',', '.'));
        if (!Number.isFinite(n)) return fail(`${key}: geçersiz değer`);
        await setSetting(key, n, a.id);
      }
    }
  } catch (e) { return fail(msg(e)); }
  revalidatePath('/admin/settings');
  return ok('Ayarlar kaydedildi.');
}

// --- Sipariş / havuz / iade ------------------------------------------------------
export async function releaseEscrowAction(fd: FormData) {
  const a = await requireAdmin();
  try { await releaseEscrow(str(fd, 'orderId'), a.id); } catch (e) { console.error('release', e); }
  revalidatePath('/admin/escrow');
}
export async function refundOrderAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const a = await requireAdmin();
  const reason = str(fd, 'reason');
  if (reason.length < 5) return fail('İade nedenini yazın.');
  const raw = optStr(fd, 'amount')?.replace(',', '.');
  return guard(async () => { await refundOrder({ orderId: str(fd, 'id'), amount: raw ? new Decimal(raw) : undefined, reason, actorId: a.id, cancel: fd.get('cancel') === 'on' }); }, 'İade yapıldı.', `/admin/orders/${str(fd, 'id')}`);
}
export async function shipmentEventAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const a = await requireAdmin();
  const status = z.enum(['IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'RETURNING', 'RETURNED', 'LOST']).safeParse(str(fd, 'status'));
  if (!status.success) return fail('Durum seçin.');
  return guard(async () => {
    await applyShipmentEvent({ trackingNumber: str(fd, 'tracking'), status: status.data, description: `Yönetici güncellemesi (${a.email})` });
    await prisma.auditLog.create({ data: { actorId: a.id, action: 'SHIPMENT_MANUAL_EVENT', entityType: 'Order', entityId: str(fd, 'id'), after: { status: status.data } } });
  }, 'Kargo durumu güncellendi.', `/admin/orders/${str(fd, 'id')}`);
}
export async function retryInvoiceAction(fd: FormData) {
  await requireAdmin();
  await prisma.invoice.updateMany({ where: { id: str(fd, 'id'), status: 'ERROR' }, data: { status: 'QUEUED', retryCount: 0, errorMessage: null } });
  revalidatePath('/admin/orders');
}

// --- İhtilaf ------------------------------------------------------------------------
export async function disputeNoteAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const a = await requireAdmin();
  const status = z.enum(['AWAITING_SELLER', 'AWAITING_BUYER', 'UNDER_REVIEW']).optional().safeParse(optStr(fd, 'setStatus'));
  return guard(() => addDisputeMessage({ disputeId: str(fd, 'id'), userId: a.id, body: str(fd, 'body').slice(0, 2000), internal: fd.get('internal') === 'on', setStatus: status.success ? status.data : undefined }), 'Mesaj eklendi.', `/admin/disputes/${str(fd, 'id')}`);
}
export async function resolveDisputeAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const a = await requireAdmin();
  const outcome = z.enum(['REFUND_FULL', 'REFUND_PARTIAL', 'REJECT']).safeParse(str(fd, 'outcome'));
  const resolution = str(fd, 'resolution');
  if (!outcome.success) return fail('Karar seçin.');
  if (resolution.length < 10) return fail('Taraflara iletilecek gerekçeyi yazın (en az 10 karakter).');
  const raw = optStr(fd, 'amount')?.replace(',', '.');
  if (outcome.data === 'REFUND_PARTIAL' && !(raw && Number(raw) > 0)) return fail('Kısmi iade tutarını girin.');
  return guard(() => resolveDispute({ disputeId: str(fd, 'id'), adminId: a.id, outcome: outcome.data, amount: raw ? new Decimal(raw) : undefined, resolution }), 'İhtilaf sonuçlandırıldı.', `/admin/disputes/${str(fd, 'id')}`);
}

// --- Hak ediş ödemeleri ------------------------------------------------------------------
export async function payoutPaidAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const a = await requireAdmin();
  const ref = str(fd, 'reference');
  if (ref.length < 3) return fail('Banka işlem referansını girin.');
  return guard(() => markPayoutPaid(str(fd, 'id'), a.id, ref), 'Ödeme kaydedildi.', '/admin/payouts');
}
export async function payoutRejectAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const a = await requireAdmin();
  const reason = str(fd, 'reason');
  if (reason.length < 5) return fail('Ret nedenini yazın.');
  return guard(() => rejectPayout(str(fd, 'id'), a.id, reason), 'Talep reddedildi, tutar bakiyeye iade edildi.', '/admin/payouts');
}
