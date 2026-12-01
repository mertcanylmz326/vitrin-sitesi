// İstemci bileşenlerinin de kullanabilmesi için veritabanı import'u olmayan saf dosya.
export const SETTING_LABELS: Record<string, string> = {
  defaultCommissionPct: 'Varsayılan komisyon (%)',
  feesVatPct: 'Komisyon üzerindeki KDV (%)',
  escrowHoldDays: 'Havuzda bekleme süresi (gün)',
  autoConfirmDays: 'Otomatik teslim onayı (gün)',
  paymentWindowHours: 'Mezat ödeme süresi (saat)',
  cartPaymentMinutes: 'Sepet ödeme süresi (dakika)',
  shipByDays: 'Satıcı kargolama süresi (gün)',
  minPayoutAmount: 'Asgari hak ediş çekim tutarı (TL)',
  shippingFlatFee: 'Sabit kargo ücreti (TL)',
  freeShippingThreshold: 'Ücretsiz kargo eşiği (TL)',
  autoReleaseEscrow: 'Hak edişi otomatik serbest bırak',
  autoSettlement: 'Ödeme sağlayıcı satıcıya otomatik aktarsın',
  disputeResponseDays: 'İhtilafta satıcı cevap süresi (gün)',
};
