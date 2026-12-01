import { env } from '@/lib/env';
import { IyzicoProvider } from './iyzico';
import { MockProvider } from './mock';
import type { PaymentProvider } from './provider';

let p: PaymentProvider | null = null;
export function paymentProvider(): PaymentProvider {
  return (p ??= env().PAYMENT_PROVIDER === 'iyzico' ? new IyzicoProvider() : new MockProvider());
}
export type { PaymentProvider } from './provider';
