export interface AddressLike { contactName: string; city: string; address: string; zipCode?: string; country?: string }

export interface BasketItem {
  id: string; // OrderItem.id veya "ship-<orderId>"
  name: string;
  category: string;
  price: string; // KDV dahil brüt, "123.45"
  subMerchantKey?: string;
  subMerchantPrice?: string; // satıcıya aktarılacak pay
}

export interface CheckoutInput {
  conversationId: string; // checkoutGroupId
  totalPrice: string;
  callbackUrl: string;
  ip: string;
  buyer: { id: string; name: string; surname: string; email: string; phone: string; identityNumber: string; registeredAt: Date; lastLoginAt: Date; address: string; city: string };
  shippingAddress: AddressLike;
  billingAddress: AddressLike;
  items: BasketItem[];
}

export interface CheckoutInit { token: string; redirectUrl: string }

export interface CheckoutResult {
  success: boolean;
  conversationId?: string;
  paymentId?: string;
  paidPrice?: string;
  items: { itemId: string; transactionId: string }[];
  cardLast4?: string;
  cardAssociation?: string;
  failure?: string;
}

export interface SubMerchantInput {
  externalId: string; // SellerProfile.id
  legalName: string; storeName: string; email: string; phone: string; address: string; iban: string;
  taxOffice: string; taxNumber: string; isCompany: boolean;
}

/**
 * Pazaryeri ödeme sağlayıcısı soyutlaması. Kart verisi ASLA bu uygulamaya gelmez:
 * ödeme sağlayıcının barındırılan sayfasında alınır (PCI kapsamı dışı kalır).
 */
export interface PaymentProvider {
  readonly name: 'mock' | 'iyzico';
  createCheckout(i: CheckoutInput): Promise<CheckoutInit>;
  retrieveCheckout(token: string): Promise<CheckoutResult>;
  /** Havuzdaki kalemi satıcıya serbest bırakır (Iyzico: approval). Idempotent olmalı. */
  approveItem(transactionId: string): Promise<void>;
  refundItem(i: { transactionId: string; amount: string; ip: string }): Promise<{ refundId?: string }>;
  registerSubMerchant(s: SubMerchantInput): Promise<string>;
}
