import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getCurrentUser } from '@/lib/rbac';
import { readStored } from '@/server/storage';

export const dynamic = 'force-dynamic';
const MIME: Record<string, string> = { pdf: 'application/pdf', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', html: 'text/html; charset=utf-8' };

/** Dosya erişimi: ürün görselleri herkese açık; belge/fatura/ihtilaf ekleri yalnızca ilgili taraflara. */
export async function GET(_req: Request, { params }: { params: { key: string[] } }) {
  const key = params.key.join('/');
  if (key.includes('..')) return new NextResponse('Bad request', { status: 400 });
  const [scope] = params.key;

  if (scope !== 'product') {
    const user = await getCurrentUser();
    if (!user) return new NextResponse('Unauthorized', { status: 401 });
    let allowed = user.role === 'ADMIN';
    if (!allowed && scope === 'seller-docs') {
      allowed = !!(await prisma.sellerDocument.findFirst({ where: { fileKey: key, seller: { userId: user.id } }, select: { id: true } }));
    } else if (!allowed && scope === 'invoices') {
      allowed = !!(await prisma.invoice.findFirst({ where: { pdfKey: key, order: { OR: [{ buyerId: user.id }, { seller: { userId: user.id } }] } }, select: { id: true } }));
    } else if (!allowed && scope === 'dispute') {
      allowed = !!(await prisma.disputeMessage.findFirst({ where: { attachments: { has: key }, dispute: { order: { OR: [{ buyerId: user.id }, { seller: { userId: user.id } }] } } }, select: { id: true } }));
    }
    if (!allowed) return new NextResponse('Forbidden', { status: 403 });
  }

  try {
    const buf = await readStored(key);
    const ext = key.split('.').pop() ?? '';
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        'Content-Type': MIME[ext] ?? 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:",
        'Cache-Control': scope === 'product' ? 'public, max-age=86400, immutable' : 'private, no-store',
      },
    });
  } catch {
    return new NextResponse('Not found', { status: 404 });
  }
}
