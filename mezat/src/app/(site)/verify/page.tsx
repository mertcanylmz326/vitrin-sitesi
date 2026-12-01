import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/rbac';
import { Badge } from '@/components/ui/misc';
import { OtpCard } from './otp-card';

export const metadata = { title: 'Hesap doğrulama' };

export default async function VerifyPage() {
  const user = await requireUser();
  if (user.emailVerified && user.phoneVerifiedAt) redirect('/');
  return (
    <div className="mx-auto max-w-md space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Hesabınızı doğrulayın</h1>
        <p className="mt-1 text-sm text-muted">Size gönderilen 6 haneli kodları girin. Kodlar 10 dakika geçerlidir.</p>
      </div>
      <OtpCard channel="EMAIL" label={`E-posta (${user.email})`} done={!!user.emailVerified} />
      <OtpCard channel="SMS" label={`Telefon (${user.phone ?? '-'})`} done={!!user.phoneVerifiedAt} />
      <p className="text-sm text-muted">E-posta doğrulaması hesabınızı etkinleştirir; telefon doğrulaması <Badge tone="primary">teklif vermek</Badge> için gereklidir.</p>
    </div>
  );
}
