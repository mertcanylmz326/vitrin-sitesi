import { PageHeader } from '@/components/ui/misc';
import { getSettings, SETTING_DEFAULTS } from '@/server/settings';
import { SettingsForm } from '../forms';

export const metadata = { title: 'Platform ayarları' };
export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const values = await getSettings();
  return (
    <>
      <PageHeader title="Platform ayarları" description="Süreler, kargo ve hak ediş kuralları. Her değişiklik denetim kaydına yazılır." />
      <SettingsForm values={values as Record<string, number | boolean>} defaults={SETTING_DEFAULTS as unknown as Record<string, number | boolean>} />
    </>
  );
}
