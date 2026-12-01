'use server';

import { revalidatePath } from 'next/cache';
import { fail, ok, str, type ActionState } from '@/lib/action';
import { requireSeller } from '@/lib/rbac';
import { OrderError } from '@/server/orders';
import { CARRIERS, createShipment, markPreparing, type CarrierCode } from '@/server/shipping';

export async function shipOrderAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const { seller } = await requireSeller();
  const carrier = str(fd, 'carrier') as CarrierCode;
  try {
    await createShipment({ orderId: str(fd, 'orderId'), sellerId: seller.id, carrier });
  } catch (e) {
    return fail(e instanceof OrderError ? e.message : 'Kargo oluşturulamadı.');
  }
  revalidatePath('/seller/orders');
  return ok(`${CARRIERS[carrier]} gönderisi oluşturuldu.`);
}

export async function preparingAction(fd: FormData) {
  const { seller } = await requireSeller();
  try { await markPreparing(str(fd, 'orderId'), seller.id); } catch { /* durum zaten değişmiş olabilir */ }
  revalidatePath('/seller/orders');
}
