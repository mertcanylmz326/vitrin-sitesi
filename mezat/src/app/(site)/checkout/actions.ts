'use server';

import { redirect } from 'next/navigation';
import { fail, optStr, str, type ActionState } from '@/lib/action';
import { clientIp } from '@/lib/ip';
import { requireUser } from '@/lib/rbac';
import { createCheckoutFromAuction, createCheckoutFromCart, OrderError } from '@/server/orders';
import { finalizeCheckout, startPayment } from '@/server/payments';
import { env } from '@/lib/env';
import { notFound } from 'next/navigation';

export async function checkoutAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  if (!user.emailVerified) return fail('Ödeme için e-posta adresinizi doğrulamanız gerekir.');
  const ids = { deliveryAddressId: str(fd, 'delivery'), billingAddressId: str(fd, 'billing') };
  if (!ids.deliveryAddressId || !ids.billingAddressId) return fail('Teslimat ve fatura adresi seçin.');
  const auctionId = optStr(fd, 'auction');
  let url: string;
  try {
    const { groupId } = auctionId ? await createCheckoutFromAuction(user.id, auctionId, ids) : await createCheckoutFromCart(user.id, ids);
    url = (await startPayment(user.id, groupId, clientIp())).redirectUrl;
  } catch (e) {
    if (e instanceof OrderError) return fail(e.message);
    console.error('checkout', e);
    return fail('Ödeme başlatılamadı. Siparişleriniz "Siparişlerim" sayfasında bekliyor; oradan tekrar deneyebilirsiniz.');
  }
  redirect(url);
}

/** Ödenmemiş siparişi (sepet veya kazanılan mezat) yeniden ödemeye gönderir. */
export async function payExistingAction(fd: FormData) {
  const user = await requireUser();
  let url: string;
  try {
    url = (await startPayment(user.id, str(fd, 'group'), clientIp())).redirectUrl;
  } catch (e) {
    redirect(`/orders?err=${encodeURIComponent(e instanceof OrderError ? e.message : 'Ödeme başlatılamadı')}`);
  }
  redirect(url);
}

/** Yalnızca geliştirme: mock sağlayıcıda ödemeyi tamamlar. */
export async function completeMockPaymentAction(fd: FormData) {
  if (env().NODE_ENV === 'production') notFound();
  await requireUser();
  const r = await finalizeCheckout(str(fd, 'token'));
  redirect(`/checkout/result?ok=${r.ok ? 1 : 0}${r.groupId ? `&g=${r.groupId}` : ''}`);
}
