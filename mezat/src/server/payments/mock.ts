import { env } from '@/lib/env';
import type { CheckoutInit, CheckoutInput, CheckoutResult, PaymentProvider } from './provider';

/**
 * Geliştirme sağlayıcısı: durumsuz (token içinde sepet bilgisi taşınır).
 * Üretimde KULLANILAMAZ (/pay/mock sayfası ve bu sınıf production'da hata verir).
 */
export class MockProvider implements PaymentProvider {
  readonly name = 'mock' as const;

  private guard() {
    if (env().NODE_ENV === 'production') throw new Error('Mock ödeme sağlayıcısı üretimde kullanılamaz.');
  }

  async createCheckout(i: CheckoutInput): Promise<CheckoutInit> {
    this.guard();
    const token = Buffer.from(JSON.stringify({ c: i.conversationId, t: i.totalPrice, i: i.items.map((x) => x.id) })).toString('base64url');
    return { token, redirectUrl: `${env().APP_URL}/pay/mock?token=${token}` };
  }

  async retrieveCheckout(token: string): Promise<CheckoutResult> {
    this.guard();
    const p = JSON.parse(Buffer.from(token, 'base64url').toString()) as { c: string; t: string; i: string[] };
    return {
      success: true, conversationId: p.c, paymentId: `mockpay_${p.c}`, paidPrice: p.t,
      items: p.i.map((id) => ({ itemId: id, transactionId: `mocktx_${id}` })), cardLast4: '0008', cardAssociation: 'MASTER_CARD',
    };
  }

  async approveItem(): Promise<void> {
    this.guard();
  }
  async refundItem(): Promise<{ refundId?: string }> {
    this.guard();
    return { refundId: `mockrefund_${Date.now()}` };
  }
  async registerSubMerchant(s: { externalId: string }): Promise<string> {
    this.guard();
    return `mock-sub-${s.externalId}`;
  }
}
