import Link from 'next/link';
import { Badge, Empty, PageHeader, TableWrap, Td, Th } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatDate } from '@/lib/format';

export const dynamic = 'force-dynamic';
const LABEL: Record<string, string> = { DRAFT: 'Taslak', PENDING_REVIEW: 'İnceleme bekliyor', NEEDS_REVISION: 'Düzeltme', APPROVED: 'Onaylı', REJECTED: 'Reddedildi', SUSPENDED: 'Askıda' };

export default async function AdminSellers({ searchParams }: { searchParams: { s?: string } }) {
  const status = (searchParams.s ?? 'PENDING_REVIEW') as keyof typeof LABEL;
  const list = await prisma.sellerProfile.findMany({ where: status === 'ALL' ? {} : { status: status as never }, orderBy: { submittedAt: 'asc' }, take: 100, include: { user: { select: { email: true } }, documents: { select: { status: true } } } });
  return (
    <>
      <PageHeader title="Satıcı başvuruları" />
      <div className="mb-4 flex flex-wrap gap-1">{['PENDING_REVIEW', 'NEEDS_REVISION', 'APPROVED', 'REJECTED', 'SUSPENDED', 'ALL'].map((k) => <Link key={k} href={`?s=${k}`} className={`rounded px-3 py-1.5 text-sm ${status === k ? 'bg-primary text-primary-fg' : 'hover:bg-ink/5'}`}>{LABEL[k] ?? 'Tümü'}</Link>)}</div>
      {list.length === 0 ? <Empty title="Kayıt yok" /> : (
        <TableWrap><thead><tr><Th>Mağaza</Th><Th>Unvan</Th><Th>Tür</Th><Th>Belgeler</Th><Th>Başvuru</Th><Th>Durum</Th></tr></thead><tbody>
          {list.map((s) => <tr key={s.id}><Td><Link href={`/admin/sellers/${s.id}`} className="font-medium text-primary underline">{s.storeName}</Link><p className="text-xs text-muted">{s.user.email}</p></Td><Td>{s.legalName}</Td><Td>{s.customerType === 'CORPORATE' ? 'Şirket' : 'Şahıs'}</Td><Td>{s.documents.filter((d) => d.status === 'APPROVED').length}/{s.documents.length} onaylı</Td><Td>{formatDate(s.submittedAt)}</Td><Td><Badge tone={s.status === 'APPROVED' ? 'ok' : s.status === 'PENDING_REVIEW' ? 'warn' : 'neutral'}>{LABEL[s.status]}</Badge></Td></tr>)}
        </tbody></TableWrap>
      )}
    </>
  );
}
