import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/inputs';
import { Badge, Card, Empty, PageHeader } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { CONDITION_LABEL, formatDate, formatTRY } from '@/lib/format';
import { approveProductAction, rejectProductAction } from '../actions';

export const dynamic = 'force-dynamic';

export default async function AdminProducts() {
  const list = await prisma.product.findMany({
    where: { status: 'PENDING_REVIEW', deletedAt: null }, orderBy: { createdAt: 'asc' }, take: 30,
    include: { images: { orderBy: { sortOrder: 'asc' } }, seller: { select: { storeName: true } }, category: { select: { name: true } } },
  });
  return (
    <>
      <PageHeader title="Ürün denetimi" description="Sahte, yasaklı, lisanssız veya yanıltıcı ilanları yayına girmeden reddedin. Antika ürünlerde provenans ve orijinallik notuna dikkat edin." />
      {list.length === 0 ? <Empty title="Denetim bekleyen ürün yok" /> : (
        <div className="space-y-6">{list.map((p) => (
          <Card key={p.id} className="p-4">
            <div className="grid gap-4 md:grid-cols-[16rem_1fr]">
              <div className="grid grid-cols-2 gap-2">{p.images.slice(0, 4).map((i) => <a key={i.id} href={i.url} target="_blank" rel="noopener noreferrer"><img src={i.url} alt="" className="aspect-square w-full rounded object-cover" /></a>)}</div>
              <div className="space-y-2 text-sm">
                <div className="flex flex-wrap items-center gap-2"><h2 className="text-lg font-semibold">{p.title}</h2><Badge tone="primary">{p.listingType === 'AUCTION' ? 'Mezat' : formatTRY(p.price)}</Badge><Badge>{CONDITION_LABEL[p.condition]}</Badge></div>
                <p className="text-muted">{p.seller.storeName} · {p.category.name} · {formatDate(p.createdAt)}</p>
                <p className="whitespace-pre-line">{p.description}</p>
                {p.provenance && <p><b>Provenans:</b> {p.provenance}</p>}{p.authenticityNote && <p><b>Orijinallik notu:</b> {p.authenticityNote}</p>}{p.era && <p><b>Dönem:</b> {p.era} {p.originCountry && `· ${p.originCountry}`}</p>}
                <div className="flex flex-wrap items-end gap-3 border-t border-line pt-3">
                  <form action={approveProductAction}><input type="hidden" name="id" value={p.id} /><Button>Onayla</Button></form>
                  <form action={rejectProductAction} className="flex flex-1 items-end gap-2"><input type="hidden" name="id" value={p.id} /><Field label="Ret nedeni (satıcıya gösterilir)" className="flex-1"><Input name="reason" required /></Field><Button variant="danger">Reddet</Button></form>
                </div>
              </div>
            </div>
          </Card>
        ))}</div>
      )}
    </>
  );
}
