import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  companionEndpointKey,
  type CompanionScreenStatus,
} from '../../electron/shared/companion-screen';
import { BotComputerWindow } from '../../src/modules/bot-shell/components/BotComputerWindow';
import { BotConversationPane } from '../../src/modules/bot-shell/components/BotConversationPane';
import { invalidateCompanionConfigCache } from '../../src/modules/bot-shell/hooks/useBotEnvironment';
import { useBotDeviceAwareness } from '../../src/modules/bot-shell/hooks/useBotDeviceAwareness';
import {
  buildBoundDeviceContextNote,
  useBotShell,
} from '../../src/modules/bot-shell/hooks/useBotShell';
import { botShellVisiblePrompt } from '../../src/modules/bot-shell/hooks/useBotShellPromptContext';
import {
  grantBotFullAccessLease,
  revokeBotFullAccessLease,
} from '../../src/modules/bot-shell/model/botPermissionPolicy';
import { botProfileKey } from '../../src/modules/bot-shell/model/botProjection';

const botProfile = 'l12-bot';
const botKey = botProfileKey(botProfile);
const sessionId = 'l12-session';
const endpoint = {
  host: 'l12-wsl',
  user: 'bot',
  port: 22,
  remoteVncPort: 5901,
};
const connected = {
  ...endpoint,
  state: 'connected',
  remoteOs: 'linux',
  wslDistro: 'Ubuntu 24.04',
  bindingKey: companionEndpointKey(endpoint),
  wsUrl: 'ws://127.0.0.1:16080/0123456789abcdef0123456789abcdef',
  vncPassword: 'test-credential',
} satisfies CompanionScreenStatus;

const rfbClients: FakeRfb[] = [];
class FakeRfb extends EventTarget {
  disconnect = vi.fn();

  constructor(
    _target: HTMLElement,
    readonly url: string
  ) {
    super();
    rfbClients.push(this);
  }
}
vi.mock('@novnc/novnc', () => ({ default: FakeRfb }));

afterEach(() => {
  cleanup();
  revokeBotFullAccessLease(botKey);
  invalidateCompanionConfigCache();
  vi.unstubAllGlobals();
  rfbClients.length = 0;
});

function renderBot(executionPolicy: 'trusted' | 'full-auto', missingProfile = false) {
  const activeSessionId = missingProfile ? 'l12-missing-profile-session' : sessionId;
  const getPermissionMode = vi.fn(async () => ({
    currentModeId: 'dont_ask',
    executionPolicy,
    availableModes: [],
  }));
  const submitPrompt = vi.fn(async (_input: { text: string }) => ({ accepted: true }));
  const companionScreenStatus = vi.fn(async () => connected);
  vi.stubGlobal('electronAPI', {
    oriaCore: {
      getPermissionMode,
      listProfiles: vi.fn(async () => [botProfile]),
      listSessions: vi.fn(async () => [
        {
          sessionId: activeSessionId,
          storedSessionId: activeSessionId,
          profile: botProfile,
          title: 'Bot Chat',
          workspaceKind: 'projectless',
          updatedAt: '2026-12-08T00:00:00.000Z',
        },
      ]),
      activateSession: vi.fn(async () => {}),
      getHistory: vi.fn(async () => [{ role: 'assistant', content: 'Bot is online', rowId: 1 }]),
      onEvent: vi.fn(() => () => {}),
      submitPrompt,
    },
    oriaCoreRuntime: {
      getWorkspaceConfig: vi.fn(async ({ profile }: { profile: string | null }) => {
        if (missingProfile && profile === botProfile) throw new Error('Profile does not exist');
        return {
          profile,
          values:
            profile === botProfile
              ? {
                  sshHost: connected.host,
                  sshUser: connected.user,
                  sshPort: connected.port,
                  remoteVncPort: connected.remoteVncPort,
                  deviceAlias: 'Studio WSL',
                }
              : missingProfile
                ? { sshHost: 'other-desktop.example' }
                : {},
        };
      }),
    },
    sandbox: { companionScreenStatus },
  });
  let controller!: ReturnType<typeof useBotShell>;
  function Conversation({ drafting }: { drafting: boolean }) {
    controller = useBotShell('zh');
    const displayed = drafting
      ? { ...controller, thread: { ...controller.thread, running: true, draft: '正在整理回复' } }
      : controller;
    return <BotConversationPane controller={displayed} language="zh" />;
  }
  const view = render(<Conversation drafting={false} />);
  return {
    getPermissionMode,
    submitPrompt,
    sendPrompt: (text: string) => controller.sendPrompt(text),
    setDrafting: (drafting: boolean) => view.rerender(<Conversation drafting={drafting} />),
  };
}

