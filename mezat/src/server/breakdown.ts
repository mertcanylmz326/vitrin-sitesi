// Saf hesap: veritabanı/IO yok, birim testlenebilir.
import Decimal from 'decimal.js';

Decimal.set({ rounding: Decimal.ROUND_HALF_UP });
const r2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
export const D = (v: Decimal.Value | { toString(): string }) => new Decimal(typeof v === 'object' && !(v instanceof Decimal) ? v.toString() : (v as Decimal.Value));

// ---------------------------------------------------------------------------
// SAF HESAP (I/O yok): sipariş kırılımı
// ---------------------------------------------------------------------------

export interface LineInput { unitGross: Decimal; qty: number; vatPct: Decimal; commissionPct: Decimal }
export interface LineResult { gross: Decimal; net: Decimal; vat: Decimal; commission: Decimal; sellerShare: Decimal }
export interface Breakdown {
  lines: LineResult[];
  grossTotal: Decimal; // ürün toplamı (KDV dahil)
  netTotal: Decimal; // KDV hariç
  vatTotal: Decimal;
  shippingFee: Decimal; // alıcıdan alınır, platformda kalır
  buyerTotal: Decimal;
  commissionTotal: Decimal; // KDV hariç
  serviceFee: Decimal; // KDV hariç
  feesVat: Decimal; // komisyon + hizmet bedeli üzerindeki KDV
  shippingDeduction: Decimal;
  sellerEarning: Decimal;
  platformAmount: Decimal;
}

/** total'ı weights oranında dağıtır; toplam TAM olarak total'a eşit kalır (kalan son kaleme). */
export function allocate(total: Decimal, weights: Decimal[]): Decimal[] {
  const sum = weights.reduce((a, b) => a.plus(b), new Decimal(0));
  if (weights.length === 0) return [];
  if (sum.isZero()) return weights.map((_, i) => (i === 0 ? total : new Decimal(0)));
  const out: Decimal[] = [];
  let used = new Decimal(0);
  weights.forEach((w, i) => {
    const part = i === weights.length - 1 ? total.minus(used) : r2(total.times(w).div(sum));
    out.push(part);
    used = used.plus(part);
  });
  return out;
}

export function computeBreakdown(i: {
  lines: LineInput[]; shippingFee: Decimal; serviceFee: Decimal; shippingDeductionPct: Decimal; feesVatPct: Decimal;
}): Breakdown {
  const base = i.lines.map((l) => {
    const gross = r2(l.unitGross.times(l.qty));
    const net = r2(gross.div(new Decimal(1).plus(l.vatPct.div(100))));
    return { gross, net, vat: gross.minus(net), commission: r2(gross.times(l.commissionPct).div(100)) };
  });
  const sum = (f: (x: (typeof base)[number]) => Decimal) => base.reduce((a, x) => a.plus(f(x)), new Decimal(0));
  const grossTotal = sum((x) => x.gross);
  const commissionTotal = sum((x) => x.commission);
  const feesVat = r2(commissionTotal.plus(i.serviceFee).times(i.feesVatPct).div(100));
  const shippingDeduction = r2(grossTotal.times(i.shippingDeductionPct).div(100));
  const feesOnSeller = commissionTotal.plus(i.serviceFee).plus(feesVat).plus(shippingDeduction);
  const sellerEarning = grossTotal.minus(feesOnSeller);

  // Kalem bazlı satıcı payı: komisyon kalemin kendisinden, diğer kesintiler gross oranında dağıtılır.
  const sharedFees = i.serviceFee.plus(feesVat).plus(shippingDeduction);
  const shared = allocate(sharedFees, base.map((x) => x.gross));
  const lines: LineResult[] = base.map((x, idx) => ({ ...x, sellerShare: x.gross.minus(x.commission).minus(shared[idx]!) }));

  return {
    lines,
    grossTotal,
    netTotal: sum((x) => x.net),
    vatTotal: sum((x) => x.vat),
    shippingFee: i.shippingFee,
    buyerTotal: grossTotal.plus(i.shippingFee),
    commissionTotal,
    serviceFee: i.serviceFee,
    feesVat,
    shippingDeduction,
    sellerEarning,
    platformAmount: i.shippingFee.plus(feesOnSeller),
  };
}

