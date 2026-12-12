import type { ReactNode } from 'react';
import { shellCopy } from './shell.utils';
import { LocalAvatar, SidebarDock } from '../../../shared/ui';
import type { AppSettings } from '../../../types';

interface SidebarFooterProps {
  settings: AppSettings;
  modeToggle?: ReactNode;
  onOpenSettings: () => void;
  onOpenAppearanceSettings?: () => void;
  onOpenHelp?: () => void;
  onOpenShortcuts?: () => void;
  onOpenArchivedSessions?: () => void;
}

export function getSidebarFooterMenuLabels(
  language: AppSettings['language'],
  { help, archived = false }: { help: boolean; archived?: boolean }
) {
  const t = shellCopy[language === 'zh' ? 'zh' : 'en'];
  return [
    t.appearanceLanguage,
    ...(archived ? [t.archivedChats] : []),
    ...(help ? [t.helpAbout] : []),
    t.settings,
  ];
}

export function SidebarFooter({ settings, modeToggle, onOpenSettings }: SidebarFooterProps) {
  const settingsLabel = settings.language === 'zh' ? '设置 · ⌘,' : 'Settings · ⌘,';
  const userName = settings.userName?.trim() || 'User';

  return (
    <SidebarDock>
      <div className="shell-dock-user-row">
        <button
          type="button"
          title={settingsLabel}
          aria-label={`${userName} · ${settingsLabel}`}
          onClick={onOpenSettings}
          className="shell-dock-user-button no-drag"
        >
          <LocalAvatar
            value={settings.userAvatar}
            displayName={userName}
            alt={userName}
            className="shell-avatar-image"
          />
          <span data-sensitive className="shell-dock-user-name">
            {userName}
          </span>
        </button>
        {modeToggle}
      </div>
    </SidebarDock>
  );
}