describe('Bot conversation', () => {
  it.each(['trusted', 'full-auto'] as const)(
    'does not treat inherited %s execution as an explicit full-access toggle',
    async (executionPolicy) => {
      const { getPermissionMode } = renderBot(executionPolicy);
      await screen.findByText('Bot is online');
      await waitFor(() => expect(getPermissionMode).toHaveBeenCalledWith({ sessionId }));
      expect(screen.queryByText('完整访问权限已开启')).toBeNull();
    }
  );

  it('resumes permission reads after a legacy lease ends without showing a countdown or toast', async () => {
    grantBotFullAccessLease(botKey, '4h');
    const { getPermissionMode } = renderBot('full-auto');
    await screen.findByText('Bot is online');
    expect(getPermissionMode).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /收回权限/ })).toBeNull();
    expect(screen.queryByText(/全权 \d+m/)).toBeNull();
    expect(screen.queryByText('完整访问权限已开启')).toBeNull();

    await act(async () => revokeBotFullAccessLease(botKey));
    expect(getPermissionMode).toHaveBeenCalledWith({ sessionId });
    expect(screen.queryByText('完整访问权限已开启')).toBeNull();
  });

  it('continues animating below streaming text until the run finishes', async () => {
    const { setDrafting } = renderBot('trusted');
    await screen.findByText('Bot is online');
    setDrafting(true);
    const draft = await screen.findByText('正在整理回复');
    expect(draft.closest('.bot-turn')?.querySelector('.bot-live-turn')).toBeTruthy();
    setDrafting(false);
    expect(screen.queryByText(/理一下思路/)).toBeNull();
  });

  it('sends device context in the existing envelope while keeping the prompt visible as entered', async () => {
    const { sendPrompt, submitPrompt } = renderBot('trusted');
    await screen.findByText('Bot is online');
    const prompt = '查看桌面';
    await act(async () => expect(await sendPrompt(prompt)).toBe(true));
    const wireText = submitPrompt.mock.calls[0]?.[0].text ?? '';
    expect(wireText).toContain('Studio WSL');
    expect(wireText).toContain('remoteOs: linux');
    expect(wireText).toContain('Ubuntu 24.04');
    expect(botShellVisiblePrompt(wireText)).toBe(prompt);
    expect(screen.getByText(prompt)).toBeTruthy();
    expect(screen.queryByText(/RemoteCommand=none/)).toBeNull();
  });

  it('sends without a device assignment when the selected profile is missing', async () => {
    const { sendPrompt, submitPrompt } = renderBot('trusted', true);
    await screen.findByText('Bot is online');
    await act(async () => expect(await sendPrompt('查看桌面')).toBe(true));
    expect(submitPrompt).toHaveBeenCalledOnce();
    const wireText = submitPrompt.mock.calls[0]?.[0].text ?? '';
    expect(botShellVisiblePrompt(wireText)).toBe('查看桌面');
    expect(wireText).not.toContain('other-desktop.example');
    expect(wireText).not.toContain('assignedScreenDevice');
  });
});

