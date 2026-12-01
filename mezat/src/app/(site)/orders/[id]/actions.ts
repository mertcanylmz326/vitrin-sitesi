'use server';

import { DisputeReason } from '@prisma/client';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { fail, ok, optStr, str, zodFail, type ActionState } from '@/lib/action';
import { requireUser } from '@/lib/rbac';
import { moneySchema } from '@/lib/validators';
import Decimal from 'decimal.js';
import { addDisputeMessage, openDispute } from '@/server/disputes';
import { OrderError } from '@/server/orders';
import { confirmDelivery } from '@/server/shipping';
import { saveUpload } from '@/server/storage';

async function maybeUpload(fd: FormData): Promise<string[]> {
  const f = fd.get('file');
  if (f instanceof File && f.size > 0) return [(await saveUpload(f, 'dispute')).key];
  return [];
}

export async function confirmDeliveryAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await confirmDelivery(str(fd, 'orderId'), user.id);
  } catch (e) {
    return fail(e instanceof OrderError ? e.message : 'İşlem yapılamadı.');
  }
  revalidatePath(`/orders/${str(fd, 'orderId')}`);
  return ok('Teslimi onayladınız. Teşekkürler!');
}

const disputeSchema = z.object({
  orderId: z.string().min(1),
  reason: z.nativeEnum(DisputeReason),
  description: z.string().trim().min(20, 'Sorunu en az 20 karakterle anlatın').max(2000),
  requestedRefund: moneySchema.optional().or(z.literal('').transform(() => undefined)),
});

export async function openDisputeAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const p = disputeSchema.safeParse(Object.fromEntries(fd));
  if (!p.success) return zodFail(p.error);
  try {
    await openDispute({ orderId: p.data.orderId, userId: user.id, reason: p.data.reason, description: p.data.description, attachments: await maybeUpload(fd), requestedRefund: p.data.requestedRefund ? new Decimal(p.data.requestedRefund) : undefined });
  } catch (e) {
    return fail(e instanceof OrderError || e instanceof Error ? e.message : 'Talep açılamadı.');
  }
  revalidatePath(`/orders/${p.data.orderId}`);
  return ok('Talebiniz alındı. Ödeme, sonuçlanana kadar havuzda bekletilecek.');
}

export async function disputeMessageAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const body = str(fd, 'body');
  if (body.length < 2) return fail('Mesaj boş olamaz.');
  try {
    await addDisputeMessage({ disputeId: str(fd, 'disputeId'), userId: user.id, body: body.slice(0, 2000), attachments: await maybeUpload(fd) });
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'Mesaj gönderilemedi.');
  }
  revalidatePath(`/orders/${optStr(fd, 'orderId') ?? ''}`);
  return ok('Mesajınız gönderildi.');
}
