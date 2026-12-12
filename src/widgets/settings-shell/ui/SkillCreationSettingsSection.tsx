import { SettingsField, Toggle } from '../../../shared/ui';
import type { AppSettings } from '../../../types';

export function SkillCreationSettingsSection({
  settings,
  labels: t,
  onUpdate,
}: {
  settings: AppSettings;
  labels: Record<string, string>;
  onUpdate: (updates: Partial<AppSettings>) => void;
}) {
  return (
    <SettingsField
      title={t.skillCreationTitle}
      description={t.skillCreationDescription}
      rowId="capabilities.skill-creation"
    >
      <Toggle
        checked={settings.skillCreationMode === 'curated'}
        onChange={(checked) => onUpdate({ skillCreationMode: checked ? 'curated' : 'auto' })}
      />
    </SettingsField>
  );
}
