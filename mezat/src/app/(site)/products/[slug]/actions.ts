'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import { requireUser } from '@/lib/rbac';

export async function addToCartAction(fd: FormData) {
  const user = await requireUser();
  const productId = String(fd.get('productId') ?? '');
  const p = await prisma.product.findFirst({ where: { id: productId, status: 'ACTIVE', listingType: 'FIXED_PRICE', deletedAt: null, stock: { gt: 0 } }, include: { seller: { select: { userId: true } } } });
  if (!p || p.seller.userId === user.id) redirect('/cart');
  await prisma.cartItem.upsert({
    where: { userId_productId: { userId: user.id, productId } },
    create: { userId: user.id, productId, quantity: 1 },
    update: { quantity: { set: 1 } }, // tekil ürünlerde adet artırılmaz
  });
  revalidatePath('/cart');
  redirect('/cart');
}

export async function toggleWatchAction(fd: FormData) {
  const user = await requireUser();
  const auctionId = String(fd.get('auctionId') ?? '');
  const w = await prisma.auctionWatch.findUnique({ where: { userId_auctionId: { userId: user.id, auctionId } } });
  if (w) await prisma.auctionWatch.delete({ where: { id: w.id } });
  else await prisma.auctionWatch.create({ data: { userId: user.id, auctionId } });
  revalidatePath(`/auctions/${auctionId}`);
}
