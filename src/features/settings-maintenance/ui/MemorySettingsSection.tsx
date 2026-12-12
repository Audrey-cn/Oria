import { FileText, Info, Sparkles } from 'lucide-react';

import { SettingsCard, SettingsField, SettingsRowStack, SettingsSection } from '../../../shared/ui';
import type { MaintenanceSettingsSectionProps } from './section-helpers';

export function MemorySettingsSection({ t }: MaintenanceSettingsSectionProps) {
  return (
    <div data-settings-view-registry="memory-context">
      <div className="flex flex-col gap-[var(--settings-section-gap)]">
        <SettingsSection title={t.memoryOverview ?? 'Memory & context'}>
          <SettingsCard>
            <SettingsRowStack>
              <SettingsField
                title={t.memoryOverview}
                description={t.memoryOverviewDesc}
                rowId="memory.overview"
                icon={<Sparkles className="icon-sm" aria-hidden="true" />}
              >
                {null}
              </SettingsField>
              <SettingsField
                title={t.memoryKeepsTitle}
                description={t.memoryKeepsDesc}
                rowId="memory.keeps"
                icon={<FileText className="icon-sm" aria-hidden="true" />}
              >
                {null}
              </SettingsField>
              <SettingsField
                title={t.memoryBoundariesTitle}
                description={t.memoryBoundariesDesc}
                rowId="memory.boundaries"
                icon={<Info className="icon-sm" aria-hidden="true" />}
              >
                {null}
              </SettingsField>
            </SettingsRowStack>
          </SettingsCard>
        </SettingsSection>
      </div>
    </div>
  );
}
