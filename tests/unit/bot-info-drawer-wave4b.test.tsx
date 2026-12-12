import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BotCompanionStageProvider,
  useBotCompanionStage,
} from '../../src/modules/bot-shell/components/BotCompanionStageContext';
import { BotInfoDrawer } from '../../src/modules/bot-shell/components/BotInfoDrawer';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import type { BotInfoTab, BotLanguage } from '../../src/modules/bot-shell/model/types';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function controller(drawerTab: BotInfoTab | null): BotShellController {
  return {
    drawerTab,
    setDrawerTab: vi.fn(),
    selectedBot: {
      id: 'alpha',
      profile: 'alpha',
      displayName: 'Alpha',
      subtitle: 'Recent conversation snippet',
      updatedAt: null,
      running: false,
      linkedSessionCount: 0,
      linkedRoutineCount: 0,
      kind: 'direct' as const,
    },
    activeSessionId: 'current-session',
    thread: { messages: [] },
    info: {
      loading: false,
      memory: null,
      memories: null,
      routines: [{ id: 'daily', profile: 'alpha', name: 'Daily summary', enabled: true }],
      errors: {},
    },
    archives: [
      {
        sessionId: 'older-session',
        title: 'Older research',
        profile: 'alpha',
        archived: true,
        updatedAt: '2026-11-20T08:00:00.000Z',
      },
      {
        sessionId: 'untitled-session',
        title: '',
        profile: 'alpha',
        archived: true,
      },
    ],
    toggleRoutine: vi.fn().mockResolvedValue(true),
    modelState: {
      catalog: null,
      selection: null,
      loading: false,
      saving: false,
      error: null,
      feedback: null,
      confirmation: null,
    },
  } as unknown as BotShellController;
}

