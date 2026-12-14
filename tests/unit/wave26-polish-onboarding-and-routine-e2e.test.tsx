import fs from 'node:fs';
import path from 'node:path';
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OnboardingWizard } from '../../src/Onboarding';
import { useAppStore } from '../../src/stores/useAppStore';
import { useBotDesktopNotifications } from '../../src/modules/bot-shell/hooks/useBotDesktopNotifications';
import { getBotAppearance } from '../../src/modules/bot-shell/model/botAppearance';
import { projectBotCards } from '../../src/modules/bot-shell/model/botProjection';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

describe('Wave 26: Chief Oria Name, Light/Dark Tokens & Group Scheme 1 Timestamps', () => {
  it('renders Chief Bot as Oria in BotListSidebar while preserving Default accessibility compatibility', () => {
    const sidebarSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/modules/bot-shell/components/BotListSidebar.tsx'),
      'utf8'
    );
    expect(sidebarSrc).toContain(
      "card.profile === null && card.displayName === 'Default' ? 'Oria' : card.displayName"
    );
    const cards = projectBotCards({
      profiles: [
        { profile: null, name: 'Default' },
        { profile: 'daily-brief', name: 'daily-brief' },
      ],
      sessions: [],
    });
    expect(cards.find((c) => c.profile === null)?.displayName).toBe('Oria');
  });

  it('defines Light and Dark semantic tokens for Character Studio and Group Scheme 1 timestamps', () => {
    const shellCss = fs.readFileSync(
      path.resolve(process.cwd(), 'src/modules/bot-shell/components/bot-shell.css'),
      'utf8'
    );
    expect(shellCss).toContain('--oria-stage-bg: #14161a;');
    expect(shellCss).toContain('--oria-stage-bg: var(--oria-surface-card);');
    expect(shellCss).toContain('--oria-chip-text: #0f172a;');
    expect(shellCss).toContain('mask-image: linear-gradient(');

    const groupCss = fs.readFileSync(
      path.resolve(process.cwd(), 'src/modules/bot-shell/components/bot-groups.css'),
      'utf8'
    );
    expect(groupCss).toContain('.bot-group-message .bot-message-time');
    expect(groupCss).toContain('.bot-group-message:hover .bot-message-time');
  });
});

describe('Wave 26: 30s Oria First-Run Onboarding & Routine Quick-Start', () => {
  it('keeps three steps, skips a typed key, and hands the crescent moon choice and routine to Bots', async () => {
    useAppStore.getState().updateSettings({
      language: 'zh',
      defaultLandingMode: 'workbench',
      autoDreamEnabled: false,
    });
    const saveModelProviderKey = vi.fn();
    const diagnoseProviderDraft = vi.fn();
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { oriaCore: { saveModelProviderKey }, modelSettings: { diagnoseProviderDraft } },
    });
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    const onClose = vi.fn();
    const { container } = render(<OnboardingWizard mode="live" onClose={onClose} />);
    expect(container.querySelectorAll('.onboarding-step-dot')).toHaveLength(3);
    fireEvent.click(await screen.findByRole('button', { name: '月牙' }));
    expect(
      container
        .querySelector('.onboarding-companion-stage [data-object-companion]')
        ?.getAttribute('data-object-companion')
    ).toBe('sky-moon');
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));

    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'unused-key' } });
    fireEvent.click(screen.getByRole('button', { name: '先体验界面，稍后配置' }));
    expect(saveModelProviderKey).not.toHaveBeenCalled();
    expect(diagnoseProviderDraft).not.toHaveBeenCalled();
    expect(container.querySelectorAll('.onboarding-step-dot')).toHaveLength(3);
    const dream = screen.getByRole('switch', { name: '夜间灵感' }) as HTMLInputElement;
    expect(dream.disabled).toBe(true);
    fireEvent.click(dream);
    expect(screen.getByText('配置模型后可用')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /伙伴空间/ }));
    fireEvent.click(screen.getByRole('button', { name: /每日早报巡检/ }));
    fireEvent.click(screen.getByRole('button', { name: '进入伙伴空间' }));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(getBotAppearance(null)).toMatchObject({
      persona: 'sky-moon',
    });
    expect(useAppStore.getState().settings).toMatchObject({
      defaultLandingMode: 'bots',
      autoDreamEnabled: false,
    });
    expect(useAppStore.getState()).toMatchObject({
      pendingLaunchTask: {
        space: 'bots',
        routineId: 'daily-brief',
        prompt: expect.stringContaining('每日早报'),
      },
    });
    expect(saveModelProviderKey).not.toHaveBeenCalled();
    expect(dispatch.mock.calls.map(([event]) => event.type)).not.toContain('oria:start-task');
    expect(dispatch.mock.calls.map(([event]) => event.type)).not.toContain(
      'oria:onboarding-start-space'
    );
    dispatch.mockRestore();
  });
});

describe('Wave 26: Routine Delivery & Desktop Notification Bridge', () => {
  it('notifies desktop via notifications.show when a background Bot routine completes while unfocused', () => {
    const show = vi.fn(async () => ({ shown: true }));
    (window as unknown as { electronAPI: { notifications: { show: typeof show } } }).electronAPI = {
      notifications: { show },
    };

    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    const { rerender } = renderHook(
      ({ running, text }: { running: boolean; text?: string }) =>
        useBotDesktopNotifications({
          language: 'zh',
          botName: 'daily-brief',
          sessionId: 'routine-1',
          running,
          lastAssistantText: text,
          pendingApprovalCount: 0,
        }),
      { initialProps: { running: true, text: undefined as string | undefined } }
    );

    rerender({ running: false, text: '今日早报已整理完成：3 项重点待办。' });

    expect(show).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'task-complete',
        title: expect.stringContaining('daily-brief'),
        body: expect.stringContaining('今日早报'),
      })
    );
  });
});
