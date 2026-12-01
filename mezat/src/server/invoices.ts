import { randomUUID } from 'node:crypto';
import { InvoiceKind, InvoiceType, Prisma } from '@prisma/client';
import Decimal from 'decimal.js';
import { prisma } from '@/lib/db';
import { D } from './breakdown';
import { billingIdentity } from './orders';
import { storeBuffer } from './storage';

// ---------------------------------------------------------------------------
// Entegratör soyutlaması. Gerçek e-Fatura/e-Arşiv için özel entegratör (Paraşüt, Uyumsoft, Logo,
// Foriba vb.) sözleşmesi ve mali müşavir onayı gerekir; bu arayüzü uygulayan bir sınıf yazılıp
// `provider()` içinde değiştirilir. Mock sağlayıcı yalnızca akışı gösterir, YASAL FATURA ÜRETMEZ.
// ---------------------------------------------------------------------------
export interface InvoiceLine { name: string; qty: number; unitNet: string; vatPct: string; vat: string; gross: string }
export interface InvoicePayload {
  id: string; kind: InvoiceKind; type: InvoiceType; currency: string;
  issuer: Record<string, unknown>; recipient: Record<string, unknown>; lines: InvoiceLine[];
  subtotal: string; vatTotal: string; total: string; parentInvoiceNumber?: string | null;
}
export interface EInvoiceProvider {
  readonly name: string;
  issue(p: InvoicePayload): Promise<{ invoiceNumber: string; ettn: string; documentKey?: string }>;
}

class MockEInvoiceProvider implements EInvoiceProvider {
  readonly name = 'mock';
  async issue(p: InvoicePayload) {
    const seq = (await prisma.invoice.count({ where: { invoiceNumber: { not: null } } })) + 1;
    const invoiceNumber = `BPM${new Date().getFullYear()}${String(seq).padStart(9, '0')}`;
    const rows = p.lines.map((l) => `<tr><td>${esc(l.name)}</td><td>${l.qty}</td><td>${l.unitNet}</td><td>%${l.vatPct}</td><td>${l.vat}</td><td>${l.gross}</td></tr>`).join('');
    const html = `<!doctype html><meta charset="utf-8"><title>${invoiceNumber}</title><body style="font-family:sans-serif;max-width:760px;margin:2rem auto">
<h2>${p.kind === 'CREDIT_NOTE' ? 'İADE FATURASI' : p.type === 'E_FATURA' ? 'e-FATURA' : 'e-ARŞİV FATURA'} (TEST - yasal değildir)</h2>
<p>No: ${invoiceNumber}<br>Düzenleyen: ${esc(String(p.issuer.legalName ?? ''))}<br>Alıcı: ${esc(String(p.recipient.name ?? ''))}</p>
<table border="1" cellpadding="6" cellspacing="0" width="100%"><tr><th>Kalem</th><th>Adet</th><th>Birim (KDV hariç)</th><th>KDV</th><th>KDV tutarı</th><th>Toplam</th></tr>${rows}</table>
<p>Ara toplam: ${p.subtotal} TL<br>KDV: ${p.vatTotal} TL<br><b>Genel toplam: ${p.total} TL</b></p></body>`;
    const documentKey = `invoices/${p.id}.html`;
    await storeBuffer(documentKey, Buffer.from(html), 'text/html');
    return { invoiceNumber, ettn: randomUUID(), documentKey };
  }
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const provider = (): EInvoiceProvider => new MockEInvoiceProvider();

const platformIssuer = () => ({
  legalName: process.env.PLATFORM_LEGAL_NAME ?? 'Platform Ticaret A.Ş.', taxNumber: process.env.PLATFORM_TAX_NUMBER ?? '', taxOffice: process.env.PLATFORM_TAX_OFFICE ?? '', address: process.env.PLATFORM_ADDRESS ?? '',
});

type Tx = Prisma.TransactionClient;
const j = <T>(v: T) => v as unknown as Prisma.InputJsonValue;

/** Ürün sevkiyatında: satıcı -> alıcı satış faturası kuyruğa alınır. */
export async function queueSalesInvoice(tx: Tx, orderId: string): Promise<void> {
  if (await tx.invoice.findFirst({ where: { orderId, kind: 'SALES_TO_BUYER', status: { not: 'CANCELLED' } } })) return;
  const o = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { items: true, seller: true } });
  const billing = o.billingAddressSnapshot as unknown as { customerType: string; fullName: string; companyName?: string; isEInvoiceTaxpayer: boolean; taxOffice?: string; city: string; district: string; addressLine: string; tcknEnc?: string; taxNumberEnc?: string; email: string };
  const lines: InvoiceLine[] = o.items.map((i) => ({ name: i.titleSnapshot, qty: i.quantity, unitNet: D(i.unitPrice).toFixed(2), vatPct: D(i.vatRatePct).toFixed(2), vat: D(i.vatAmount).toFixed(2), gross: D(i.lineTotal).toFixed(2) }));
  await tx.invoice.create({
    data: {
      orderId, sellerId: o.sellerId, kind: 'SALES_TO_BUYER', type: billing.isEInvoiceTaxpayer ? 'E_FATURA' : 'E_ARSIV', status: 'QUEUED',
      issuerSnapshot: j({ legalName: o.seller.legalName, taxNumber: o.seller.taxNumber, taxOffice: o.seller.taxOffice, address: o.seller.businessAddress, eInvoiceAlias: o.seller.eInvoiceAlias }),
      recipientSnapshot: j({ ...billing, name: billing.companyName ?? billing.fullName }),
      subtotal: o.subtotal, vatTotal: o.vatTotal, total: D(o.subtotal).plus(D(o.vatTotal)).toFixed(2), lines: j(lines),
    },
  });
}

