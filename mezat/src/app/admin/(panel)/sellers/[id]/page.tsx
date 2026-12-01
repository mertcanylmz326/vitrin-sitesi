import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/inputs';
import { Badge, Card, KV, PageHeader } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatDate } from '@/lib/format';
import { DOC_LABEL, requiredDocs } from '@/server/sellers';
import { reviewDocumentAction } from '../../actions';
import { ApproveSellerForm, DecisionForm, SellerCommissionForm } from '../../forms';

export const dynamic = 'force-dynamic';

export default async function AdminSellerPage({ params }: { params: { id: string } }) {
  const s = await prisma.sellerProfile.findUnique({ where: { id: params.id }, include: { user: { select: { email: true, phone: true } }, documents: { orderBy: { uploadedAt: 'desc' } } } });
  if (!s) notFound();
  const missing = requiredDocs(s.customerType).filter((t) => !s.documents.some((d) => d.type === t && d.status === 'APPROVED'));
  const reviewable = ['PENDING_REVIEW', 'NEEDS_REVISION'].includes(s.status);
  return (
    <>
      <PageHeader title={s.storeName} description={s.legalName} actions={<Badge tone={s.status === 'APPROVED' ? 'ok' : 'warn'}>{s.status}</Badge>} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-4"><h2 className="mb-2 font-medium">Firma bilgileri</h2><dl>
          <KV k="Tür">{s.customerType === 'CORPORATE' ? 'Şirket' : 'Şahıs'}</KV><KV k={s.customerType === 'CORPORATE' ? 'Vergi no' : 'T.C. Kimlik No'}><span className="font-mono">{s.taxNumber}</span></KV><KV k="Vergi dairesi">{s.taxOffice}</KV>
          {s.mersisNo && <KV k="Mersis"><span className="font-mono">{s.mersisNo}</span></KV>}{s.tradeRegistryNo && <KV k="Ticaret sicil">{s.tradeRegistryNo}</KV>}
          <KV k="IBAN"><span className="font-mono text-xs">{s.iban}</span></KV><KV k="Hesap sahibi">{s.ibanHolderName}</KV><KV k="e-Fatura">{s.isEInvoiceTaxpayer ? `Mükellef (${s.eInvoiceAlias ?? '-'})` : 'Değil (e-Arşiv)'}</KV>
          <KV k="İletişim">{s.contactEmail} · {s.contactPhone}</KV><KV k="Adres">{s.businessAddress}, {s.district}/{s.city}</KV><KV k="İade adresi">{s.returnAddress}</KV><KV k="Başvuru">{formatDate(s.submittedAt)}</KV>
        </dl><p className="mt-3 text-xs text-muted">IBAN hesap sahibi ile ticari unvanın uyumunu ve vergi levhasındaki bilgilerle eşleşmeyi kontrol edin.</p></Card>
        <Card className="p-4"><h2 className="mb-2 font-medium">Belgeler</h2>
          <ul className="divide-y divide-line/60 text-sm">{s.documents.map((d) => (
            <li key={d.id} className="space-y-2 py-3">
              <div className="flex items-center justify-between"><span>{DOC_LABEL[d.type]} <span className="text-xs text-muted">· {formatDate(d.uploadedAt)}</span></span><Badge tone={d.status === 'APPROVED' ? 'ok' : d.status === 'REJECTED' ? 'live' : 'warn'}>{d.status}</Badge></div>
              <Link href={`/api/files/${d.fileKey}`} target="_blank" className="text-primary underline">Belgeyi aç</Link>
              {d.reviewNote && <p className="text-xs text-live">{d.reviewNote}</p>}
              {d.status === 'PENDING' && (
                <form action={reviewDocumentAction} className="flex flex-wrap items-end gap-2"><input type="hidden" name="id" value={d.id} /><input type="hidden" name="sellerId" value={s.id} />
                  <Field label="Not (reddederken)" className="flex-1"><Input name="note" /></Field>
                  <Button name="status" value="APPROVED" size="sm">Onayla</Button><Button name="status" value="REJECTED" size="sm" variant="danger">Reddet</Button></form>
              )}
            </li>
          ))}</ul>
          {missing.length > 0 && <p className="mt-3 text-sm text-warn">Onaylanmamış zorunlu belge: {missing.map((m) => DOC_LABEL[m]).join(', ')}</p>}
        </Card>
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        {reviewable && <Card className="space-y-4 p-4"><h2 className="font-medium">Onay</h2><ApproveSellerForm id={s.id} /><p className="text-xs text-muted">Onayda ödeme sağlayıcıda alt üye işyeri açılır ve kullanıcı satıcı rolüne geçer.</p></Card>}
        {s.status !== 'REJECTED' && <Card className="p-4"><h2 className="mb-2 font-medium">Diğer karar</h2><DecisionForm id={s.id} /></Card>}
        {s.status === 'APPROVED' && <Card className="p-4"><SellerCommissionForm id={s.id} pct={s.commissionOverridePct?.toString() ?? ''} /></Card>}
      </div>
    </>
  );
}
