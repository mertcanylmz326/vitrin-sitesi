import { redirect } from 'next/navigation';
import { SiteFooter, SiteHeader } from '@/components/layout/site-header';
import { Badge, Card } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatDate } from '@/lib/format';
import { requireUser } from '@/lib/rbac';
import { DOC_LABEL, requiredDocs } from '@/server/sellers';
import { ApplyForm } from './apply-form';

export const metadata = { title: 'Satıcı başvurusu' };
export const dynamic = 'force-dynamic';

export default async function ApplyPage() {
  const user = await requireUser();
  const sp = await prisma.sellerProfile.findUnique({ where: { userId: user.id }, include: { documents: { orderBy: { uploadedAt: 'desc' } } } });
  if (sp?.status === 'APPROVED' && user.role === 'SELLER') redirect('/seller');
  const spec = (t: 'INDIVIDUAL' | 'CORPORATE') => requiredDocs(t).map((type) => ({ type, label: DOC_LABEL[type] }));
  const editable = !sp || ['DRAFT', 'NEEDS_REVISION', 'REJECTED'].includes(sp.status);

  return (
    <>
      <SiteHeader />
      <main className="mx-auto max-w-3xl space-y-6 px-4 py-8">
        <div><h1 className="text-2xl font-semibold">Satıcı başvurusu</h1><p className="mt-1 text-sm text-muted">Bilgileriniz ve belgeleriniz incelendikten sonra mağazanız açılır. Genellikle 1-2 iş günü sürer.</p></div>
        {sp && (
          <Card className="space-y-2 p-4 text-sm">
            <div className="flex items-center gap-2"><span className="font-medium">Başvuru durumu:</span>
              <Badge tone={sp.status === 'PENDING_REVIEW' ? 'warn' : sp.status === 'NEEDS_REVISION' || sp.status === 'REJECTED' ? 'live' : 'primary'}>
                {{ DRAFT: 'Taslak', PENDING_REVIEW: 'İnceleniyor', NEEDS_REVISION: 'Düzeltme bekleniyor', APPROVED: 'Onaylandı', REJECTED: 'Reddedildi', SUSPENDED: 'Askıda' }[sp.status]}
              </Badge></div>
            {sp.revisionNote && <p className="rounded bg-warn/10 p-3">Yönetici notu: {sp.revisionNote}</p>}
            {sp.rejectionReason && <p className="rounded bg-live/10 p-3">Ret nedeni: {sp.rejectionReason}</p>}
            <ul className="mt-2 divide-y divide-line/60">{sp.documents.map((d) => <li key={d.id} className="flex items-center justify-between py-1.5"><span>{DOC_LABEL[d.type]} <span className="text-muted">· {formatDate(d.uploadedAt)}</span></span><span className="flex items-center gap-2">{d.reviewNote && <span className="text-xs text-live">{d.reviewNote}</span>}<Badge tone={d.status === 'APPROVED' ? 'ok' : d.status === 'REJECTED' ? 'live' : 'neutral'}>{{ PENDING: 'Bekliyor', APPROVED: 'Onaylı', REJECTED: 'Reddedildi', EXPIRED: 'Süresi doldu' }[d.status]}</Badge></span></li>)}</ul>
          </Card>
        )}
        {editable ? (
          <ApplyForm docsIndividual={spec('INDIVIDUAL')} docsCorporate={spec('CORPORATE')} defaults={sp ? { storeName: sp.storeName, legalName: sp.legalName, customerType: sp.customerType, taxNumber: sp.taxNumber, taxOffice: sp.taxOffice, mersisNo: sp.mersisNo ?? '', tradeRegistryNo: sp.tradeRegistryNo ?? '', kepAddress: sp.kepAddress ?? '', iban: sp.iban, ibanHolderName: sp.ibanHolderName, contactEmail: sp.contactEmail, contactPhone: sp.contactPhone, businessAddress: sp.businessAddress, returnAddress: sp.returnAddress, city: sp.city, district: sp.district, eInvoiceAlias: sp.eInvoiceAlias ?? '', isEInvoiceTaxpayer: String(sp.isEInvoiceTaxpayer) } : undefined} />
        ) : sp?.status === 'SUSPENDED' ? <p className="text-sm text-live">Mağazanız askıya alındı. Destek ile iletişime geçin.</p> : <p className="text-sm text-muted">Başvurunuz inceleniyor. Sonuç e-posta ile bildirilecek.</p>}
      </main>
      <SiteFooter />
    </>
  );
}
