import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CompanionHostWithStatus,
  CompanionScreenStatus,
} from '../../electron/shared/companion-screen';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import { BotEnvironmentCard } from '../../src/modules/bot-shell/components/BotEnvironmentCard';
import { BotInfoDrawer } from '../../src/modules/bot-shell/components/BotInfoDrawer';
import { BotConversationPane } from '../../src/modules/bot-shell/components/BotConversationPane';
import {
  useBotShell,
  type BotShellController,
} from '../../src/modules/bot-shell/hooks/useBotShell';
import type { BotTasksController } from '../../src/modules/bot-shell/hooks/useBotTasks';
import type { BotOriaCoreApi, BotSession } from '../../src/modules/bot-shell/model/types';
import { resetBotRuntimePersistence } from '../../src/modules/bot-shell/model/botRuntimePersistence';
import { CardErrorBoundary } from '../../src/shared/ui/CardErrorBoundary';
import { buildShowcaseCronJobs } from '../fixtures/showcase-cron';

const rfb = vi.hoisted(() => ({ instances: [] as EventTarget[], disconnect: vi.fn() }));
vi.mock('@novnc/novnc', () => ({
  default: class extends EventTarget {
    disconnect = rfb.disconnect;
    focus() {}
    constructor() {
      super();
      rfb.instances.push(this);
    }
  },
}));

afterEach(() => {
  cleanup();
  resetBotRuntimePersistence();
  localStorage.removeItem('oria-bot-chat-edits:v1');
  rfb.instances.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  rfb.disconnect.mockClear();
});

const device: CompanionHostWithStatus = {
  alias: 'lab-win',
  host: '192.0.2.5',
  user: 'test',
  port: 22,
  keyPath: '',
  reachable: 'online',
};
const connected = {
  state: 'connected',
  host: device.alias,
  remoteOs: 'windows',
  vncPassword: null,
  wsUrl: 'ws://127.0.0.1:49175/0123456789abcdef0123456789abcdef',
} satisfies CompanionScreenStatus;

function deviceBridge(initialHost = '') {
  let values = { sshHost: initialHost, sshUser: '', sshPort: 22, remoteVncPort: 5900 };
  let state: CompanionScreenStatus = { state: 'disconnected' };
  const terminal = { active: 'local', backends: [{ name: 'local', status: 'ready' }] };
  const sandbox = {
    companionProbeHosts: vi.fn(async () => [device]),
    companionScreenStatus: vi.fn(async () => state),
    companionScreenConnect: vi.fn(async () => (state = connected)),
    companionScreenDisconnect: vi.fn(async () => ({ state: 'disconnected' })),
  };
  const oriaCoreRuntime = {
    getTerminalBackends: vi.fn(async () => terminal),
    getWorkspaceConfig: vi.fn(async () => ({ profile: 'atlas', values })),
    saveWorkspaceConfig: vi.fn(async ({ patch }) => {
      values = { ...values, ...patch };
      return { ok: true, values };
    }),
  };
  let notify: ((state: { isActive: boolean }) => void) | undefined;
  const computerUse = {
    onStateChanged: (listener: NonNullable<typeof notify>) => {
      notify = listener;
      return () => {
        notify = undefined;
      };
    },
  };
  vi.stubGlobal('electronAPI', { sandbox, oriaCoreRuntime, computerUse });
  return { sandbox, oriaCoreRuntime, startControl: () => act(() => notify?.({ isActive: true })) };
}

const computer = (language: 'en' | 'zh' = 'en', botRunning = false) => (
  <BotEnvironmentCard profile="atlas" botName="Atlas" language={language} botRunning={botRunning} />
);
const subtitle = (container: HTMLElement) => container.querySelector('.bot-env-card-sub');

