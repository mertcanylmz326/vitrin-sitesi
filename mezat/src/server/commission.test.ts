import { describe, expect, it } from 'vitest';
import Decimal from 'decimal.js';
import { allocate, computeBreakdown } from './breakdown';

const d = (n: number | string) => new Decimal(n);

describe('computeBreakdown', () => {
  it('örnek: 1200 TL (KDV %20 dahil), %12 komisyon, 5 TL hizmet, 59.90 kargo', () => {
    const b = computeBreakdown({
      lines: [{ unitGross: d(1200), qty: 1, vatPct: d(20), commissionPct: d(12) }],
      shippingFee: d('59.90'), serviceFee: d(5), shippingDeductionPct: d(0), feesVatPct: d(20),
    });
    expect(b.netTotal.toFixed(2)).toBe('1000.00');
    expect(b.vatTotal.toFixed(2)).toBe('200.00');
    expect(b.commissionTotal.toFixed(2)).toBe('144.00'); // 1200 x %12 (KDV dahil tutar üzerinden)
    expect(b.feesVat.toFixed(2)).toBe('29.80'); // (144+5) x %20
    expect(b.sellerEarning.toFixed(2)).toBe('1021.20'); // 1200-144-5-29.80
    expect(b.buyerTotal.toFixed(2)).toBe('1259.90');
  });

  it('değişmez kural: alıcının ödediği = satıcı hak edişi + platform payı (kuruşu kuruşuna)', () => {
    for (let n = 0; n < 300; n++) {
      const count = 1 + Math.floor(Math.random() * 4);
      const lines = Array.from({ length: count }, () => ({
        unitGross: d((Math.random() * 5000 + 1).toFixed(2)),
        qty: 1 + Math.floor(Math.random() * 3),
        vatPct: d([1, 10, 20][Math.floor(Math.random() * 3)]!),
        commissionPct: d((Math.random() * 20).toFixed(2)),
      }));
      const b = computeBreakdown({
        lines, shippingFee: d((Math.random() * 100).toFixed(2)), serviceFee: d((Math.random() * 10).toFixed(2)),
        shippingDeductionPct: d((Math.random() * 3).toFixed(2)), feesVatPct: d(20),
      });
      expect(b.sellerEarning.plus(b.platformAmount).toFixed(2)).toBe(b.buyerTotal.toFixed(2));
      // kalem payları toplamı = satıcı hak edişi
      const shares = b.lines.reduce((a, l) => a.plus(l.sellerShare), d(0));
      expect(shares.toFixed(2)).toBe(b.sellerEarning.toFixed(2));
      // net + KDV = brüt
      expect(b.netTotal.plus(b.vatTotal).toFixed(2)).toBe(b.grossTotal.toFixed(2));
    }
  });
});

describe('allocate', () => {
  it('toplam kuruşu kuruşuna korunur', () => {
    const parts = allocate(d('10.00'), [d(1), d(1), d(1)]);
    expect(parts.reduce((a, b) => a.plus(b), d(0)).toFixed(2)).toBe('10.00');
  });
});
