'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { fail, ok, str, zodFail, type ActionState } from '@/lib/action';
import { encrypt, hmac } from '@/lib/crypto';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/rbac';
import { isValidTckn, isValidVkn, phoneSchema } from '@/lib/validators';

const base = z.object({
  type: z.enum(['DELIVERY', 'BILLING']),
  title: z.string().trim().min(2).max(40),
  fullName: z.string().trim().min(3).max(80),
  phone: phoneSchema,
  city: z.string().trim().min(2).max(40),
  district: z.string().trim().min(2).max(40),
  neighborhood: z.string().trim().max(60).optional(),
  addressLine: z.string().trim().min(10, 'Açık adresi eksiksiz yazın').max(250),
  postalCode: z.string().trim().max(10).optional(),
});
const billing = z.object({
  customerType: z.enum(['INDIVIDUAL', 'CORPORATE']),
  tckn: z.string().trim().optional(),
  companyName: z.string().trim().max(120).optional(),
  taxNumber: z.string().trim().optional(),
  taxOffice: z.string().trim().max(60).optional(),
  isEInvoiceTaxpayer: z.string().optional(),
});

export async function addAddressAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const p = base.safeParse(Object.fromEntries(fd));
  if (!p.success) return zodFail(p.error);

  let extra: Record<string, unknown> = {};
  if (p.data.type === 'BILLING') {
    const b = billing.safeParse(Object.fromEntries(fd));
    if (!b.success) return zodFail(b.error);
    if (b.data.customerType === 'INDIVIDUAL') {
      if (!b.data.tckn || !isValidTckn(b.data.tckn)) return fail('T.C. Kimlik No geçersiz.', { tckn: ['Geçerli bir T.C. Kimlik No girin'] });
      extra = { customerType: 'INDIVIDUAL', tcknEnc: encrypt(b.data.tckn), tcknHash: hmac(b.data.tckn) };
    } else {
      if (!b.data.taxNumber || !isValidVkn(b.data.taxNumber)) return fail('Vergi numarası geçersiz.', { taxNumber: ['Geçerli bir 10 haneli vergi numarası girin'] });
      if (!b.data.companyName || !b.data.taxOffice) return fail('Unvan ve vergi dairesi gerekli.');
      extra = { customerType: 'CORPORATE', taxNumberEnc: encrypt(b.data.taxNumber), companyName: b.data.companyName, taxOffice: b.data.taxOffice, isEInvoiceTaxpayer: b.data.isEInvoiceTaxpayer === 'on' };
    }
  }
  if ((await prisma.address.count({ where: { userId: user.id, deletedAt: null } })) >= 10) return fail('En fazla 10 adres kaydedebilirsiniz.');
  await prisma.address.create({ data: { userId: user.id, ...p.data, ...extra } });
  revalidatePath('/account');
  return ok('Adres kaydedildi.');
}

export async function deleteAddressAction(fd: FormData) {
  const user = await requireUser();
  await prisma.address.updateMany({ where: { id: str(fd, 'id'), userId: user.id }, data: { deletedAt: new Date() } });
  revalidatePath('/account');
}

export async function markNotificationsReadAction() {
  const user = await requireUser();
  await prisma.notification.updateMany({ where: { userId: user.id, readAt: null }, data: { readAt: new Date() } });
  revalidatePath('/account');
}
