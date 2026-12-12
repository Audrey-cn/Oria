import type { CommandItem } from '../../../shared/ui/CommandPalette';
import { i18n } from './i18n';
import { settingsSearchTerms } from './search-documents';
import type { SettingsView } from './types';

// Palette command IDs are public shortcuts to views, independent of sidebar grouping.
const commands = [
  ['appearance', 'appearance'],
  ['general', 'general'],
  ['models', 'models'],
  ['skills-plugins', 'capabilitiesTitle'],
  ['automations', 'automationTitle'],
  ['permissions', 'safetyPermissions'],
  ['memory-context', 'memoryData'],
  ['projects-workspaces', 'devEnvironment'],
  ['archived-chats', 'archivedThreadsTitle'],
] as const;

export function buildSettingsPaletteCommands(
  language: 'zh' | 'en',
  onOpen: (view: SettingsView) => void
): CommandItem[] {
  const t = i18n[language];
  return commands.map(([view, key]) => ({
    id: `settings:${view}`,
    label: `${t.settings} · ${t[key]}`,
    category: t.settings,
    keywords: [
      '设置',
      'settings',
      view,
      ...settingsSearchTerms(view),
      ...(view === 'projects-workspaces' ? ['terminal', 'git', 'env', 'ssh'] : []),
    ],
    handler: () => onOpen(view),
  }));
}
