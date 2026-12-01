import { cache } from 'react';
import { redirect } from 'next/navigation';
import { auth } from './auth';
import { prisma } from './db';

/** Yetki kararları JWT'ye değil DB'ye göre verilir (rol/durum değişince anında geçerli olur). */
export const getCurrentUser = cache(async () => {
  const s = await auth();
  if (!s?.user?.id) return null;
  return prisma.user.findFirst({
    where: { id: s.user.id, deletedAt: null },
    select: {
      id: true, email: true, name: true, role: true, status: true, phone: true,
      emailVerified: true, phoneVerifiedAt: true, twoFactorEnabled: true,
      sellerProfile: { select: { id: true, status: true, storeName: true, slug: true } },
    },
  });
});

export async function requireUser() {
  const u = await getCurrentUser();
  if (!u || u.status === 'BANNED' || u.status === 'SUSPENDED') redirect('/login');
  return u;
}

export async function requireAdmin() {
  const u = await getCurrentUser();
  if (!u || u.role !== 'ADMIN' || u.status !== 'ACTIVE' || !u.twoFactorEnabled) redirect('/admin/login');
  return u;
}

/** Onaylı satıcı. Başvurmamış / onay bekleyen kullanıcı başvuru sayfasına gider. */
export async function requireSeller() {
  const u = await requireUser();
  const sp = u.sellerProfile;
  if (!sp || sp.status !== 'APPROVED' || u.role !== 'SELLER') redirect('/seller/apply');
  return { user: u, seller: sp };
}
