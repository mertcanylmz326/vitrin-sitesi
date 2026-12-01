const tl = new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY', minimumFractionDigits: 2 });
export const formatTRY = (v: { toString(): string } | number | string | null | undefined): string =>
  v === null || v === undefined ? '-' : tl.format(Number(v.toString()));

const dtf = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Istanbul' });
export const formatDate = (d: Date | string | null | undefined): string => (d ? dtf.format(new Date(d)) : '-');

export const CONDITION_LABEL: Record<string, string> = {
  NEW: 'Yeni', LIKE_NEW: 'Yeni gibi', GOOD: 'İyi', FAIR: 'Orta', FOR_PARTS: 'Parça', ANTIQUE: 'Antika',
};
export const ORDER_STATUS_LABEL: Record<string, string> = {
  AWAITING_PAYMENT: 'Ödeme bekleniyor', PAID: 'Ödendi', PREPARING: 'Hazırlanıyor', SHIPPED: 'Kargoda',
  DELIVERED: 'Teslim edildi', COMPLETED: 'Tamamlandı', CANCELLED: 'İptal', REFUND_REQUESTED: 'İade talebi',
  REFUNDED: 'İade edildi', DISPUTED: 'İhtilafta',
};
