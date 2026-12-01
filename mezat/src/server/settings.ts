import { prisma } from '@/lib/db';

/** Platform ayarları. DB'de (PlatformSetting) yoksa buradaki varsayılan geçerlidir. */
export const SETTING_DEFAULTS = {
  defaultCommissionPct: 12, // kural eşleşmezse
  feesVatPct: 20, // komisyon/hizmet bedeli üzerindeki KDV
  escrowHoldDays: 2, // alıcı onayından sonra havuzda bekleme (iade süresi)
  autoConfirmDays: 3, // tesliminden sonra otomatik onay
  paymentWindowHours: 24, // mezat ödeme süresi (mezat oluşturulurken kopyalanır)
  cartPaymentMinutes: 30, // sepet siparişi ödeme süresi
  shipByDays: 3, // satıcı kargolama süresi
  minPayoutAmount: 100,
  shippingFlatFee: 59.9,
  freeShippingThreshold: 1500,
  autoReleaseEscrow: false, // false: hak ediş serbest bırakma admin onayına düşer
  autoSettlement: false, // true: ödeme sağlayıcı satıcıya kendisi aktarır (Iyzico Pazaryeri)
  disputeResponseDays: 3,
} as const;

export type SettingKey = keyof typeof SETTING_DEFAULTS;
export type Settings = { [K in SettingKey]: (typeof SETTING_DEFAULTS)[K] extends boolean ? boolean : number };

export { SETTING_LABELS } from './settings-labels';

export async function getSettings(): Promise<Settings> {
  const rows = await prisma.platformSetting.findMany();
  const out: Record<string, unknown> = { ...SETTING_DEFAULTS };
  for (const r of rows) {
    if (r.key in SETTING_DEFAULTS && typeof r.value === typeof SETTING_DEFAULTS[r.key as SettingKey]) out[r.key] = r.value;
  }
  return out as Settings;
}

export async function setSetting(key: SettingKey, value: number | boolean, actorId: string): Promise<void> {
  if (typeof value !== typeof SETTING_DEFAULTS[key]) throw new Error('Ayar tipi geçersiz');
  if (typeof value === 'number' && (!Number.isFinite(value) || value < 0)) throw new Error('Ayar değeri geçersiz');
  const before = await prisma.platformSetting.findUnique({ where: { key } });
  await prisma.$transaction([
    prisma.platformSetting.upsert({ where: { key }, create: { key, value, updatedById: actorId }, update: { value, updatedById: actorId } }),
    prisma.auditLog.create({ data: { actorId, action: 'SETTING_CHANGED', entityType: 'PlatformSetting', entityId: key, before: before ? { value: before.value } : undefined, after: { value } } }),
  ]);
}