/** Hak ediş serbest bırakıldığında: platform -> satıcı komisyon/hizmet bedeli faturası. */
export async function queueCommissionInvoice(tx: Tx, orderId: string): Promise<void> {
  if (await tx.invoice.findFirst({ where: { orderId, kind: 'COMMISSION_TO_SELLER', status: { not: 'CANCELLED' } } })) return;
  const o = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { seller: true } });
  const net = D(o.commissionAmount).plus(D(o.serviceFeeAmount)).plus(D(o.shippingDeduction));
  const vat = D(o.feesVatAmount);
  const vatPct = net.isZero() ? D(0) : vat.div(D(o.commissionAmount).plus(D(o.serviceFeeAmount)).isZero() ? 1 : D(o.commissionAmount).plus(D(o.serviceFeeAmount))).times(100);
  const lines: InvoiceLine[] = [
    { name: `Pazaryeri komisyon ve hizmet bedeli (${o.orderNumber})`, qty: 1, unitNet: D(o.commissionAmount).plus(D(o.serviceFeeAmount)).toFixed(2), vatPct: vatPct.toFixed(2), vat: vat.toFixed(2), gross: D(o.commissionAmount).plus(D(o.serviceFeeAmount)).plus(vat).toFixed(2) },
    ...(D(o.shippingDeduction).gt(0) ? [{ name: `Kargo anlaşma kesintisi (${o.orderNumber})`, qty: 1, unitNet: D(o.shippingDeduction).toFixed(2), vatPct: '0.00', vat: '0.00', gross: D(o.shippingDeduction).toFixed(2) }] : []),
  ];
  await tx.invoice.create({
    data: {
      orderId, sellerId: o.sellerId, kind: 'COMMISSION_TO_SELLER', type: o.seller.isEInvoiceTaxpayer ? 'E_FATURA' : 'E_ARSIV', status: 'QUEUED',
      issuerSnapshot: j(platformIssuer()),
      recipientSnapshot: j({ name: o.seller.legalName, taxNumber: o.seller.taxNumber, taxOffice: o.seller.taxOffice, address: o.seller.businessAddress, eInvoiceAlias: o.seller.eInvoiceAlias }),
      subtotal: net.toFixed(2), vatTotal: vat.toFixed(2), total: net.plus(vat).toFixed(2), lines: j(lines),
    },
  });
}

