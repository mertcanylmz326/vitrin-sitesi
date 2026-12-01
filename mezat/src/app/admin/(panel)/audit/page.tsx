import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/inputs';
import { PageHeader, TableWrap, Td, Th } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatDate } from '@/lib/format';

export const metadata = { title: 'Denetim kaydı' };
export const dynamic = 'force-dynamic';

export default async function AuditPage({ searchParams }: { searchParams: { action?: string } }) {
  const action = searchParams.action?.trim().toUpperCase();
  const logs = await prisma.auditLog.findMany({ where: action ? { action: { contains: action } } : {}, orderBy: { createdAt: 'desc' }, take: 200, include: { actor: { select: { email: true } } } });
  return (
    <>
      <PageHeader title="Denetim kaydı" description="Yönetici ve sistem işlemlerinin değiştirilemez izi (son 200)." />
      <form className="mb-4 flex gap-2"><Input name="action" defaultValue={action} placeholder="İşlem filtresi, örn. ESCROW" className="w-72" /><Button variant="outline">Filtrele</Button>{action && <Link href="?" className="self-center text-sm underline">Temizle</Link>}</form>
      <TableWrap><thead><tr><Th>Zaman</Th><Th>İşlem</Th><Th>Kullanıcı</Th><Th>Kayıt</Th><Th>Ayrıntı</Th></tr></thead><tbody>
        {logs.map((l) => <tr key={l.id}><Td className="whitespace-nowrap">{formatDate(l.createdAt)}</Td><Td className="font-mono text-xs">{l.action}</Td><Td className="text-xs">{l.actor?.email ?? 'sistem'}</Td><Td className="text-xs">{l.entityType} {l.entityId.slice(0, 12)}</Td><Td className="max-w-xs truncate font-mono text-xs text-muted">{l.after ? JSON.stringify(l.after) : ''}</Td></tr>)}
      </tbody></TableWrap>
    </>
  );
}