describe('Bot info drawer actions', () => {
  it('shows cached terminal settings immediately when returning to a Bot during revalidation', async () => {
    const never = new Promise<never>(() => {});
    const getTerminalBackends = vi.fn(async ({ profile }: { profile: string }) => ({
      active: profile === 'alpha' ? 'docker' : 'ssh',
      backends: [{ name: profile === 'alpha' ? 'docker' : 'ssh', status: 'ready' }],
    }));
    const getWorkspaceConfig = vi.fn(async ({ profile }: { profile: string }) => ({
      profile,
      values: { sshHost: `${profile}.example`, sshUser: 'builder', sshPort: 22 },
    }));
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: { getTerminalBackends, getWorkspaceConfig } });
    const alpha = controller('tasks');
    const beta = {
      ...alpha,
      selectedBot: { ...alpha.selectedBot!, id: 'beta', profile: 'beta', displayName: 'Beta' },
    };
    const onClose = vi.fn();
    const view = render(<BotInfoDrawer language="en" controller={alpha} onClose={onClose} />);
    expect(await screen.findByText('Current terminal backend · Docker')).toBeTruthy();
    view.rerender(
      <BotInfoDrawer language="en" controller={{ ...alpha, drawerTab: null }} onClose={onClose} />
    );
    view.rerender(<BotInfoDrawer language="en" controller={alpha} onClose={onClose} />);
    expect(screen.getByText('Current terminal backend · Docker')).toBeTruthy();
    expect(
      getWorkspaceConfig.mock.calls.filter(([input]) => input.profile === 'alpha')
    ).toHaveLength(1);

    view.rerender(<BotInfoDrawer language="en" controller={beta} onClose={onClose} />);
    expect(await screen.findByText('builder@beta.example:22')).toBeTruthy();

    getTerminalBackends.mockReturnValue(never);
    getWorkspaceConfig.mockReturnValue(never);
    view.rerender(<BotInfoDrawer language="en" controller={alpha} onClose={onClose} />);
    expect(screen.getByText('builder@alpha.example:22')).toBeTruthy();
    expect(screen.getByText('Current terminal backend · Docker')).toBeTruthy();
    expect(screen.queryByText('Reading terminal settings…')).toBeNull();
    const settings = screen.getByRole<HTMLButtonElement>('button', { name: 'Device settings' });
    expect(settings.disabled).toBe(false);
    fireEvent.click(settings);
    expect(screen.getByRole('dialog')).toBeTruthy();
    await waitFor(() =>
      expect(
        getWorkspaceConfig.mock.calls.filter(([input]) => input.profile === 'alpha')
      ).toHaveLength(2)
    );
  });

  it('keeps an unresolved Bot binding and activity out of empty-state controls on a cold switch', async () => {
    const pending = new Promise<never>(() => {});
    const getWorkspaceConfig = vi.fn(async ({ profile }: { profile: string | null }) =>
      profile === 'beta' ? pending : { profile, values: { sshHost: 'alpha.example' } }
    );
    vi.stubGlobal('electronAPI', {
      oriaCoreRuntime: {
        getWorkspaceConfig,
        getTerminalBackends: async () => ({ active: 'local', backends: [] }),
      },
    });
    const alpha = controller('tasks');
    const view = render(<BotInfoDrawer language="en" controller={alpha} onClose={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'alpha.example' })).toBeTruthy();
    const beta = {
      ...alpha,
      selectedBot: { ...alpha.selectedBot!, id: 'beta', profile: 'beta', displayName: 'Beta' },
      info: { ...alpha.info, loading: true, routines: null },
    };
    view.rerender(<BotInfoDrawer language="en" controller={beta} onClose={vi.fn()} />);
    expect(screen.queryByText('alpha.example')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'No device' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add device' })).toBeNull();
    expect(screen.queryByText('Reading terminal settings…')).toBeNull();
    expect(screen.queryByText('Daily summary')).toBeNull();
    expect(screen.queryByText('No recent activity')).toBeNull();
    expect(screen.getByRole('region', { name: 'Recent activity' }).getAttribute('aria-busy')).toBe(
      'true'
    );
    view.rerender(
      <BotInfoDrawer
        language="en"
        controller={{ ...beta, info: { ...beta.info, loading: false, routines: [] } }}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByText('No recent activity')).toBeTruthy();
  });

  it('shows the Chief’s paper boat immediately on Settings without opening Appearance', () => {
    const c = controller('tasks');
    const selectedBot = { ...c.selectedBot!, profile: null, displayName: 'Oria' };
    const { container, rerender } = render(
      <BotInfoDrawer language="en" controller={{ ...c, selectedBot }} onClose={vi.fn()} />
    );
    expect(container.querySelector('.bot-drawer-hero')).toBeNull();
    rerender(
      <BotInfoDrawer
        language="en"
        controller={{ ...controller('settings'), selectedBot }}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: 'Appearance' }).getAttribute('aria-expanded')).toBe(
      'false'
    );
    const hero = container.querySelector('.bot-drawer-hero')!;
    expect(hero.querySelector('[data-object-companion="paper-boat"] svg')).not.toBeNull();
  });

  it('starts and switches the preview in Settings, retains it on collapse, and stops on exit', () => {
    function Observer() {
      const { previewingBotId } = useBotCompanionStage();
      return <output data-testid="preview-owner">{previewingBotId ?? 'none'}</output>;
    }
    const alpha = controller('tasks');
    const beta = {
      ...alpha,
      drawerTab: 'settings' as const,
      selectedBot: { ...alpha.selectedBot!, id: 'beta', profile: 'beta' },
    };
    const view = render(
      <BotCompanionStageProvider>
        <Observer />
        <BotInfoDrawer language="en" controller={alpha} onClose={vi.fn()} />
      </BotCompanionStageProvider>
    );
    expect(screen.getByTestId('preview-owner').textContent).toBe('none');
    view.rerender(
      <BotCompanionStageProvider>
        <Observer />
        <BotInfoDrawer
          language="en"
          controller={{ ...alpha, drawerTab: 'settings' }}
          onClose={vi.fn()}
        />
      </BotCompanionStageProvider>
    );
    expect(screen.getByTestId('preview-owner').textContent).toBe('alpha');
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Appearance' }), { key: 'Escape' });
    expect(screen.getByTestId('preview-owner').textContent).toBe('alpha');
    view.rerender(
      <BotCompanionStageProvider>
        <Observer />
        <BotInfoDrawer language="en" controller={beta} onClose={vi.fn()} />
      </BotCompanionStageProvider>
    );
    expect(screen.getByTestId('preview-owner').textContent).toBe('beta');
    view.rerender(
      <BotCompanionStageProvider>
        <Observer />
        <BotInfoDrawer
          language="en"
          controller={{ ...beta, drawerTab: 'tasks' }}
          onClose={vi.fn()}
        />
      </BotCompanionStageProvider>
    );
    expect(screen.getByTestId('preview-owner').textContent).toBe('none');
  });

  it('offers clear context only in Settings and respects the conversation guard', () => {
    const clearContext = vi.fn(async () => true);
    const c = { ...controller('tasks'), clearContext };
    const props = { language: 'en' as const, onClose: vi.fn() };
    const view = render(<BotInfoDrawer {...props} controller={c} />);
    const name = 'Clear active context';
    expect(screen.queryByRole('button', { name })).toBeNull();
    const settings = { ...c, drawerTab: 'settings' as const };
    view.rerender(<BotInfoDrawer {...props} controller={settings} clearContextDisabled />);
    const clear = screen.getByRole<HTMLButtonElement>('button', { name });
    expect(clear.disabled).toBe(true);
    fireEvent.click(clear);
    expect(clearContext).not.toHaveBeenCalled();
    view.rerender(<BotInfoDrawer {...props} controller={settings} />);
    fireEvent.click(clear);
    const dialog = screen.getByRole('alertdialog', { name: 'Clear current conversation context?' });
    expect(
      within(dialog).getByText(
        "This starts a fresh context window without deleting this Bot's long-term memory (MEMORY.md) or your personal preferences (USER.md)."
      )
    ).toBeTruthy();
    expect(clearContext).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(clearContext).not.toHaveBeenCalled();
    fireEvent.click(clear);
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirm clear' })
    );
    expect(clearContext).toHaveBeenCalledOnce();
  });

  it('confirms context clearing with the Chinese memory reassurance', () => {
    const clearContext = vi.fn(async () => true);
    render(
      <BotInfoDrawer
        language="zh"
        controller={{ ...controller('settings'), clearContext }}
        onClose={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '清空上下文' }));
    const dialog = screen.getByRole('alertdialog', { name: '清空当前对话上下文？' });
    expect(
      within(dialog).getByText(
        '清空后将开启一段干净的新上下文窗口，不会删除该伙伴的长期记忆（MEMORY.md）与你的个人偏好（USER.md）。'
      )
    ).toBeTruthy();
    expect(clearContext).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '确认清空' }));
    expect(clearContext).toHaveBeenCalledOnce();
  });

  it('retries, inspects and pauses a failed routine directly from activity', async () => {
    const c = controller('tasks');
    c.info.routines = [
      {
        id: 'daily',
        profile: 'alpha',
        name: '日报',
        lastError: 'Gateway timed out',
        enabled: true,
      },
    ];
    const triggerHubCronJob = vi.fn(async () => ({}));
    const refreshInfo = vi.fn();
    const sendPrompt = vi.fn(async () => true);
    const toggleRoutine = vi.fn(async () => true);
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: { triggerHubCronJob } });
    render(
      <BotInfoDrawer
        language="zh"
        controller={{ ...c, refreshInfo, sendPrompt, toggleRoutine }}
        onClose={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '日报' }));
    const row = screen.getByText(/请求超时.*重试/).closest('[data-routine-lifecycle-row]')!;
    const retry = within(row as HTMLElement).getByRole<HTMLButtonElement>('button', {
      name: '立即重试',
    });
    const inspect = within(row as HTMLElement).getByRole<HTMLButtonElement>('button', {
      name: '让 Bot 排查',
    });
    const pause = within(row as HTMLElement).getByRole<HTMLButtonElement>('button', {
      name: '暂停',
    });
    fireEvent.click(retry);
    await waitFor(() => expect(pause.disabled).toBe(false));
    expect(triggerHubCronJob).toHaveBeenCalledExactlyOnceWith({ id: 'daily', profile: 'alpha' });
    expect(refreshInfo).toHaveBeenCalledOnce();
    fireEvent.click(inspect);
    await waitFor(() => expect(pause.disabled).toBe(false));
    expect(sendPrompt).toHaveBeenCalledExactlyOnceWith(
      '请排查定时任务「日报」最近一次执行报错：请求超时，请稍后重试。如果问题持续，请运行诊断。'
    );
    fireEvent.click(pause);
    await waitFor(() => expect(toggleRoutine).toHaveBeenCalledExactlyOnceWith('daily', false));
  });

  it('includes status-only errors and names the legacy resume-only action explicitly', async () => {
    const c = controller('tasks');
    c.info.routines = [
      { id: 'daily', profile: 'alpha', name: 'Daily summary', lastStatus: 'error', enabled: false },
    ];
    const toggleRoutine = vi.fn(async () => true);
    vi.stubGlobal('electronAPI', {});
    render(<BotInfoDrawer language="en" controller={{ ...c, toggleRoutine }} onClose={vi.fn()} />);
    expect(
      screen
        .getByText('Daily summary')
        .closest('[data-activity-status]')
        ?.getAttribute('data-activity-status')
    ).toBe('failed');
    fireEvent.click(screen.getByRole('button', { name: 'Daily summary' }));
    expect(screen.queryByRole('button', { name: 'Retry now' })).toBeNull();
    expect(toggleRoutine).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Resume schedule' }));
    await waitFor(() => expect(toggleRoutine).toHaveBeenCalledExactlyOnceWith('daily', true));
  });

  it('binds the Activity environment card to the selected Bot', async () => {
    const getTerminalBackends = vi.fn(async () => ({
      active: 'ssh',
      backends: [
        {
          name: 'ssh',
          label: 'SSH',
          active: true,
          status: 'ready',
          description: 'Remote shell',
          detail: 'builder@work',
        },
      ],
    }));
    const getWorkspaceConfig = vi.fn(async () => ({
      profile: 'alpha',
      values: { sshHost: 'work', sshUser: 'builder', sshPort: 22 },
    }));
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: { getTerminalBackends, getWorkspaceConfig } });
    try {
      const { container } = render(
        <BotInfoDrawer language="en" controller={controller('tasks')} onClose={vi.fn()} />
      );
      const section = container.querySelector<HTMLElement>('[data-bot-environment-section]')!;
      expect(await within(section).findByRole('heading', { name: 'work' })).toBeTruthy();
      expect(within(section).queryByText('Local Ready')).toBeNull();
      expect(await within(section).findByText('builder@work:22')).toBeTruthy();
      expect(within(section).getByRole('button', { name: 'Device settings' })).toBeTruthy();
      expect(getWorkspaceConfig).toHaveBeenCalledWith({ profile: 'alpha' });
      expect(getTerminalBackends).toHaveBeenCalledWith({ profile: 'alpha' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(['en', 'zh'] as const)(
    'keeps the %s settings header quiet and the panel accessible',
    (language) => {
      const label = language === 'zh' ? '智能体设置' : 'Bot settings';
      const onClose = vi.fn();
      render(
        <BotInfoDrawer language={language} controller={controller('settings')} onClose={onClose} />
      );
      const drawer = screen.getByRole('complementary', { name: label });
      expect(within(drawer).queryByText(label)).toBeNull();
      expect(
        screen.getByRole('region', { name: label }).classList.contains('bot-drawer-scroll')
      ).toBe(true);
      // The global PanelRight toggle owns closing; no duplicate inner close button.
      expect(
        within(drawer).queryByRole('button', {
          name: language === 'zh' ? '关闭面板' : 'Close panel',
        })
      ).toBeNull();
      expect(drawer.querySelector('.bot-drawer-close')).toBeNull();
      fireEvent.keyDown(drawer, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledOnce();
    }
  );

  it.each([['en'], ['zh']] as const)(
    'keeps archived conversations out of Bot info in %s',
    (language) => {
      render(
        <BotInfoDrawer language={language} controller={controller('memory')} onClose={vi.fn()} />
      );

      // Only the unified 设置/任务 segments exist; legacy tabs render no extra tab strip.
      expect(screen.getAllByRole('tab')).toHaveLength(2);
      const drawer = screen.getByRole('complementary');

      expect(within(drawer).queryByText(language === 'zh' ? '历史归档' : 'Archives')).toBeNull();
      expect(within(drawer).queryByText('Older research')).toBeNull();

      expect(within(drawer).queryByText('Recent conversation snippet')).toBeNull();
      expect(drawer.querySelector('[data-bot-inspect-workbench]')).toBeNull();
      expect(
        within(drawer).getByText(
          language === 'zh'
            ? '相关记忆 · 统一归档于记忆星图'
            : 'Memories · Managed in Memory Starmap'
        )
      ).toBeTruthy();
    }
  );

  it.each(['en', 'zh'] as const)(
    'keeps routine switches interactive in %s recent activity',
    (language) => {
      render(
        <BotInfoDrawer language={language} controller={controller('routines')} onClose={vi.fn()} />
      );
      const activity = screen.getByRole('region', {
        name: language === 'zh' ? '近期活动' : 'Recent activity',
      });
      expect(within(activity).queryByRole('button', { name: /Manage|管理/ })).toBeNull();
      fireEvent.click(within(activity).getByRole('button', { name: 'Daily summary' }));
      const routineSwitch = within(activity).getByRole('switch', { name: 'Daily summary' });
      expect(routineSwitch.hasAttribute('disabled')).toBe(false);
      expect(routineSwitch.getAttribute('aria-checked')).toBe('true');
    }
  );

  it.each(['en', 'zh'] as BotLanguage[])(
    'hides the %s management action when settings navigation is unavailable',
    (language) => {
      render(
        <BotInfoDrawer language={language} controller={controller('routines')} onClose={vi.fn()} />
      );

      // 'routines' tab maps to 'tasks' tab
      const activityLabel = language === 'zh' ? '动态' : 'Activity';
      const drawer = screen.getByRole('complementary', { name: activityLabel });

      expect(within(drawer).queryByRole('button', { name: /Manage|管理/ })).toBeNull();
      fireEvent.click(within(drawer).getByRole('button', { name: 'Daily summary' }));
      expect(within(drawer).getByRole('switch', { name: 'Daily summary' })).toBeTruthy();
    }
  );
});