/** İade: kesilmiş satış faturası varsa alacak (iade) faturası; henüz kesilmemişse ve tam iadeyse fatura iptal edilir. */
export async function queueCreditNote(tx: Tx, orderId: string, refundGross: Decimal): Promise<void> {
  const o = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
  const sales = await tx.invoice.findFirst({ where: { orderId, kind: 'SALES_TO_BUYER', status: { not: 'CANCELLED' } } });
  if (!sales) return;
  if (!sales.invoiceNumber) {
    if (refundGross.gte(D(o.buyerTotal).minus(D(o.shippingFee)))) await tx.invoice.update({ where: { id: sales.id }, data: { status: 'CANCELLED' } });
    return;
  }
  const gross = Decimal.min(refundGross, D(sales.total));
  const vatShare = D(sales.vatTotal).div(D(sales.total));
  const vat = gross.times(vatShare).toDecimalPlaces(2);
  const net = gross.minus(vat);
  await tx.invoice.create({
    data: {
      orderId, sellerId: sales.sellerId, kind: 'CREDIT_NOTE', type: sales.type, status: 'QUEUED', parentInvoiceId: sales.id,
      issuerSnapshot: sales.issuerSnapshot as Prisma.InputJsonValue, recipientSnapshot: sales.recipientSnapshot as Prisma.InputJsonValue,
      subtotal: net.toFixed(2), vatTotal: vat.toFixed(2), total: gross.toFixed(2),
      lines: j([{ name: `İade (${o.orderNumber})`, qty: 1, unitNet: net.toFixed(2), vatPct: D(o.vatTotal).div(D(o.subtotal)).times(100).toFixed(2), vat: vat.toFixed(2), gross: gross.toFixed(2) }]),
    },
  });
}

/** Cron: kuyruktaki faturaları entegratöre gönderir. Satır kilidi (SKIP LOCKED) ile çift gönderim engellenir. */
export async function processInvoiceQueue(limit = 20): Promise<number> {
  let done = 0;
  for (let n = 0; n < limit; n++) {
    const claimed = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Invoice"
        WHERE "retryCount" < 5 AND (status = 'QUEUED' OR (status = 'ERROR' AND "updatedAt" < now() - interval '2 minutes'))
        ORDER BY "createdAt" LIMIT 1 FOR UPDATE SKIP LOCKED`;
      const id = rows[0]?.id;
      if (!id) return false;
      const inv = await tx.invoice.findUniqueOrThrow({ where: { id }, include: { parent: true } });
      const recipient = { ...(inv.recipientSnapshot as Record<string, unknown>) };
      if (inv.kind === 'SALES_TO_BUYER' || inv.kind === 'CREDIT_NOTE') {
        recipient.identityNumber = billingIdentity(recipient as { customerType: string; tcknEnc?: string; taxNumberEnc?: string });
        delete recipient.tcknEnc; delete recipient.taxNumberEnc;
      }
      try {
        const p = provider();
        const res = await p.issue({
          id: inv.id, kind: inv.kind, type: inv.type, currency: inv.currency, issuer: inv.issuerSnapshot as Record<string, unknown>, recipient,
          lines: inv.lines as unknown as InvoiceLine[], subtotal: inv.subtotal.toString(), vatTotal: inv.vatTotal.toString(), total: inv.total.toString(),
          parentInvoiceNumber: inv.parent?.invoiceNumber,
        });
        await tx.invoice.update({ where: { id }, data: { status: 'SENT', invoiceNumber: res.invoiceNumber, ettn: res.ettn, issueDate: new Date(), pdfKey: res.documentKey, integrator: p.name, errorMessage: null } });
      } catch (e) {
        await tx.invoice.update({ where: { id }, data: { status: 'ERROR', retryCount: { increment: 1 }, errorMessage: String(e instanceof Error ? e.message : e).slice(0, 400) } });
      }
      return true;
    }, { timeout: 30_000 });
    if (!claimed) break;
    done++;
  }
  return done;
}
