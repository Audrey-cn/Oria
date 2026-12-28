import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BotConversationPane,
  botComposerDrafts,
} from '../../src/modules/bot-shell/components/BotConversationPane';
import { invalidateCompanionConfigCache } from '../../src/modules/bot-shell/hooks/useBotEnvironment';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import {
  CHIEF_COLLAB_PREFS_STORAGE_KEY,
  mergeChiefCollabPrefsIntoSoul,
  readBotGuidedOnboarding,
  resetBotGuidedOnboarding,
  writeBotGuidedOnboarding,
} from '../../src/modules/bot-shell/model/botGuidedOnboarding';

function createChiefController(overrides: Partial<BotShellController> = {}): BotShellController {
  const chiefCard = {
    id: 'default',
    profile: null,
    displayName: 'Oria',
    subtitle: '',
    updatedAt: null,
    running: false,
    kind: 'direct' as const,
    linkedSessionCount: 1,
    linkedRoutineCount: 0,
  };
  return {
    selectedBot: chiefCard,
    cards: [chiefCard],
    allCards: [chiefCard],
    totalBots: 1,
    selectedProfile: null,
    activeSessionId: 'chief-session',
    activeSessionEpoch: 0,
    activeHistoryPrefetched: false,
    workspace: null,
    search: '',
    scope: 'all',
    loading: false,
    running: false,
    error: null,
    creating: false,
    canCreateBot: true,
    drawerTab: null,
    thread: {
      messages: [],
      draft: '',
      running: false,
      loading: false,
      loaded: true,
      revision: 0,
      error: null,
    },
    info: { loading: false, memory: null, memories: null, routines: null, errors: {} },
    archives: [],
    modelState: {
      catalog: null,
      selection: null,
      loading: false,
      saving: false,
      error: null,
      feedback: null,
      confirmation: null,
    },
    sendPrompt: vi.fn(async () => true),
    selectProfile: vi.fn(),
    selectBot: vi.fn(),
    setScope: vi.fn(),
    setSearch: vi.fn(),
    refresh: vi.fn(async () => {}),
    retryConversation: vi.fn(),
    stopTurn: vi.fn(async () => {}),
    createBot: vi.fn(async () => true),
    setDrawerTab: vi.fn(),
    updateBotAppearance: vi.fn(),
    randomizeBotAppearance: vi.fn(),
    setBotModel: vi.fn(async () => false),
    ...overrides,
  };
}

beforeEach(() => {
  botComposerDrafts.clear();
  resetBotGuidedOnboarding();
  localStorage.removeItem(CHIEF_COLLAB_PREFS_STORAGE_KEY);
  invalidateCompanionConfigCache();
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: {} });
});

afterEach(() => {
  cleanup();
  resetBotGuidedOnboarding();
  localStorage.removeItem(CHIEF_COLLAB_PREFS_STORAGE_KEY);
  invalidateCompanionConfigCache();
  vi.restoreAllMocks();
});

