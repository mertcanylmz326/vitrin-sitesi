'use server';

import bcrypt from 'bcryptjs';
import { AuthError } from 'next-auth';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { fail, ok, str, zodFail, type ActionState } from '@/lib/action';
import { signIn, signOut } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/rbac';
import { passwordSchema, phoneSchema } from '@/lib/validators';
import { issueOtp, verifyOtp } from '@/server/otp';

export async function signOutAction() {
  await signOut({ redirectTo: '/' });
}

/** Açık yönlendirmeyi (open redirect) engelle: yalnızca site içi yollar. */
const safeNext = (v: string) => (v.startsWith('/') && !v.startsWith('//') && !v.includes('\\') ? v : '/');

export async function loginAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const next = safeNext(str(fd, 'next'));
  try {
    await signIn('credentials', { email: str(fd, 'email'), password: String(fd.get('password') ?? ''), redirect: false });
  } catch (e) {
    if (e instanceof AuthError) return fail('E-posta veya şifre hatalı. Çok sayıda hatalı denemede hesap 15 dakika kilitlenir.');
    throw e;
  }
  redirect(next);
}

export async function adminLoginAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    await signIn('admin', { email: str(fd, 'email'), password: String(fd.get('password') ?? ''), code: str(fd, 'code'), redirect: false });
  } catch (e) {
    if (e instanceof AuthError) return fail('Bilgiler veya doğrulama kodu hatalı.');
    throw e;
  }
  redirect('/admin');
}

const registerSchema = z.object({
  name: z.string().trim().min(3, 'Ad soyad girin').max(80),
  email: z.string().trim().toLowerCase().email('Geçerli bir e-posta girin').max(254),
  phone: phoneSchema,
  password: passwordSchema,
  consent: z.literal('on', { errorMap: () => ({ message: 'Üyelik sözleşmesi ve KVKK aydınlatma metnini onaylamalısınız' }) }),
});

export async function registerAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const p = registerSchema.safeParse(Object.fromEntries(fd));
  if (!p.success) return zodFail(p.error);
  const exists = await prisma.user.findFirst({ where: { OR: [{ email: p.data.email }, { phone: p.data.phone }] }, select: { id: true } });
  if (exists) return fail('Bu e-posta veya telefon ile zaten bir hesap var. Giriş yapmayı deneyin.');

  const user = await prisma.user.create({
    data: { name: p.data.name, email: p.data.email, phone: p.data.phone, passwordHash: await bcrypt.hash(p.data.password, 12), role: 'CUSTOMER', status: 'PENDING_VERIFICATION' },
  });
  await Promise.all([issueOtp(user.id, 'EMAIL'), issueOtp(user.id, 'SMS')]);
  try {
    await signIn('credentials', { email: p.data.email, password: p.data.password, redirect: false });
  } catch (e) {
    if (!(e instanceof AuthError)) throw e;
  }
  redirect('/verify');
}

export async function verifyAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const channel = str(fd, 'channel') === 'SMS' ? 'SMS' : 'EMAIL';
  const code = str(fd, 'code');
  if (!/^\d{6}$/.test(code)) return fail('6 haneli kodu girin.');
  const r = await verifyOtp(user.id, channel, code);
  return r.ok ? ok(channel === 'EMAIL' ? 'E-posta adresiniz doğrulandı.' : 'Telefon numaranız doğrulandı.') : fail(r.message ?? 'Doğrulanamadı.');
}

export async function resendOtpAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const r = await issueOtp(user.id, str(fd, 'channel') === 'SMS' ? 'SMS' : 'EMAIL');
  return r.ok ? ok('Yeni kod gönderildi.') : fail(r.message ?? 'Kod gönderilemedi.');
}
