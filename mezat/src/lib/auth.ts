import bcrypt from 'bcryptjs';
import { authenticator } from 'otplib';
import NextAuth from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import { z } from 'zod';
import { authConfig } from './auth.config';
import { decrypt, hmac } from './crypto';
import { prisma } from './db';

authenticator.options = { window: 1 };

const MAX_FAILS = 5;
const LOCK_MINUTES = 15;
// Kullanıcı yokken de aynı süreyi harcamak için (zamanlama saldırısı)
const DUMMY_HASH = '$2a$12$C6UzMDM.H6dfI/f/IKcEeO5uZ1c5Yw9wq4w3q0mWQ5mQ0QmGkQ1iG';

const base = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(128) });
const adminSchema = base.extend({ code: z.string().min(6).max(20) });

async function checkPassword(email: string, password: string) {
  const user = await prisma.user.findFirst({ where: { email: email.toLowerCase(), deletedAt: null } });
  if (!user?.passwordHash) {
    await bcrypt.compare(password, DUMMY_HASH);
    return null;
  }
  if (user.lockedUntil && user.lockedUntil > new Date()) return null;
  const ok = await bcrypt.compare(password, user.passwordHash);
  if (!ok) {
    const fails = user.loginFailCount + 1;
    await prisma.user.update({
      where: { id: user.id },
      data: { loginFailCount: fails, lockedUntil: fails >= MAX_FAILS ? new Date(Date.now() + LOCK_MINUTES * 60_000) : null },
    });
    return null;
  }
  if (user.status === 'BANNED' || user.status === 'SUSPENDED') return null;
  return user;
}

async function onSuccess(userId: string, extra: Record<string, unknown> = {}) {
  await prisma.user.update({
    where: { id: userId },
    data: { loginFailCount: 0, lockedUntil: null, lastLoginAt: new Date(), ...extra },
  });
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  providers: [
    Credentials({
      id: 'credentials',
      async authorize(raw) {
        const p = base.safeParse(raw);
        if (!p.success) return null;
        const user = await checkPassword(p.data.email, p.data.password);
        if (!user || user.role === 'ADMIN') return null; // admin yalnızca 'admin' sağlayıcısıyla (2FA) girer
        await onSuccess(user.id);
        return { id: user.id, email: user.email, name: user.name, role: user.role };
      },
    }),
    Credentials({
      id: 'admin',
      async authorize(raw) {
        const p = adminSchema.safeParse(raw);
        if (!p.success) return null;
        const user = await checkPassword(p.data.email, p.data.password);
        if (!user || user.role !== 'ADMIN' || user.status !== 'ACTIVE' || !user.twoFactorEnabled || !user.twoFactorSecretEnc) return null;

        const code = p.data.code.replace(/\s/g, '');
        let valid = false;
        let remaining = user.recoveryCodesHash;
        if (/^\d{6}$/.test(code)) {
          valid = authenticator.verify({ token: code, secret: decrypt(user.twoFactorSecretEnc) });
        } else {
          const h = hmac(code.toUpperCase());
          if (user.recoveryCodesHash.includes(h)) {
            valid = true;
            remaining = user.recoveryCodesHash.filter((x) => x !== h); // tek kullanımlık
          }
        }
        if (!valid) return null;
        await onSuccess(user.id, { recoveryCodesHash: remaining });
        await prisma.auditLog.create({ data: { actorId: user.id, action: 'ADMIN_LOGIN', entityType: 'User', entityId: user.id } });
        return { id: user.id, email: user.email, name: user.name, role: user.role };
      },
    }),
  ],
});