describe('BotGuidedOnboarding 4-step progressive FSM', () => {
  it('completes all 4 steps, creates starter teammates without switching focus, persists soul prefs, and ends with forwarding tip & clean exit', async () => {
    const describeProfile = vi.fn(async () => ({
      name: 'Oria',
      description: 'Chief',
      soul: 'Existing custom persona.',
      skills: [],
      toolsets: [],
      mcpServers: [],
    }));
    const configureProfile = vi.fn(async () => ({ ok: true, applied: { soul: true } }));
    const createHubCronJob = vi.fn(async () => ({ id: 'cron-1' }));
    Object.assign(window.electronAPI, {
      oriaCoreRuntime: {
        getTerminalBackends: vi.fn(async () => ({
          active: 'local',
          backends: [{ name: 'local', active: true, status: 'ready' }],
        })),
        selectTerminalBackend: vi.fn(async () => ({ ok: true, backend: 'local' })),
        getWorkspaceConfig: vi.fn(async () => ({ profile: null, values: {} })),
        describeProfile,
        configureProfile,
        createHubCronJob,
        listHubDeliveryTargets: vi.fn(async () => []),
      },
    });

    const c = createChiefController();
    render(<BotConversationPane language="zh" controller={c} />);

    // Step 1 / 4: choose preset team
    expect(screen.getByText('初始配置 1 / 4')).toBeTruthy();
    fireEvent.click(screen.getByText('内容与调研小队'));
    fireEvent.click(screen.getByRole('button', { name: '确认并继续' }));

    await waitFor(() => expect(screen.getByText('初始配置 2 / 4')).toBeTruthy());
    expect(c.createBot).toHaveBeenCalledTimes(2);
    expect(c.createBot).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ name: 'scout', displayName: '侦察员' }),
      { select: false }
    );
    expect(c.createBot).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ name: 'writer', displayName: '主笔' }),
      { select: false }
    );
    expect(screen.getByText('已创建伙伴：侦察员、主笔')).toBeTruthy();

    // Step 2 / 4: choose communication style + complementary custom note
    fireEvent.click(screen.getByText('结论先行，精炼克制'));
    fireEvent.change(screen.getByRole('textbox', { name: '称呼或其他协作习惯（选填）' }), {
      target: { value: '叫我 Audrey' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认并继续' }));

    await waitFor(() => expect(screen.getByText('初始配置 3 / 4')).toBeTruthy());
    expect(describeProfile).toHaveBeenCalledWith({ profile: null });
    expect(configureProfile).toHaveBeenCalledWith({
      profile: null,
      soul: expect.stringContaining('Existing custom persona.'),
    });
    expect(vi.mocked(configureProfile).mock.calls[0]?.[0].soul).toContain('叫我 Audrey');
    expect(screen.getByText('协作风格：结论先行，精炼克制')).toBeTruthy();

    // Step 3 / 4: default local computer is pre-selected
    expect(
      (screen.getByRole('radio', { name: /留在当前本机运行/ }) as HTMLInputElement).checked
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '确认使用本机终端' }));

    await waitFor(() => expect(screen.getByText('初始配置 4 / 4')).toBeTruthy());
    expect(screen.getByText('终端已设为本机')).toBeTruthy();

    // Step 4 / 4: open prefilled routine modal, cancel preserves Step 4, then choose Not right now
    fireEvent.click(screen.getByText('每天早上整理重点与待办'));
    fireEvent.click(screen.getByRole('button', { name: '确认并设置时间' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByDisplayValue('每日重点整理')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /Close|关闭/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Cancel must keep user on Step 4 without advancing.
    expect(screen.getByText('初始配置 4 / 4')).toBeTruthy();

    fireEvent.click(screen.getByText('暂不需要，先直接开始'));
    fireEvent.click(screen.getByRole('button', { name: '完成配置' }));

    // Completion boundary
    await waitFor(() => expect(screen.getByText('基础配置已完成')).toBeTruthy());
    expect(screen.getByText(/右键任意消息或悬停气泡左下角图标/)).toBeTruthy();
    expect(screen.getByText(/右侧动态与设置面板中调整/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '开始对话' }));
    expect(readBotGuidedOnboarding().dismissed).toBe(true);
    expect(screen.queryByText('基础配置已完成')).toBeNull();
    const starters = screen.getByRole('group', { name: '试试这样问' });
    expect(within(starters).getAllByRole('button')).toHaveLength(3);
  });

  it('opens CompanionDeviceModal from Step 3, keeps Step 3 on cancel and never treats a saved device as a terminal switch', async () => {
    writeBotGuidedOnboarding({
      version: 1,
      step: 'environment',
      started: true,
      dismissed: false,
      receipts: [
        { step: 'team', status: 'skipped', label: '已跳过组建团队' },
        { step: 'style', status: 'skipped', label: '已跳过协作风格设置' },
      ],
      createdTeamNames: [],
    });
    let savedHost = '';
    let savedAlias = '';
    const oriaCoreRuntime = {
      getWorkspaceConfig: vi.fn(async () => ({
        profile: null,
        values: {
          deviceAlias: savedAlias,
          sshHost: savedHost,
          sshUser: savedHost ? 'audrey' : '',
          sshPort: 22,
          sshKey: '',
          remoteVncPort: 5900,
        },
      })),
      saveWorkspaceConfig: vi.fn(
        async (input: { patch?: { sshHost?: string; deviceAlias?: string } }) => {
          savedHost = String(input.patch?.sshHost ?? '');
          savedAlias = String(input.patch?.deviceAlias ?? '');
          return { ok: true };
        }
      ),
      getTerminalBackends: vi.fn(async () => ({
        active: 'local',
        backends: [
          { name: 'local', status: 'ready' },
          { name: 'ssh', status: 'ready' },
        ],
      })),
      selectTerminalBackend: vi.fn(async (input: { backend: string }) => ({
        ok: true,
        backend: input.backend,
      })),
    };
    Object.assign(window.electronAPI, {
      oriaCoreRuntime,
      ssh: { list: vi.fn(async () => ({ connections: [] })) },
      sandbox: {
        companionScreenListHosts: vi.fn(async () => ({ hosts: [] })),
        companionScreenStatus: vi.fn(async () => ({ state: 'disconnected' })),
      },
    });

    const c = createChiefController();
    const view = render(<BotConversationPane language="zh" controller={c} />);

    fireEvent.click(screen.getByText('现在绑定一台远程小主机'));
    fireEvent.click(screen.getByRole('button', { name: '打开设备设置' }));
    expect(c.setDrawerTab).toHaveBeenCalledWith('tasks');

    // Simulate shell switching drawerTab to 'tasks' as real controller does.
    view.rerender(<BotConversationPane language="zh" controller={{ ...c, drawerTab: 'tasks' }} />);

    const dialog = await screen.findByRole('dialog');
    // Closing without saving keeps user on Step 3 cleanly.
    fireEvent.click(within(dialog).getByRole('button', { name: /Close|关闭/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('初始配置 3 / 4')).toBeTruthy();

    // Saving a device should not promise that the terminal has switched.
    fireEvent.click(screen.getByRole('button', { name: '打开设备设置' }));
    const dialog2 = await screen.findByRole('dialog');
    const hostInput = await within(dialog2).findByLabelText('主机');
    fireEvent.change(hostInput, { target: { value: '192.168.1.90' } });
    fireEvent.change(within(dialog2).getByLabelText('设备别名（可选）'), {
      target: { value: '实验室主机' },
    });
    fireEvent.click(within(dialog2).getByRole('button', { name: '保存' }));

    expect(await screen.findByText(/已保存设备 实验室主机/)).toBeTruthy();
    expect(screen.getByText('初始配置 3 / 4')).toBeTruthy();
    expect(await screen.findByRole('radio', { name: /使用已配置主机 实验室主机/ })).toBeTruthy();
    expect(oriaCoreRuntime.selectTerminalBackend).not.toHaveBeenCalled();
  });

  it('advances from Step 4 to completion when a routine is actually created', async () => {
    writeBotGuidedOnboarding({
      version: 1,
      step: 'routine',
      started: true,
      dismissed: false,
      receipts: [
        { step: 'team', status: 'skipped', label: '已跳过组建团队' },
        { step: 'style', status: 'skipped', label: '已跳过协作风格设置' },
        { step: 'environment', status: 'completed', label: '运行环境：本机运行' },
      ],
      createdTeamNames: [],
    });
    const createHubCronJob = vi.fn(async () => ({ id: 'cron-new' }));
    Object.assign(window.electronAPI, {
      oriaCoreRuntime: {
        createHubCronJob,
        listHubDeliveryTargets: vi.fn(async () => []),
      },
    });
    const c = createChiefController();
    render(<BotConversationPane language="zh" controller={c} />);

    fireEvent.click(screen.getByText('每周五汇总本周产出与复盘'));
    fireEvent.click(screen.getByRole('button', { name: '确认并设置时间' }));

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }));

    await waitFor(() => expect(createHubCronJob).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByText('基础配置已完成')).toBeTruthy());
    expect(screen.getByText('定时巡检：每周五汇总本周产出与复盘')).toBeTruthy();
  });

  function startEnvironment(active: string = 'local', sshUser = 'tester') {
    writeBotGuidedOnboarding({
      version: 1,
      step: 'environment',
      started: true,
      dismissed: false,
      receipts: [],
      createdTeamNames: [],
    });
    const fixture = {
      active,
      status: 'ready',
      host: 'lab.test',
      target: 'lab.test',
      omitTarget: false,
      unknown: false,
    };
    const oriaCoreRuntime = {
      getWorkspaceConfig: vi.fn(async () => ({
        profile: null,
        values: { deviceAlias: 'Lab', sshHost: fixture.host, sshUser, sshPort: 2222 },
      })),
      saveWorkspaceConfig: vi.fn(),
      getTerminalBackends: vi.fn(async () => {
        if (fixture.unknown) throw new Error('offline');
        return {
          active: fixture.active,
          backends: [
            { name: 'local', status: 'ready', active: fixture.active === 'local' },
            {
              name: 'ssh',
              // Core does not probe inactive SSH hosts or expose an unverified target.
              status: fixture.active === 'ssh' ? fixture.status : 'needs_setup',
              active: fixture.active === 'ssh',
              sshTarget:
                fixture.active === 'ssh' && fixture.status === 'ready' && !fixture.omitTarget
                  ? { host: fixture.target, user: 'tester', port: 2222 }
                  : undefined,
            },
          ],
        };
      }),
      selectTerminalBackend: vi.fn(async ({ backend }: { backend: string }) => {
        fixture.active = backend;
        return { ok: true, backend };
      }),
    };
    Object.assign(window.electronAPI, { oriaCoreRuntime });
    const controller = createChiefController();
    const view = render(<BotConversationPane language="zh" controller={controller} />);
    return { view, fixture, controller, ...oriaCoreRuntime };
  }

  it.each(['ssh', 'local'])(
    'offers the actual terminal and changes to %s only after confirmation',
    async (backend) => {
      const remote = backend === 'ssh';
      const api = startEnvironment(remote ? 'local' : 'ssh');
      const configured = (await screen.findByRole('radio', {
        name: /使用已配置主机 Lab/,
      })) as HTMLInputElement;
      const local = screen.getByRole('radio', { name: /留在当前本机运行/ }) as HTMLInputElement;
      expect(local.checked).toBe(remote);
      expect(configured.checked).toBe(!remote);
      fireEvent.click(remote ? configured : local);
      expect(api.selectTerminalBackend).not.toHaveBeenCalled();
      const confirm = screen.getByRole('button', {
        name: remote ? '确认使用远程终端' : '确认使用本机终端',
      });
      fireEvent.click(confirm);
      fireEvent.click(confirm);
      await screen.findByText('初始配置 4 / 4');
      expect(api.selectTerminalBackend).toHaveBeenCalledExactlyOnceWith({ profile: null, backend });
      expect(api.getTerminalBackends.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
        api.selectTerminalBackend.mock.invocationCallOrder[0]
      );
      expect(api.saveWorkspaceConfig).not.toHaveBeenCalled();
      expect(
        screen.getByText(remote ? '终端已设为 Lab，已核对 SSH 目标' : '终端已设为本机')
      ).toBeTruthy();
    }
  );

  it.each([
    ['needs_setup', /终端仍需配置/],
    ['unavailable', /终端暂不可用/],
    ['changed', /主机与终端目标不一致/],
    ['missing-target', /主机与终端目标不一致/],
    ['wrong-backend', /终端未切换到所选位置/],
    ['offline', /无法核实终端/],
    ['rejected', /未能确认终端设置/],
  ] as const)('keeps the step open on %s after a terminal selection', async (mode, hint) => {
    const api = startEnvironment();
    api.selectTerminalBackend.mockImplementationOnce(async ({ backend }) => {
      if (mode === 'rejected') throw new Error('failure');
      if (mode !== 'wrong-backend') api.fixture.active = backend;
      if (mode === 'changed') api.fixture.target = 'different.test';
      if (mode === 'missing-target') api.fixture.omitTarget = true;
      if (mode === 'offline') api.fixture.unknown = true;
      if (mode === 'needs_setup' || mode === 'unavailable') api.fixture.status = mode;
      return { ok: true, backend };
    });
    fireEvent.click(await screen.findByRole('radio', { name: /使用已配置主机 Lab/ }));
    fireEvent.click(screen.getByRole('button', { name: '确认使用远程终端' }));
    expect(await screen.findByText(hint)).toBeTruthy();
    const restore = mode === 'needs_setup' || mode === 'unavailable';
    expect(api.selectTerminalBackend).toHaveBeenCalledTimes(restore ? 2 : 1);
    expect(readBotGuidedOnboarding().step).toBe('environment');
    expect(readBotGuidedOnboarding().receipts).toHaveLength(0);
    expect(api.saveWorkspaceConfig).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '重新检查终端' })).toBeTruthy();
    if (mode === 'offline') {
      api.fixture.unknown = false;
      fireEvent.click(screen.getByRole('button', { name: '重新检查终端' }));
      expect(await screen.findByText('当前终端：Lab')).toBeTruthy();
      expect(api.selectTerminalBackend).toHaveBeenCalledOnce();
      expect(readBotGuidedOnboarding().step).toBe('environment');
    }
    if (restore) {
      expect(api.selectTerminalBackend).toHaveBeenLastCalledWith({
        profile: null,
        backend: 'local',
      });
      expect(screen.getByText('当前终端：本机')).toBeTruthy();
    }
  });

  it('does not accept an active SSH backend which still needs setup', async () => {
    const api = startEnvironment('ssh');
    api.fixture.status = 'needs_setup';
    fireEvent.click(await screen.findByRole('radio', { name: /使用已配置主机 Lab/ }));
    fireEvent.click(screen.getByRole('button', { name: '确认使用远程终端' }));
    expect(await screen.findByText(/终端仍需配置/)).toBeTruthy();
    expect(api.selectTerminalBackend).not.toHaveBeenCalled();
    expect(readBotGuidedOnboarding().step).toBe('environment');
  });

  it('offers device settings instead of switching to an inactive host without an SSH user', async () => {
    const api = startEnvironment('local', '');
    fireEvent.click(await screen.findByRole('radio', { name: /使用已配置主机 Lab/ }));
    expect(screen.getByText(/请先在设备设置中填写 SSH 用户/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '打开设备设置' }));
    expect(api.controller.setDrawerTab).toHaveBeenCalledWith('tasks');
    api.view.rerender(
      <BotConversationPane language="zh" controller={{ ...api.controller, drawerTab: 'tasks' }} />
    );
    const dialog = await screen.findByRole('dialog');
    const user = await within(dialog).findByLabelText('SSH 用户（可选）');
    fireEvent.change(user, { target: { value: 'tester' } });
    expect((user as HTMLInputElement).value).toBe('tester');
    expect(api.selectTerminalBackend).not.toHaveBeenCalled();
    expect(api.saveWorkspaceConfig).not.toHaveBeenCalled();
    expect(readBotGuidedOnboarding().receipts).toHaveLength(0);
  });

  it('keeps an inactive SSH host local if the binding cannot be read again', async () => {
    const api = startEnvironment();
    fireEvent.click(await screen.findByRole('radio', { name: /使用已配置主机 Lab/ }));
    api.getWorkspaceConfig.mockRejectedValueOnce(new Error('unavailable'));
    fireEvent.click(screen.getByRole('button', { name: '确认使用远程终端' }));
    expect(await screen.findByText(/无法核实终端/)).toBeTruthy();
    expect(api.selectTerminalBackend).not.toHaveBeenCalled();
    expect(readBotGuidedOnboarding().receipts).toHaveLength(0);
  });

  it('refuses to select a device changed since the choice was presented', async () => {
    const api = startEnvironment();
    fireEvent.click(await screen.findByRole('radio', { name: /使用已配置主机 Lab/ }));
    api.fixture.host = 'changed.test';
    api.fixture.target = 'changed.test';
    fireEvent.click(screen.getByRole('button', { name: '确认使用远程终端' }));
    expect(await screen.findByText(/主机与终端目标不一致/)).toBeTruthy();
    expect(api.selectTerminalBackend).not.toHaveBeenCalled();
    expect(readBotGuidedOnboarding().step).toBe('environment');
  });

  it('does not probe or overwrite a host rebound while the SSH setting was being saved', async () => {
    const api = startEnvironment();
    api.selectTerminalBackend.mockImplementationOnce(async ({ backend }) => {
      api.fixture.active = backend;
      api.fixture.host = 'other.test';
      return { ok: true, backend };
    });
    fireEvent.click(await screen.findByRole('radio', { name: /使用已配置主机 Lab/ }));
    fireEvent.click(screen.getByRole('button', { name: '确认使用远程终端' }));
    expect(await screen.findByText(/主机与终端目标不一致/)).toBeTruthy();
    expect(api.getTerminalBackends.mock.invocationCallOrder.at(-1)).toBeLessThan(
      api.selectTerminalBackend.mock.invocationCallOrder[0]
    );
    expect(api.selectTerminalBackend).toHaveBeenCalledOnce();
    expect(readBotGuidedOnboarding().receipts).toHaveLength(0);
  });

  it('reports an unverified terminal if restoring the local backend fails', async () => {
    const api = startEnvironment();
    api.selectTerminalBackend
      .mockImplementationOnce(async ({ backend }) => {
        api.fixture.active = backend;
        api.fixture.status = 'unavailable';
        return { ok: true, backend };
      })
      .mockRejectedValueOnce(new Error('cannot restore'));
    fireEvent.click(await screen.findByRole('radio', { name: /使用已配置主机 Lab/ }));
    fireEvent.click(screen.getByRole('button', { name: '确认使用远程终端' }));
    expect(await screen.findByText(/无法核实终端/)).toBeTruthy();
    expect(api.selectTerminalBackend).toHaveBeenLastCalledWith({ profile: null, backend: 'local' });
    expect(screen.getByText('当前终端：SSH（不可用）')).toBeTruthy();
    expect(readBotGuidedOnboarding().receipts).toHaveLength(0);
  });

  it('cannot acknowledge a pending terminal change after the user has left the conversation', async () => {
    const api = startEnvironment();
    fireEvent.click(await screen.findByRole('radio', { name: /使用已配置主机 Lab/ }));
    let finish!: () => void;
    api.selectTerminalBackend.mockImplementationOnce(
      ({ backend }) =>
        new Promise((resolve) => {
          finish = () => {
            api.fixture.active = backend;
            resolve({ ok: true, backend });
          };
        })
    );
    fireEvent.click(screen.getByRole('button', { name: '确认使用远程终端' }));
    await waitFor(() => expect(api.selectTerminalBackend).toHaveBeenCalledOnce());
    api.view.unmount();
    await act(async () => finish());
    expect(readBotGuidedOnboarding().step).toBe('environment');
    expect(readBotGuidedOnboarding().receipts).toHaveLength(0);
  });

  it('keeps Step 1 open with an error alert when bot creation fails instead of faking completion', async () => {
    const c = createChiefController({ createBot: vi.fn(async () => false) });
    render(<BotConversationPane language="zh" controller={c} />);

    fireEvent.click(screen.getByText('研发与工程小队'));
    fireEvent.click(screen.getByRole('button', { name: '确认并继续' }));

    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringContaining('暂时无法创建伙伴')
    );
    expect(screen.getByText('初始配置 1 / 4')).toBeTruthy();
  });

  it('dismisses onboarding permanently when user clicks Skip setup or sends a direct message', async () => {
    const c = createChiefController();
    const view = render(<BotConversationPane language="zh" controller={c} />);

    fireEvent.click(screen.getByRole('button', { name: '暂不配置' }));
    expect(readBotGuidedOnboarding().dismissed).toBe(true);
    expect(screen.queryByText('初始配置 1 / 4')).toBeNull();
    expect(screen.getByRole('group', { name: '试试这样问' })).toBeTruthy();

    // Reset and verify sending a message in composer also dismisses onboarding cleanly
    act(() => resetBotGuidedOnboarding());
    view.rerender(<BotConversationPane language="zh" controller={c} />);
    expect(screen.getByText('初始配置 1 / 4')).toBeTruthy();

    const composer = screen.getByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: '帮我查一下今天的日程' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => expect(readBotGuidedOnboarding().dismissed).toBe(true));
    expect(c.sendPrompt).toHaveBeenCalledOnce();
  });

  it('stays mounted and advances to Step 2 even when the first created teammate immediately appears in allCards', async () => {
    const base = createChiefController();
    let currentController = base;
    let rerenderPane!: (next: BotShellController) => void;
    const createBot = vi.fn(async (input: string | { name: string; displayName?: string }) => {
      const slug = typeof input === 'string' ? input : input.name;
      const displayName = typeof input === 'string' ? input : (input.displayName ?? input.name);
      const createdCard = {
        id: slug,
        profile: slug,
        displayName,
        subtitle: '',
        updatedAt: null,
        running: false,
        kind: 'direct' as const,
        linkedSessionCount: 0,
        linkedRoutineCount: 0,
      };
      currentController = {
        ...currentController,
        cards: [...currentController.cards, createdCard],
        allCards: [...currentController.allCards, createdCard],
      };
      rerenderPane(currentController);
      return true;
    });
    currentController = { ...base, createBot };
    const view = render(<BotConversationPane language="zh" controller={currentController} />);
    rerenderPane = (next) => view.rerender(<BotConversationPane language="zh" controller={next} />);

    fireEvent.click(screen.getByText('内容与调研小队'));
    fireEvent.click(screen.getByRole('button', { name: '确认并继续' }));

    await waitFor(() => expect(screen.getByText('初始配置 2 / 4')).toBeTruthy());
    expect(createBot).toHaveBeenCalledTimes(2);
    expect(screen.getByText('已创建伙伴：侦察员、主笔')).toBeTruthy();
  });

  it('idempotently merges and replaces chief collaboration preferences inside existing soul', () => {
    const first = mergeChiefCollabPrefsIntoSoul(
      'Original rules.',
      '沟通风格偏好：结论先行。',
      '叫我 Audrey',
      'zh'
    );
    expect(first).toContain('Original rules.');
    expect(first).toContain('叫我 Audrey');

    const second = mergeChiefCollabPrefsIntoSoul(
      first,
      '沟通风格偏好：过程透明。',
      '叫我 Alex',
      'zh'
    );
    expect(second).toContain('Original rules.');
    expect(second).toContain('过程透明');
    expect(second).toContain('叫我 Alex');
    expect(second).not.toContain('结论先行');
    expect(second).not.toContain('叫我 Audrey');
  });
});
