import { notFound } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/misc';
import { env } from '@/lib/env';
import { completeMockPaymentAction } from '../../checkout/actions';

/** GELİŞTİRME: Sahte ödeme sayfası. Production'da 404. */
export default function MockPay({ searchParams }: { searchParams: { token?: string } }) {
  if (env().NODE_ENV === 'production' || !searchParams.token) notFound();
  const p = JSON.parse(Buffer.from(searchParams.token, 'base64url').toString()) as { c: string; t: string };
  return (
    <div className="mx-auto max-w-md">
      <Card className="space-y-4 p-6">
        <h1 className="text-xl font-semibold">Test ödeme sayfası</h1>
        <p className="text-sm text-muted">Gerçek bir ödeme değildir. Sağlayıcı olarak "mock" seçili.</p>
        <p className="tnum text-3xl font-bold">{p.t} TL</p>
        <form action={completeMockPaymentAction}><input type="hidden" name="token" value={searchParams.token} /><Button size="lg" className="w-full">Ödemeyi başarıyla tamamla</Button></form>
      </Card>
    </div>
  );
}
