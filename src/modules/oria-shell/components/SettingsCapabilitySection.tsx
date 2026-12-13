import { useEffect, useState } from 'react';

import { SegmentedControl } from '../../../shared/ui';
import type { CapabilityCenterPage } from '../../../widgets/settings-shell';
import { i18n as settingsShellI18n } from '../../../widgets/settings-shell';
import { PluginManagementSection, usePluginManagement } from '../../../features/plugin-management';
import type {
  OriaCoreCapabilityHubKey,
  OriaCoreCapabilityHubsController,
} from '../hooks/useOriaCoreCapabilityHubs';
import { CronPanel } from './CronPanel';
import { McpPanel } from './McpPanel';
import { SkillsPanel } from './SkillsPanel';

const settingsHub: Record<CapabilityCenterPage, OriaCoreCapabilityHubKey> = {
  discover: 'skills',
  skills: 'skills',
  mcp: 'mcp',
  automations: 'cron',
};

// 单区域主题 Tab（NC 特有适配；Codex appsPage manage 模式同构）。
// 「技能/插件」文案 = Codex settings.section.skills-settings / plugins-settings（R1）；
type ExtensionTheme = 'skills' | 'plugins';

export function SettingsCapabilitySection({
  page,
  controller,
  language,
  initialTheme = 'skills',
  projects,
}: {
  page: CapabilityCenterPage;
  controller: OriaCoreCapabilityHubsController;
  language: 'zh' | 'en';
  initialTheme?: ExtensionTheme;
  projects: ReadonlyArray<{ name: string; rootPath: string }>;
}) {
  const hub = settingsHub[page];
  const [extensionView, setExtensionView] = useState<ExtensionTheme>(initialTheme);
  const activateHub = controller.activateHub;
  // Gap B mount (contract §4): the plugin-management production section reuses
  // the real plugins:* IPC state; labels come from the settings-shell i18n
  // dictionary (zero new keys). Called unconditionally (rules of hooks).
  const pluginManagement = usePluginManagement({
    enabled: true,
    labels: settingsShellI18n[language],
  });

  useEffect(() => {
    activateHub?.(hub);
  }, [activateHub, hub]);

  // 深链同步：openSettings('plugins') 等入口重开设置时把主题带到目标 Tab；
  // settingsSection 仅在入口调用时变化，页内手动切换不受影响。
  useEffect(() => {
    setExtensionView(initialTheme);
  }, [initialTheme]);

  if (hub === 'mcp') {
    return (
      <McpPanel
        key={controller.mcpProfile ?? ''}
        mode="embedded"
        controller={controller}
        language={language}
        onClose={() => {}}
      />
    );
  }
  if (hub === 'cron') {
    return (
      <CronPanel
        projects={projects}
        mode="embedded"
        controller={controller}
        language={language}
        onClose={() => {}}
      />
    );
  }
  return (
    <div data-settings-extensions className="flex flex-col gap-[var(--settings-section-gap)]">
      <SegmentedControl
        size="sm"
        value={extensionView}
        options={[
          { value: 'skills', label: language === 'zh' ? '技能' : 'Skills' },
          { value: 'plugins', label: language === 'zh' ? '插件' : 'Plugins' },
        ]}
        onChange={(next) => setExtensionView(next as ExtensionTheme)}
        className="self-start"
      />
      {extensionView === 'skills' ? (
        <SkillsPanel
          mode="embedded"
          controller={controller}
          language={language}
          onClose={() => {}}
        />
      ) : (
        /* Gap B mount (契约 §4): 插件生产段 — 复用 PluginManagementSection，
            数据走真实 plugins:* IPC；labels 用 settings-shell i18n。 */
        <PluginManagementSection t={settingsShellI18n[language]} {...pluginManagement} />
      )}
    </div>
  );
}
