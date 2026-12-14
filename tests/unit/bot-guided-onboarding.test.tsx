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
    fireEvent.click(screen.getByRole('button', { name: '确认并继续' }));

    await waitFor(() => expect(screen.getByText('初始配置 4 / 4')).toBeTruthy());
    expect(screen.getByText('运行环境：本机运行')).toBeTruthy();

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

  it('opens CompanionDeviceModal from Step 3, keeps Step 3 on cancel, and advances to Step 4 on save', async () => {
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
        active: savedHost ? 'ssh' : 'local',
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

    // Open again and save a remote host -> should advance to Step 4.
    fireEvent.click(screen.getByRole('button', { name: '打开设备设置' }));
    const dialog2 = await screen.findByRole('dialog');
    const hostInput = await within(dialog2).findByLabelText('主机');
    fireEvent.change(hostInput, { target: { value: '192.168.1.90' } });
    fireEvent.change(within(dialog2).getByLabelText('设备别名（可选）'), {
      target: { value: '实验室主机' },
    });
    fireEvent.click(within(dialog2).getByRole('button', { name: '保存' }));

    await waitFor(() => expect(screen.getByText('初始配置 4 / 4')).toBeTruthy());
    expect(screen.getByText('运行环境：远程主机 实验室主机')).toBeTruthy();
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

  it('surfaces an existing configured remote host in Step 3 as the selectable default', async () => {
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
    Object.assign(window.electronAPI, {
      oriaCoreRuntime: {
        getWorkspaceConfig: vi.fn(async () => ({
          profile: null,
          values: {
            deviceAlias: 'Mac Mini',
            sshHost: '192.168.1.88',
            sshUser: 'audrey',
            sshPort: 22,
          },
        })),
      },
    });

    render(<BotConversationPane language="zh" controller={createChiefController()} />);

    const existingRadio = await screen.findByRole('radio', { name: /使用已配置主机 Mac Mini/ });
    expect((existingRadio as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '确认并继续' }));

    await waitFor(() => expect(screen.getByText('初始配置 4 / 4')).toBeTruthy());
    expect(screen.getByText('运行环境：远程主机 Mac Mini')).toBeTruthy();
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