describe('bound device context', () => {
  it('backs off failed reads and refreshes immediately when the profile returns', async () => {
    vi.useFakeTimers();
    let available = false;
    let profilesChanged: (() => void) | undefined;
    const getWorkspaceConfig = vi.fn(async ({ profile }: { profile: string | null }) => {
      if (!available) throw new Error('Missing');
      return { profile, values: { sshHost: 'restored.example' } };
    });
    const hosts = vi.fn(async () => []);
    vi.stubGlobal('electronAPI', {
      oriaCoreRuntime: {
        getWorkspaceConfig,
        onProfilesChanged: (listener: () => void) => {
          profilesChanged = listener;
          return () => {};
        },
      },
      sandbox: { companionHosts: hosts },
    });
    try {
      const { result, unmount } = renderHook(() => useBotDeviceAwareness(botProfile));
      await act(() => vi.advanceTimersByTimeAsync(40_000));
      expect(getWorkspaceConfig.mock.calls).toEqual([
        [{ profile: botProfile }],
        [{ profile: botProfile }],
      ]);
      expect(hosts).not.toHaveBeenCalled();
      available = true;
      await act(async () => profilesChanged!());
      expect(result.current.current.get(botProfile)?.assignedScreenDevice?.sshHost).toBe(
        'restored.example'
      );
      available = false;
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(result.current.current.has(botProfile)).toBe(false);
      unmount();
      const reads = getWorkspaceConfig.mock.calls.length;
      await vi.advanceTimersByTimeAsync(300_000);
      expect(getWorkspaceConfig).toHaveBeenCalledTimes(reads);
    } finally {
      vi.useRealTimers();
    }
  });

  it('includes alias, Linux/WSL routing and the resolved VNC port without credentials', () => {
    const note = buildBoundDeviceContextNote(
      { host: connected.host, alias: 'Studio WSL' },
      connected
    );
    expect(note).toContain('Studio WSL');
    expect(note).toContain('remoteOs: linux');
    expect(note).toContain('wslDistro: Ubuntu 24.04');
    expect(note).toContain('remoteVncPort: 5901');
    expect(note).not.toContain('RemoteCommand=none');
    expect(note).toContain('Verify the command target');
    expect(note).toContain('do not confirm screen authentication or control');
    expect(note).not.toContain(connected.vncPassword);
  });

  it('ignores an unbound or different screen host', () => {
    expect(buildBoundDeviceContextNote({ host: '   ' }, connected)).toBe('');
    const note = buildBoundDeviceContextNote({ host: 'other', remoteVncPort: 5900 }, connected);
    expect(note).toContain('remoteVncPort: 5900');
    expect(note).not.toContain(connected.wslDistro);
  });
});

describe('standalone computer window retry', () => {
  it('restores a disconnected tunnel from the last session and creates a new RFB client', async () => {
    const companionScreenStatus = vi
      .fn<() => Promise<CompanionScreenStatus>>()
      .mockResolvedValueOnce(connected)
      .mockResolvedValueOnce({ state: 'disconnected' })
      .mockResolvedValue(connected);
    const companionScreenConnect = vi.fn(async () => connected);
    vi.stubGlobal('electronAPI', { sandbox: { companionScreenStatus, companionScreenConnect } });
    render(<BotComputerWindow />);
    await waitFor(() => expect(rfbClients).toHaveLength(1));
    act(() => rfbClients[0].dispatchEvent(new Event('disconnect')));
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect' }));

    await waitFor(() => expect(rfbClients).toHaveLength(2));
    expect(companionScreenConnect).toHaveBeenCalledExactlyOnceWith({
      host: connected.host,
      user: connected.user,
      port: connected.port,
      wslDistro: connected.wslDistro,
      remoteVncPort: connected.remoteVncPort,
      keyPath: undefined,
    });
    expect(rfbClients[0].disconnect).toHaveBeenCalledOnce();
    expect(rfbClients[1].url).toBe(rfbClients[0].url);
  });

  it('uses the saved companion config on the first retry without a prior session', async () => {
    const companionScreenStatus = vi
      .fn<() => Promise<CompanionScreenStatus>>()
      .mockResolvedValueOnce({ state: 'disconnected' })
      .mockResolvedValueOnce({ state: 'disconnected' })
      .mockResolvedValue(connected);
    const companionScreenConnect = vi.fn(async () => connected);
    const getWorkspaceConfig = vi.fn(async () => ({
      profile: null,
      values: { sshHost: connected.host, remoteVncPort: connected.remoteVncPort },
    }));
    vi.stubGlobal('electronAPI', {
      sandbox: { companionScreenStatus, companionScreenConnect },
      oriaCoreRuntime: { getWorkspaceConfig },
    });
    render(<BotComputerWindow />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(rfbClients).toHaveLength(1));
    expect(getWorkspaceConfig).toHaveBeenCalledExactlyOnceWith({ profile: null });
    expect(companionScreenConnect).toHaveBeenCalledOnce();
    expect(companionScreenConnect).toHaveBeenCalledWith(
      expect.objectContaining({ host: connected.host, remoteVncPort: connected.remoteVncPort })
    );
  });
});
