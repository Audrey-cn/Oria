import type { AppSettings } from '../../../types';
import { UsageHeatmapDashboard } from '../../../features/usage-tracking';

export function UsageSettingsSection({
  settings,
}: {
  settings: AppSettings;
  t: Record<string, string>;
}) {
  return (
    <div data-settings-view="usage">
      <UsageHeatmapDashboard language={settings.language === 'zh' ? 'zh' : 'en'} />
    </div>
  );
}
