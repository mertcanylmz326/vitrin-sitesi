import Iyzipay from 'iyzipay';
import { env } from '@/lib/env';
import type { CheckoutInit, CheckoutInput, CheckoutResult, PaymentProvider, SubMerchantInput } from './provider';

/**
 * Iyzico Pazaryeri (Marketplace) bağlayıcısı - barındırılan ödeme formu (CheckoutForm).
 * UYARI: Alan adları Iyzico dokümantasyonuna göre yazıldı; canlıya almadan önce
 * sandbox hesabıyla uçtan uca (ödeme -> onay -> iade) denenmelidir.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Res = Record<string, any>;

export class IyzicoProvider implements PaymentProvider {
  readonly name = 'iyzico' as const;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private client: any;

  constructor() {
    const e = env();
    if (!e.IYZICO_API_KEY || !e.IYZICO_SECRET_KEY) throw new Error('IYZICO_API_KEY / IYZICO_SECRET_KEY tanımlı değil');
    this.client = new Iyzipay({ apiKey: e.IYZICO_API_KEY, secretKey: e.IYZICO_SECRET_KEY, uri: e.IYZICO_BASE_URL });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private call(fn: (req: any, cb: (err: unknown, res: Res) => void) => void, req: Res): Promise<Res> {
    return new Promise((resolve, reject) => fn(req, (err, res) => (err ? reject(err) : resolve(res))));
  }

  async createCheckout(i: CheckoutInput): Promise<CheckoutInit> {
    const addr = (a: CheckoutInput['shippingAddress']) => ({ contactName: a.contactName, city: a.city, country: a.country ?? 'Turkey', address: a.address, zipCode: a.zipCode ?? '' });
    const res = await this.call(this.client.checkoutFormInitialize.create.bind(this.client.checkoutFormInitialize), {
      locale: 'tr', conversationId: i.conversationId, price: i.totalPrice, paidPrice: i.totalPrice, currency: 'TRY',
      basketId: i.conversationId, paymentGroup: 'PRODUCT', callbackUrl: i.callbackUrl, enabledInstallments: [1, 2, 3, 6, 9],
      buyer: {
        id: i.buyer.id, name: i.buyer.name, surname: i.buyer.surname, gsmNumber: i.buyer.phone, email: i.buyer.email,
        identityNumber: i.buyer.identityNumber, lastLoginDate: fmt(i.buyer.lastLoginAt), registrationDate: fmt(i.buyer.registeredAt),
        registrationAddress: i.buyer.address, ip: i.ip, city: i.buyer.city, country: 'Turkey',
      },
      shippingAddress: addr(i.shippingAddress), billingAddress: addr(i.billingAddress),
      basketItems: i.items.map((b) => ({
        id: b.id, name: b.name.slice(0, 100), category1: b.category, itemType: 'PHYSICAL', price: b.price,
        ...(b.subMerchantKey ? { subMerchantKey: b.subMerchantKey, subMerchantPrice: b.subMerchantPrice } : {}),
      })),
    });
    if (res.status !== 'success' || !res.token || !res.paymentPageUrl) throw new Error(`Iyzico ödeme formu açılamadı: ${res.errorMessage ?? 'bilinmeyen hata'}`);
    return { token: res.token, redirectUrl: res.paymentPageUrl };
  }

  async retrieveCheckout(token: string): Promise<CheckoutResult> {
    const res = await this.call(this.client.checkoutForm.retrieve.bind(this.client.checkoutForm), { locale: 'tr', token });
    const success = res.status === 'success' && res.paymentStatus === 'SUCCESS';
    return {
      success, conversationId: res.conversationId, paymentId: res.paymentId, paidPrice: res.paidPrice !== undefined ? String(res.paidPrice) : undefined,
      items: ((res.itemTransactions ?? []) as Res[]).map((t) => ({ itemId: String(t.itemId), transactionId: String(t.paymentTransactionId) })),
      cardLast4: res.lastFourDigits, cardAssociation: res.cardAssociation,
      failure: success ? undefined : res.errorMessage ?? res.paymentStatus ?? 'Ödeme başarısız',
    };
  }

  async approveItem(transactionId: string): Promise<void> {
    const res = await this.call(this.client.approval.create.bind(this.client.approval), { locale: 'tr', conversationId: `approve-${transactionId}`, paymentTransactionId: transactionId });
    // Daha önce onaylanmış kalem hata dönebilir; idempotent kabul edilir.
    if (res.status !== 'success' && !/already|zaten/i.test(String(res.errorMessage ?? ''))) throw new Error(`Iyzico onayı başarısız: ${res.errorMessage}`);
  }

  async refundItem(i: { transactionId: string; amount: string; ip: string }): Promise<{ refundId?: string }> {
    const res = await this.call(this.client.refund.create.bind(this.client.refund), {
      locale: 'tr', conversationId: `refund-${i.transactionId}-${Date.now()}`, paymentTransactionId: i.transactionId, price: i.amount, currency: 'TRY', ip: i.ip,
    });
    if (res.status !== 'success') throw new Error(`Iyzico iadesi başarısız: ${res.errorMessage}`);
    return { refundId: res.paymentTransactionId ? String(res.paymentTransactionId) : undefined };
  }

  async registerSubMerchant(s: SubMerchantInput): Promise<string> {
    const res = await this.call(this.client.subMerchant.create.bind(this.client.subMerchant), {
      locale: 'tr', conversationId: s.externalId, subMerchantExternalId: s.externalId,
      subMerchantType: s.isCompany ? 'PRIVATE_COMPANY' : 'PERSONAL', address: s.address, taxOffice: s.taxOffice,
      legalCompanyTitle: s.legalName, email: s.email, gsmNumber: s.phone, name: s.storeName, iban: s.iban,
      ...(s.isCompany ? { taxNumber: s.taxNumber } : { identityNumber: s.taxNumber }), currency: 'TRY',
    });
    if (res.status !== 'success' || !res.subMerchantKey) throw new Error(`Alt üye işyeri oluşturulamadı: ${res.errorMessage}`);
    return String(res.subMerchantKey);
  }
}

const fmt = (d: Date) => d.toISOString().replace('T', ' ').slice(0, 19);