describe('Bot V2 sidebar', () => {
  it.each([
    ['en', 'This Computer', 'No device', 'Add device'],
    ['zh', '此电脑', '未绑定设备', '添加设备'],
  ] as const)(
    'shows one add-device row and a plain idle status in %s',
    async (language, local, status, add) => {
      deviceBridge();
      const { container } = render(computer(language));
      const addButton = await screen.findByRole('button', { name: add });
      await waitFor(() => expect(addButton).toHaveProperty('disabled', false));
      expect(screen.queryByText(local)).toBeNull();
      expect(container.querySelectorAll('.bot-env-device')).toHaveLength(0);
      expect(screen.getByRole('heading', { name: status })).toBeTruthy();
      expect(subtitle(container)).toBeNull();
    }
  );

  it('pauses local frames at 60 seconds, resets on interaction, and wakes from the bezel', async () => {
    vi.useFakeTimers();
    const { sandbox, startControl } = deviceBridge(device.alias);
    const { container, rerender } = render(computer());
    await act(async () => {});
    expect(container.querySelector('.bot-env-device')).toBeNull();
    expect(
      within(screen.getByRole('group', { name: device.alias })).getByRole('button', {
        name: 'Device settings',
      })
    ).toBeTruthy();
    expect(subtitle(container)?.textContent).toBe('Offline');

    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Connect companion screen' }))
    );
    await vi.waitFor(() => expect(rfb.instances).toHaveLength(1));
    expect(subtitle(container)?.textContent).toBe('Waking…');
    const mini = container.querySelector('.bot-env-card')!;
    act(() => rfb.instances[0].dispatchEvent(new Event('connect')));
    expect(subtitle(container)?.textContent).toBe('Screen connected · View only');

    act(() => vi.advanceTimersByTime(30_000));
    fireEvent.pointerMove(mini);
    act(() => vi.advanceTimersByTime(59_999));
    expect(rfb.disconnect).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(rfb.disconnect).toHaveBeenCalledOnce();
    expect(subtitle(container)?.textContent).toBe('Preview paused');
    rerender(<></>);
    rerender(computer());
    await act(async () => {});
    expect(subtitle(container)?.textContent).toBe('Preview paused');
    expect(rfb.instances).toHaveLength(1);
    expect(sandbox.companionScreenDisconnect).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Resume preview' })));
    await vi.waitFor(() => expect(rfb.instances).toHaveLength(2));
    act(() => rfb.instances[1].dispatchEvent(new Event('connect')));
    expect(subtitle(container)?.textContent).toBe('Screen connected · View only');
    expect(sandbox.companionScreenConnect).toHaveBeenCalledOnce();
    expect(container.querySelector('.bot-env-card')?.hasAttribute('data-expanded')).toBe(false);
    rerender(computer('en', true));
    expect(container.querySelector('.bot-env-card')?.hasAttribute('data-expanded')).toBe(false);
    startControl();
    expect(container.querySelector('.bot-env-card')?.hasAttribute('data-expanded')).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(rfb.disconnect).toHaveBeenCalledOnce();
  });

  it('leaves a standalone computer window open across the idle timeout', async () => {
    vi.useFakeTimers();
    const { sandbox } = deviceBridge(device.alias);
    sandbox.companionScreenStatus.mockResolvedValue(connected);
    Object.assign(sandbox, {
      computerWindowOpen: vi.fn(),
      computerWindowStatus: vi.fn(async () => ({ open: true })),
    });
    const { container } = await act(async () => render(computer()));
    await vi.waitFor(() => expect(rfb.instances).toHaveLength(1));
    act(() => rfb.instances[0].dispatchEvent(new Event('connect')));
    expect(subtitle(container)?.textContent).toBe('Screen connected · View only');
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(subtitle(container)?.textContent).toBe('Screen connected · View only');
    expect(rfb.disconnect).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Resume preview' })).toBeNull();
    expect(sandbox.companionScreenDisconnect).not.toHaveBeenCalled();
  });

  it('reports an unreachable screen as Offline and rescans and rebinds after removal', async () => {
    const { sandbox, oriaCoreRuntime } = deviceBridge(device.alias);
    sandbox.companionScreenStatus.mockResolvedValue({
      state: 'error',
      host: device.alias,
      message: 'unreachable',
    });
    const { container } = render(computer());
    await screen.findByText('Offline');
    expect(subtitle(container)?.textContent).toBe('Offline');
    fireEvent.click(screen.getByRole('button', { name: 'Device settings' }));
    const details = within(await screen.findByRole('dialog'));
    fireEvent.click(details.getByRole('button', { name: 'Remove device' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove device' })).toBeNull());
    const rescan = screen.getByRole('button', { name: /Rescan/ });
    await waitFor(() => expect(rescan).toHaveProperty('disabled', false));
    const scans = sandbox.companionProbeHosts.mock.calls.length;
    fireEvent.click(rescan);
    expect(await screen.findByRole('button', { name: 'Bind lab-win' })).toBeTruthy();
    expect(sandbox.companionProbeHosts).toHaveBeenCalledTimes(scans + 1);
    fireEvent.click(screen.getByRole('button', { name: 'Bind lab-win' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      oriaCoreRuntime.saveWorkspaceConfig.mock.calls.map(([input]) => input.patch.sshHost)
    ).toEqual(['', device.host]);
  });

  it('directs saved memories to Memory Starmap without exposing the legacy list', () => {
    const resetHubMemory = vi.fn();
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: { resetHubMemory } });
    const controller = {
      selectedBot: { id: 'profile:atlas', profile: 'atlas', displayName: 'Atlas', kind: 'direct' },
      drawerTab: 'memory',
      modelState: { catalog: null, selection: null },
      info: {
        memory: null,
        memories: [{ source: 'memory', title: 'Writing', body: 'Prefers short summaries' }],
        errors: {},
      },
    } as unknown as BotShellController;
    render(<BotInfoDrawer controller={controller} language="en" onClose={vi.fn()} />);
    expect(screen.getByText('Memories · Managed in Memory Starmap')).toBeTruthy();
    expect(screen.queryByText('Prefers short summaries')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear memory' })).toBeNull();
    expect(resetHubMemory).not.toHaveBeenCalled();
  });

  it('folds commitments and delegated work together and excludes chat tools', async () => {
    const [routine] = buildShowcaseCronJobs('default', path.resolve('tests/fixtures'));
    const controller = {
      selectedBot: { id: 'profile:atlas', profile: 'atlas', displayName: 'Atlas', kind: 'direct' },
      activeSessionId: 'atlas',
      drawerTab: 'tasks',
      thread: {
        messages: [
          {
            id: 'chat',
            toolSteps: [{ id: 'read', name: 'read_file', summary: 'Chat tool noise' }],
          },
        ],
        draftToolSteps: [{ id: 'grep', name: 'grep', summary: 'Draft tool noise' }],
      },
      info: {
        routines: [{ ...routine, profile: 'atlas', nextRunAt: routine.next_run_at }],
        errors: {},
      },
      toggleRoutine: vi.fn(async () => true),
    } as unknown as BotShellController;
    const tasksController = {
      tasks: ['queued', 'running', 'completed'].map((status) => ({
        id: status,
        title: 'Delegated ' + status,
        status,
        botId: 'atlas',
        approvals: [],
      })) as BotTaskRecord[],
    } as BotTasksController;
    const { container } = render(
      <BotInfoDrawer
        controller={controller}
        language="zh"
        onClose={vi.fn()}
        tasksController={tasksController}
      />
    );
    const activity = within(container.querySelector<HTMLElement>('[data-bot-recent-activity]')!);
    expect(activity.getAllByRole('listitem')).toHaveLength(3);
    fireEvent.click(activity.getByRole('button', { name: '显示更多 (1)' }));
    expect(activity.getAllByRole('listitem')).toHaveLength(4);
    fireEvent.click(activity.getByRole('button', { name: routine.name }));
    expect(activity.getByText('已暂停').getAttribute('data-routine-state')).toBe('paused');
    const toggle = activity.getByRole('switch', { name: routine.name });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await act(async () => fireEvent.click(toggle));
    expect(controller.toggleRoutine).toHaveBeenCalledWith(routine.id, true);
    expect(activity.getByText('Delegated completed')).toBeTruthy();
    expect(activity.queryByText(/tool noise/)).toBeNull();
  });
});

function session(id: string): BotSession {
  return {
    sessionId: id,
    storedSessionId: id,
    profile: 'atlas',
    title: 'Bot Chat',
    workspaceKind: 'projectless',
    projectId: null,
    cwd: null,
    parentSessionId: null,
    updatedAt: '2026-12-01T08:00:00Z',
    pinned: false,
    source: 'desktop',
    archived: false,
    semanticArchive: null,
  };
}

describe('Forever Chat', () => {
  it.each(['/clear', 'drawer settings'])(
    'deletes a visible message and clears context through %s before sending a fresh turn',
    async (entryPoint) => {
      const original = session('previous');
      const api = {
        listProfiles: vi.fn(async () => ['atlas']),
        getProfileCatalog: vi.fn(async () => ({ profiles: [{ profile: 'atlas', name: 'Atlas' }] })),
        listSessions: vi.fn(async () => [original]),
        activateSession: vi.fn(async () => {}),
        getHistory: vi.fn(async () => [
          { role: 'user', content: 'First topic', rowId: 1 },
          { role: 'assistant', content: 'Off-track reply', rowId: 2 },
        ]),
        createSession: vi.fn(async () => session('fresh')),
        setSessionArchived: vi.fn(async () => {
          original.archived = true;
        }),
        submitPrompt: vi.fn(async () => ({ accepted: true })),
        onEvent: vi.fn(() => () => {}),
        getStatus: vi.fn(async () => ({ state: 'ready' })),
        onStatus: vi.fn(() => () => {}),
      };
      vi.stubGlobal('electronAPI', { oriaCore: api as unknown as BotOriaCoreApi });
      function Conversation() {
        return (
          <BotConversationPane
            language="en"
            controller={useBotShell('en')}
            onSwitchToWorkbench={vi.fn()}
          />
        );
      }
      render(<Conversation />);
      const reply = await screen.findByText('Off-track reply');
      fireEvent.click(
        within(reply.closest<HTMLElement>('.bot-turn')!).getByRole('button', {
          name: 'Delete message',
        })
      );
      expect(screen.queryByText('Off-track reply')).toBeNull();
      const message = screen.getByRole('textbox', { name: 'Message' });
      expect(screen.queryByRole('button', { name: 'Clear active context' })).toBeNull();
      if (entryPoint === '/clear') {
        fireEvent.change(message, { target: { value: '/clear' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'Bot activity' }));
        fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
        const drawer = screen.getByRole('complementary', { name: 'Bot settings' });
        fireEvent.click(within(drawer).getByRole('button', { name: 'Clear active context' }));
      }
      if (entryPoint !== '/clear') {
        const confirm = screen.getByRole('alertdialog', {
          name: 'Clear current conversation context?',
        });
        fireEvent.click(within(confirm).getByRole('button', { name: 'Confirm clear' }));
      }
      expect(
        await screen.findByRole('separator', { name: /Earlier context compacted automatically/ })
      ).toBeTruthy();
      expect(screen.getByText('First topic')).toBeTruthy();
      expect(screen.queryByText('Off-track reply')).toBeNull();
      expect(api.setSessionArchived).toHaveBeenCalledWith('previous', true);
      expect(api.submitPrompt).not.toHaveBeenCalled();

      fireEvent.change(message, { target: { value: 'A fresh topic' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() =>
        expect(api.submitPrompt).toHaveBeenCalledWith(
          expect.objectContaining({ sessionId: 'fresh' })
        )
      );
      expect(api.createSession).toHaveBeenCalledWith({
        workspaceKind: 'projectless',
        profile: 'atlas',
        title: 'Bot Chat',
      });
    }
  );

  it('leaves neighboring cards usable and retries a failed card', () => {
    let fails = true;
    function BrokenCard() {
      if (fails) throw new Error('render failure');
      return <p>Recovered card</p>;
    }
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const neighbor = vi.fn();
    render(
      <main>
        <CardErrorBoundary language="en">
          <BrokenCard />
        </CardErrorBoundary>
        <button type="button" onClick={neighbor}>
          Neighbor card
        </button>
      </main>
    );
    expect(screen.getByRole('alert').textContent).toContain('Card failed to render');
    fireEvent.click(screen.getByRole('button', { name: 'Neighbor card' }));
    expect(neighbor).toHaveBeenCalledOnce();
    fails = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.getByText('Recovered card')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
