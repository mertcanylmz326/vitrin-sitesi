'use server';

import Decimal from 'decimal.js';
import { revalidatePath } from 'next/cache';
import { fail, ok, optStr, type ActionState } from '@/lib/action';
import { requireSeller } from '@/lib/rbac';
import { OrderError } from '@/server/orders';
import { requestPayout } from '@/server/payouts';

export async function requestPayoutAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const { seller } = await requireSeller();
  const raw = optStr(fd, 'amount')?.replace(',', '.');
  if (raw && !/^\d{1,10}(\.\d{1,2})?$/.test(raw)) return fail('Geçerli bir tutar girin.');
  try {
    await requestPayout(seller.id, raw ? new Decimal(raw) : undefined);
  } catch (e) {
    return fail(e instanceof OrderError ? e.message : 'Talep oluşturulamadı.');
  }
  revalidatePath('/seller/finance');
  return ok('Çekim talebiniz alındı. Ödeme onaylandığında IBAN\'ınıza gönderilir.');
}
