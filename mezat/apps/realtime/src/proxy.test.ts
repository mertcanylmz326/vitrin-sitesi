import { describe, expect, it } from 'vitest';
import Decimal from 'decimal.js';
import { resolveBidding } from './proxy';

const d = (n: number) => new Decimal(n);
const inc = d(5);
const summarize = (r: ReturnType<typeof resolveBidding>) => ({
  bids: r.bids.map((b) => `${b.userId}:${b.amount.toFixed(0)}:${b.type}`),
  winner: r.winnerId,
  price: r.finalPrice.toFixed(0),
});

describe('resolveBidding', () => {
  it('ilk teklif: lider yok', () => {
    const r = resolveBidding({ increment: inc, leader: null, bidder: { userId: 'A', amount: d(50), max: d(50) } });
    expect(summarize(r)).toEqual({ bids: ['A:50:MANUAL'], winner: 'A', price: '50' });
  });

  it('lider proxy ile savunur (yeni teklifin tavanı düşük)', () => {
    const r = resolveBidding({
      increment: inc,
      leader: { userId: 'H', max: d(100) },
      bidder: { userId: 'N', amount: d(60), max: d(60) },
    });
    expect(summarize(r)).toEqual({ bids: ['N:60:MANUAL', 'H:65:PROXY'], winner: 'H', price: '65' });
    expect(r.loserId).toBe('N');
  });

  it('yeni teklifin tavanı liderinkini aşar: merdiven oluşur, fiyat lider tavanı + artış', () => {
    const r = resolveBidding({
      increment: inc,
      leader: { userId: 'H', max: d(100) },
      bidder: { userId: 'N', amount: d(60), max: d(200) },
    });
    expect(summarize(r)).toEqual({
      bids: ['N:60:MANUAL', 'H:100:PROXY', 'N:105:PROXY'],
      winner: 'N',
      price: '105',
    });
    expect(r.winnerMax.toFixed(0)).toBe('200');
  });

  it('elle teklif liderin tavanının üstünde: tek teklif, fiyat = teklif', () => {
    const r = resolveBidding({
      increment: inc,
      leader: { userId: 'H', max: d(100) },
      bidder: { userId: 'N', amount: d(120), max: d(120) },
    });
    expect(summarize(r)).toEqual({ bids: ['N:120:MANUAL'], winner: 'N', price: '120' });
  });

  it('eşitlikte önce gelen (lider) kazanır', () => {
    const r = resolveBidding({
      increment: inc,
      leader: { userId: 'H', max: d(100) },
      bidder: { userId: 'N', amount: d(100), max: d(100) },
    });
    expect(summarize(r)).toEqual({ bids: ['N:100:MANUAL', 'H:100:PROXY'], winner: 'H', price: '100' });
  });

  it('yeni kişinin proxy tavanı var ama liderin tavanı daha yüksek', () => {
    const r = resolveBidding({
      increment: inc,
      leader: { userId: 'H', max: d(100) },
      bidder: { userId: 'N', amount: d(60), max: d(90) },
    });
    expect(summarize(r)).toEqual({
      bids: ['N:60:MANUAL', 'N:90:PROXY', 'H:95:PROXY'],
      winner: 'H',
      price: '95',
    });
  });

  it('fiyat asla yeni teklif tutarının altına düşmez', () => {
    const r = resolveBidding({
      increment: inc,
      leader: { userId: 'H', max: d(62) },
      bidder: { userId: 'N', amount: d(60), max: d(300) },
    });
    expect(r.finalPrice.gte(d(60))).toBe(true);
    expect(r.winnerId).toBe('N');
    expect(r.finalPrice.toFixed(0)).toBe('67');
  });

  it('lider kendine karşı çağrılırsa hata', () => {
    expect(() =>
      resolveBidding({
        increment: inc,
        leader: { userId: 'H', max: d(100) },
        bidder: { userId: 'H', amount: d(110), max: d(110) },
      }),
    ).toThrow();
  });
});
