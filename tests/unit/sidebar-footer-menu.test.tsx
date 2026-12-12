import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getSidebarFooterMenuLabels,
  SidebarFooter,
} from '../../src/widgets/codex-shell/ui/SidebarFooter';
import { CodexSidebar } from '../../src/widgets/codex-shell/ui/CodexSidebar';
import type { AppSettings } from '../../src/types';
import type { ChatSession } from '../../src/entities/session';
import { projectOriaCoreWorkbenchSessions } from '../../src/modules/oria-shell/components/OriaCoreChatShell';
import { ShellModeTabs } from '../../src/modules/bot-shell';

const dockStyles = readFileSync('src/modules/bot-shell/components/bot-shell.css', 'utf8');

const settings: AppSettings = {
  theme: 'auto',
  language: 'zh',
  modelProvider: 'anthropic',
  modelName: 'claude-sonnet-4-20250514',
  temperature: 0.7,
  maxTokens: 4096,
  modelIntelligence: 'standard',
  modelSpeed: 'standard',
  modelThinkingMode: 'auto',
  userName: 'User',
  userAvatar: 'default',
  reduceMotion: false,
  showProjectsInSidebar: true,
  showChatGroupTitleInSidebar: true,
  inAppNotifications: true,
  systemNotifications: true,
  permissionMode: 'cautious',
  guardianMode: 'standard',
  urlApprovalMode: 'ask-for-new',
  allowedOrigins: [],
  downloadApprovalMode: 'ask-for-new-host',
  shellConfirmation: true,
  fileWriteConfirmation: true,
  telemetryEnabled: false,
  memoryEnabled: true,
  contextSyncEnabled: true,
  autoApproveReadOnly: true,
  worktreeIsolation: false,
  showLineNumbers: true,
  threadDetailLevel: 'normal',
  projectInstructions: '',
  commandExecutorConfig: { maxConcurrent: 3, defaultTimeout: 300000, sandboxMode: true },
  appServerEnabled: false,
  appServerPort: 4193,
  wslPathAutoConvert: false,
};

afterEach(cleanup);

describe('Workbench sidebar Bot-session isolation', () => {
  const sessions: ChatSession[] = [
    { id: 'legacy' },
    { id: 'launch', oriaCoreProfile: null },
    { id: 'empty', oriaCoreProfile: '' },
    { id: 'default-project', oriaCoreProfile: 'default', projectId: 'project' },
    { id: 'bot-alpha', oriaCoreProfile: 'alpha' },
    { id: 'bot-beta', oriaCoreProfile: 'beta', projectId: 'project' },
  ].map((session) => ({
    title: session.id,
    description: '',
    updatedAt: new Date(0),
    messages: [],
    mode: 'auto',
    ...session,
  }));

  it('keeps default and unprofiled sessions, including project conversations', () => {
    expect(projectOriaCoreWorkbenchSessions(sessions, null).map((session) => session.id)).toEqual([
      'legacy',
      'launch',
      'empty',
      'default-project',
    ]);
    expect(sessions).toHaveLength(6);
  });

  it('includes only the explicitly inspected Bot and hides it again when inspection clears', () => {
    expect(
      projectOriaCoreWorkbenchSessions(sessions, 'bot-beta').map((session) => session.id)
    ).toEqual(['legacy', 'launch', 'empty', 'default-project', 'bot-beta']);
    expect(projectOriaCoreWorkbenchSessions(sessions, null)).not.toContain(sessions[5]);
    expect(projectOriaCoreWorkbenchSessions(sessions, 'missing-bot')).toHaveLength(4);
  });
});

