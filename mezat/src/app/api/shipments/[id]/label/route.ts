import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getCurrentUser } from '@/lib/rbac';
import { CARRIERS, type CarrierCode } from '@/server/shipping';

export const dynamic = 'force-dynamic';
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Basit yazdırılabilir kargo etiketi (test). Gerçek firma entegrasyonunda etiket firmanın PDF'idir. */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const user = await getCurrentUser();
  if (!user) return new NextResponse('Unauthorized', { status: 401 });
  const s = await prisma.shipment.findFirst({
    where: { id: params.id, ...(user.role === 'ADMIN' ? {} : { order: { seller: { userId: user.id } } }) },
    include: { order: { include: { seller: { select: { storeName: true, returnAddress: true } } } } },
  });
  if (!s) return new NextResponse('Not found', { status: 404 });
  const d = s.order.deliveryAddressSnapshot as { fullName: string; phone: string; city: string; district: string; addressLine: string };
  const html = `<!doctype html><meta charset="utf-8"><title>Etiket ${esc(s.trackingNumber ?? '')}</title>
<body style="font-family:sans-serif;width:10cm;border:2px solid #000;padding:12px;margin:1cm auto">
<h3>${esc(CARRIERS[s.carrier as CarrierCode] ?? s.carrier)}</h3>
<p><b>Takip:</b> ${esc(s.trackingNumber ?? '')}<br><b>Barkod:</b> <span style="font-family:monospace;font-size:20px;letter-spacing:3px">${esc(s.barcode ?? '')}</span></p>
<hr><p><b>Alıcı:</b> ${esc(d.fullName)} — ${esc(d.phone)}<br>${esc(d.addressLine)}<br>${esc(d.district)} / ${esc(d.city)}</p>
<hr><p><b>Gönderen:</b> ${esc(s.order.seller.storeName)}<br>${esc(s.order.seller.returnAddress)}</p>
<p>Sipariş: ${esc(s.order.orderNumber)}</p></body>`;
  return new NextResponse(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'", 'Cache-Control': 'private, no-store' } });
}
