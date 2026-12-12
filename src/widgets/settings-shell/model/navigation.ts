import type { SettingsSection, SettingsTarget, SettingsTopLevel } from './types';
import { resolveSettingsDestination } from './catalog';
import { settingsPageFor } from './settings-pages';

export const PRIMARY_SETTINGS_SECTIONS: readonly SettingsTopLevel[] = [
  'general',
  'archived-chats',
  'models',
  'agent-channels',
  'skills-plugins',
  'permissions',
  'memory-context',
  'projects-workspaces',
  'voice',
];

export function resolveSettingsTarget(section: SettingsSection | undefined): SettingsTarget {
  const destination = resolveSettingsDestination(section);
  const view = destination.view;
  const legacyViews: Partial<Record<typeof view, SettingsSection>> = {
    'memory-context': 'memory',
    diagnostics: 'self-check',
  };
  const anchor =
    section === 'account'
      ? 'account'
      : section === 'appearance' || section === 'interface'
        ? 'appearance'
        : section === 'notifications'
          ? 'notifications'
          : section === 'app-data'
            ? 'app-data'
            : undefined;
  return {
    topLevel: settingsPageFor(view),
    view: legacyViews[view] ?? (view as SettingsSection),
    ...(anchor ? { anchor } : {}),
  };
}