describe('SidebarFooter dock', () => {
  it('preserves the exported legacy menu labels', () => {
    expect(getSidebarFooterMenuLabels('zh', { help: false })).toEqual(['外观和语言', '设置']);
    expect(getSidebarFooterMenuLabels('zh', { help: true, archived: true })).toEqual([
      '外观和语言',
      '已归档对话',
      '帮助与关于',
      '设置',
    ]);
    expect(getSidebarFooterMenuLabels('en', { help: true })).toEqual([
      'Appearance & language',
      'Help & About',
      'Settings',
    ]);
  });

  it.each([
    { language: 'zh' as const, label: '设置 · ⌘,' },
    { language: 'en' as const, label: 'Settings · ⌘,' },
  ])('opens Settings directly from the $language avatar', ({ language, label }) => {
    const onOpenSettings = vi.fn();
    const onOpenAppearanceSettings = vi.fn();
    const onOpenArchivedSessions = vi.fn();
    const onOpenHelp = vi.fn();
    render(
      <SidebarFooter
        settings={{ ...settings, language }}
        onOpenSettings={onOpenSettings}
        onOpenAppearanceSettings={onOpenAppearanceSettings}
        onOpenArchivedSessions={onOpenArchivedSessions}
        onOpenHelp={onOpenHelp}
      />
    );

    const avatar = screen.getByRole('button', { name: `User · ${label}` });
    expect(screen.queryByRole('button', { name: label, exact: true })).toBeNull();
    expect(screen.queryByRole('button', { name: /Hermes/ })).toBeNull();
    expect(avatar.parentElement?.classList.contains('shell-dock-user-row')).toBe(true);
    expect(avatar.title).toBe(label);
    fireEvent.click(avatar);

    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect(onOpenAppearanceSettings).not.toHaveBeenCalled();
    expect(onOpenArchivedSessions).not.toHaveBeenCalled();
    expect(onOpenHelp).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(avatar.hasAttribute('aria-haspopup')).toBe(false);
    expect(screen.getByText('User')).toBeTruthy();
    expect(screen.queryByText(/本地项目|Local project|Local workspace/)).toBeNull();
  });

  it('keeps a single identity row and updates the visible identity', () => {
    const { rerender } = render(<SidebarFooter settings={settings} onOpenSettings={vi.fn()} />);
    const avatar = screen.getByRole('button', { name: 'User · 设置 · ⌘,' });
    expect(screen.queryByRole('group')).toBeNull();
    expect(avatar.closest('.shell-bottom-dock')?.querySelectorAll('button')).toHaveLength(1);
    const originalAvatar = screen.getByRole('img', { name: 'User' }).getAttribute('src');

    rerender(
      <SidebarFooter
        settings={{
          ...settings,
          userName: 'Avery',
          userAvatar: JSON.stringify({ source: 'system', systemId: 'obsidian-prism' }),
        }}
        onOpenSettings={vi.fn()}
      />
    );
    expect(screen.getByRole('img', { name: 'Avery' }).getAttribute('src')).not.toBe(originalAvatar);
    expect(screen.getByText('Avery')).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('keeps the accessible identity without repeating its name in a tooltip and falls back to User', () => {
    const userName = 'Avery with a very long display name';
    const view = render(
      <SidebarFooter settings={{ ...settings, userName }} onOpenSettings={vi.fn()} />
    );
    const name = screen.getByText(userName);
    expect(name.classList.contains('shell-dock-user-name')).toBe(true);
    expect(name.hasAttribute('title')).toBe(false);
    expect(screen.getByRole('button', { name: `${userName} · 设置 · ⌘,` }).title).toBe('设置 · ⌘,');
    view.rerender(
      <SidebarFooter settings={{ ...settings, userName: '  ' }} onOpenSettings={vi.fn()} />
    );
    expect(screen.getByText('User')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'User' })).toBeTruthy();
    expect(screen.getByText('User').closest('[title="User"]')).toBeNull();
  });

  it('keeps the long account name accessible without widening the Workbench mode dock', () => {
    const userName = 'Avery with a very long display name';
    render(
      <>
        <style>{dockStyles}</style>
        <SidebarFooter
          settings={{ ...settings, userName, language: 'en' }}
          onOpenSettings={vi.fn()}
        />
      </>
    );
    const user = screen.getByRole('button', { name: `${userName} · Settings · ⌘,` });
    const dock = user.closest('.shell-bottom-dock')!;
    const name = screen.getByText(userName);
    expect(screen.queryByRole('group')).toBeNull();
    expect(dock.querySelector('.shell-dock-mode-tray')).toBeNull();
    expect(dock.querySelectorAll('button')).toHaveLength(1);
    expect(getComputedStyle(dock).borderTopWidth).toBe('0px');
    expect(getComputedStyle(dock).boxShadow).toBe('none');
    expect(getComputedStyle(user).width).toBe('44px');
    expect(getComputedStyle(user).height).toBe('44px');
    expect(getComputedStyle(user.parentElement!).minWidth).toBe('0px');
    expect(getComputedStyle(name).display).toBe('none');
    expect(user.getAttribute('title')).toBe('Settings · ⌘,');
    expect(getComputedStyle(screen.getByRole('img', { name: userName })).width).toBe('30px');
    expect(screen.queryByRole('button', { name: 'Settings · ⌘,', exact: true })).toBeNull();
  });

  it.each([true, false])(
    'puts the mode pill beside the avatar and keeps collapse in the topbar with floating header = %s',
    (floatingWindowHeader) => {
      const { container } = render(
        <CodexSidebar
          sessions={[]}
          projects={[]}
          currentSessionId=""
          settings={settings}
          floatingWindowHeader={floatingWindowHeader}
          onSelect={vi.fn()}
          onNew={vi.fn()}
          onOpenSettings={vi.fn()}
          onCreateProject={vi.fn()}
          onSelectProject={vi.fn()}
          onToggleSidebar={vi.fn()}
          onOpenArchivedSessions={vi.fn()}
          modeToggle={<ShellModeTabs mode="workbench" language="zh" onSelect={vi.fn()} />}
        />
      );
      const topbar = container.querySelector('[data-shell-sidebar-topbar]')!;
      const search = topbar.querySelector('[data-sidebar-search-trigger]');
      const collapse = topbar.querySelector('[data-shell-toggle-sidebar]');
      const modes = container.querySelector('.shell-dock-user-row [role="group"]');
      expect(topbar.firstElementChild).toBe(search);
      expect(topbar.lastElementChild).toBe(collapse);
      expect(topbar.childElementCount).toBe(2);
      expect(modes?.getAttribute('aria-label')).toBe('界面模式');
      expect(container.querySelector('.shell-bottom-dock [role="group"]')).toBe(modes);
      expect(container.querySelector('[data-gateway-status-trigger]')).toBeNull();
      expect(topbar.querySelector('[data-sidebar-archived-shortcut]')).toBeNull();
    }
  );
});
