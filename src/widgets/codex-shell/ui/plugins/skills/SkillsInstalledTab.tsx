import { Zap } from 'lucide-react';
import { findInstalledSkillRecord, type SkillEntry } from '../skill-page-utils';
import { EmptyPanel } from '../shared';
import { SkillCard } from '../SkillCard';
import type { InstalledSkillRecord, SkillsPageCopy } from '../skill-card-utils';

interface PluginSkillItem {
  id: string;
  pluginId: string;
  name: string;
  description: string;
  pluginName: string;
  pluginEnabled: boolean;
  pluginSource: string;
}

interface SkillsInstalledTabProps {
  copy: SkillsPageCopy;
  language: string;
  filteredSkills: SkillEntry[];
  filteredPluginSkills: PluginSkillItem[];
  installedRecords: InstalledSkillRecord[];
  hasQuery: boolean;
  updatingSlug?: string | null;
  onSetEnabled: (slug: string, enabled: boolean) => void;
  onUninstall: (slug: string) => void;
  onUpdate: (slug: string) => void;
}

export function SkillsInstalledTab({
  copy,
  language,
  filteredSkills,
  filteredPluginSkills,
  installedRecords,
  hasQuery,
  updatingSlug = null,
  onSetEnabled,
  onUninstall,
  onUpdate,
}: SkillsInstalledTabProps) {
  if (filteredSkills.length === 0 && filteredPluginSkills.length === 0) {
    return (
      <EmptyPanel
        icon={<Zap size={28} />}
        title={hasQuery ? copy.noSkillsMatch : copy.noSkillsFound}
        description={hasQuery ? copy.adjustSearchScope : copy.createOrAddSkill}
      />
    );
  }

  return (
    <div className="grid gap-3 md:grid-cols-2">
      {filteredPluginSkills.map((item) => {
        const pluginSkill: SkillEntry = {
          id: `${item.pluginId}:skill:${item.name}`,
          name: item.name,
          description: item.description,
          filePath: `via ${item.pluginName}`,
          enabled: item.pluginEnabled,
          tags: [],
        };
        return (
          <SkillCard
            key={item.id}
            skill={pluginSkill}
            parentPluginInfo={{ name: item.pluginName, enabled: item.pluginEnabled }}
            language={language}
          />
        );
      })}
      {filteredSkills.map((skill) => {
        const installedRecord = findInstalledSkillRecord(skill, installedRecords);
        return (
          <SkillCard
            key={skill.id}
            skill={skill}
            installedRecord={installedRecord}
            onToggleEnabled={
              installedRecord ? () => onSetEnabled(installedRecord.slug, !skill.enabled) : undefined
            }
            onUpdate={
              installedRecord &&
              (installedRecord.source === 'skillhub' || Boolean(installedRecord.sourcePath))
                ? () => onUpdate(installedRecord.slug)
                : undefined
            }
            updating={installedRecord?.slug === updatingSlug}
            onUninstall={installedRecord ? () => onUninstall(installedRecord.slug) : undefined}
            language={language}
          />
        );
      })}
    </div>
  );
}
