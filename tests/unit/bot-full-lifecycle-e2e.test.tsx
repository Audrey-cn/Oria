import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BotTaskLedgerService,
  BotTaskLedgerStore,
  type BotTaskRecord,
  type PowerSaveAdapter,
} from '../../electron/modules/bot-task-ledger';
import { BotTaskRunnerService } from '../../electron/modules/bot-task-runner/service';
import type {
  BotTaskExecutionHandle,
  BotTaskExecutor,
  BotTaskExecutorSink,
} from '../../electron/modules/bot-task-runner/types';
import type { BotTaskLedgerApi } from '../../electron/shared/bot-task-ledger';
import {
  BotConversationPane,
  botComposerDrafts,
} from '../../src/modules/bot-shell/components/BotConversationPane';
import { BotGroupConversationPane } from '../../src/modules/bot-shell/components/BotGroupConversationPane';
import {
  useBotGroups,
  type BotGroupsController,
} from '../../src/modules/bot-shell/hooks/useBotGroups';
import type { BotGroupRoom } from '../../src/modules/bot-shell/model/groupTypes';
import type { PublicOriaCoreGroupApi } from '../../src/types/electron-api-oria-core';
import { BotInfoDrawer } from '../../src/modules/bot-shell/components/BotInfoDrawer';
import { BotTaskQueuePanel } from '../../src/modules/bot-shell/components/BotTaskInboxDrawer';
import {
  useBotTasks,
  type BotTasksController,
} from '../../src/modules/bot-shell/hooks/useBotTasks';
import {
  normalizeProfileId,
  useBotShell,
  type BotShellController,
} from '../../src/modules/bot-shell/hooks/useBotShell';
import { classifyBotPromptTier } from '../../src/modules/bot-shell/model/botPromptRouter';
import { writeBotBackendConfig } from '../../src/modules/bot-shell/model/botBackendConfig';
import {
  createGroupGoal,
  readGroupGoal,
  resetGroupGoalStorage,
  saveGroupGoal,
  type GroupGoalRecord,
} from '../../src/modules/bot-shell/model/groupGoalState';
import {
  buildGroupGoalStageTaskInput,
  acceptGroupGoalTaskDelivery,
  collectGroupGoalDelivery,
} from '../../src/modules/bot-shell/model/groupGoalTasks';
import { resetBotRuntimePersistence } from '../../src/modules/bot-shell/model/botRuntimePersistence';
import type {
  BotOriaCoreApi,
  BotHistoryMessage,
  BotHostEvent,
  BotSession,
} from '../../src/modules/bot-shell/model/types';
import { useAppStore } from '../../src/stores/useAppStore';

/**
 * Integration boundary: real renderer hooks/UI -> typed in-process preload ->
 * real runner/ledger/store. Only Hermes/model execution, voice recognition and
 * Electron's powerSaveBlocker are deterministic boundary adapters. No real LLM,
 * Electron IPC process, microphone or OS power lock is exercised. The repository
 * test setup also substitutes animation hosts; task and conversation UI are real.
 */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

interface Execution {
  kind: 'start' | 'resume';
  task: BotTaskRecord;
  sink: BotTaskExecutorSink;
  handle: BotTaskExecutionHandle;
  stopped: ReturnType<typeof deferred<void>>;
  cancelled: boolean;
}

function executionAdapter(program?: (execution: Execution) => Promise<void>) {
  const executions: Execution[] = [];
  const programs: Promise<void>[] = [];
  const errors: unknown[] = [];
  const launch = async (
    kind: Execution['kind'],
    task: BotTaskRecord,
    sink: BotTaskExecutorSink
  ) => {
    const stopped = deferred<void>();
    const execution: Execution = {
      kind,
      task,
      sink,
      stopped,
      cancelled: false,
      handle: {
        cancel: async () => {
          execution.cancelled = true;
          stopped.resolve();
        },
        pause: async () => {
          execution.cancelled = true;
          stopped.resolve();
        },
      },
    };
    executions.push(execution);
    if (program)
      programs.push(
        program(execution).catch((error: unknown) => {
          errors.push(error);
          if (!execution.cancelled) sink.settled({ ok: false, error });
        })
      );
    return execution.handle;
  };
  const executor: BotTaskExecutor = {
    mode: 'oriaCore',
    start: (task, sink) => launch('start', task, sink),
    resume: (task, sink) => launch('resume', task, sink),
  };
  return { executor, executions, programs, errors };
}

interface Runtime {
  store: BotTaskLedgerStore;
  ledger: BotTaskLedgerService;
  runner: BotTaskRunnerService;
  api: BotTaskLedgerApi;
  subscriptions: Set<() => void>;
}
let rootDir: string;
let idSequence: number;
let powerSequence: number;
let activeLocks: Set<number>;
let powerSave: PowerSaveAdapter;
let runtimes: Runtime[];
let backend: ReturnType<typeof executionAdapter>;
let oriaCore: BotOriaCoreApi;
let hostEvents: Set<(event: BotHostEvent) => void>;
let promptInputs: Array<Parameters<BotOriaCoreApi['submitPrompt']>[0]>;
let shell: BotShellController;
let tasks: BotTasksController;
let team: BotGroupsController;
let previousApi: PropertyDescriptor | undefined;
let previousSettings: ReturnType<typeof useAppStore.getState>['settings'];
let previousLocal: Array<[string, string]>;
let previousSession: Array<[string, string]>;
let consoleErrors: unknown[][];
let runtimeErrors: unknown[];

function snapshot(storage: Storage): Array<[string, string]> {
  return Array.from({ length: storage.length }, (_, index) => storage.key(index)!).map((key) => [
    key,
    storage.getItem(key)!,
  ]);
}
function restore(storage: Storage, entries: Array<[string, string]>) {
  storage.clear();
  entries.forEach(([key, value]) => storage.setItem(key, value));
}

function createRuntime(): Runtime {
  // Explicit store instance makes accidental in-memory-only ledger tests impossible.
  const store = new BotTaskLedgerStore(rootDir);
  const ledger = new BotTaskLedgerService({
    store,
    powerSave,
    createId: () => `lifecycle-${++idSequence}`,
    random: () => 0.5,
  });
  const runner = new BotTaskRunnerService(
    ledger,
    { oriaCore: backend.executor, 'codex-cli': backend.executor, 'claude-code': backend.executor },
    {
      pollIntervalMs: 10,
      onError: (error) => {
        runtimeErrors.push(error);
      },
    }
  );
  const subscriptions = new Set<() => void>();
  const api: BotTaskLedgerApi = {
    create: (input) => runner.submitAndRun(input),
    list: (filter) => ledger.listTasks(filter),
    overview: () => ledger.getOverview(),
    get: (taskId) => ledger.getTask(taskId),
    events: (taskId) => ledger.getTaskEvents(taskId),
    cancel: (taskId, reason) => runner.cancelTask(taskId, reason),
    pause: (taskId, reason) => runner.pauseTask(taskId, reason),
    resume: (taskId) => runner.resumeTask(taskId),
    resolveApproval: (taskId, approvalId, decision, options) =>
      runner.resolveApproval(
        taskId,
        approvalId,
        decision,
        typeof options === 'string' ? { note: options } : options
      ),
    acknowledge: (taskId) => ledger.acknowledgeDelivery(taskId),
    onChanged: (listener) => {
      const dispose = ledger.subscribe((change) => {
        // Testing Library temporarily disables the act environment inside its
        // async wait wrapper; it owns flushing those updates itself.
        if ((globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT)
          act(() => listener(change));
        else listener(change);
      });
      const unsubscribe = () => {
        dispose();
        subscriptions.delete(unsubscribe);
      };
      subscriptions.add(unsubscribe);
      return unsubscribe;
    },
  };
  const runtime = { store, ledger, runner, api, subscriptions };
  runtimes.push(runtime);
  return runtime;
}

function profile(name: string, id: string | null) {
  return {
    name,
    profile: id,
    isDefault: id === null,
    path: '',
    gatewayRunning: false,
    model: null,
    provider: null,
    skillCount: 0,
    description: '',
    descriptionAuto: false,
  };
}
function session(id: string, selectedProfile: string | null): BotSession {
  return {
    sessionId: id,
    storedSessionId: id,
    profile: selectedProfile,
    title: id,
    updatedAt: '2026-11-28T00:00:00Z',
    parentSessionId: null,
    pinned: false,
    source: 'desktop',
    archived: false,
    semanticArchive: null,
    workspaceKind: 'projectless',
    projectId: null,
    cwd: null,
  };
}
function installBridge(
  runtime: Runtime,
  options: {
    selectedProfile?: string | null;
    returnedProfile?: string | null;
    existingSession?: boolean;
  } = {}
) {
  const selectedProfile =
    options.selectedProfile === undefined ? 'development' : options.selectedProfile;
  const sessions =
    options.existingSession === false ? [] : [session('conversation-1', selectedProfile)];
  const history = new Map<string, BotHistoryMessage[]>(
    sessions.map(({ sessionId }) => [
      sessionId,
      [{ role: 'assistant', content: 'Ready for a task', rowId: 1 }],
    ])
  );
  function recordMessage(id: string, role: 'assistant' | 'user', content: string) {
    const rows = history.get(id) ?? [];
    history.set(id, [...rows, { role, content, rowId: rows.length + 1 }]);
  }
  oriaCore = {
    listProfiles: async () => ['development', 'review'],
    getProfileCatalog: async () => ({
      activeProfile: selectedProfile,
      profiles: [profile('Development', selectedProfile), profile('Review', 'review')],
    }),
    listSessions: async () => [...sessions],
    activateSession: async () => {},
    getHistory: async (id) => history.get(id) ?? [],
    createSession: async () => {
      const profile =
        options.returnedProfile === undefined ? selectedProfile : options.returnedProfile;
      sessions.push(session('created-conversation', profile));
      return {
        sessionId: 'created-conversation',
        storedSessionId: 'created-conversation',
        profile,
        workspaceKind: 'projectless',
        projectId: null,
        cwd: null,
      };
    },
    submitPrompt: async (input) => {
      promptInputs.push(input);
      recordMessage(input.sessionId, 'user', input.text);
      return { accepted: true };
    },
    onEvent: (listener) => {
      hostEvents.add(listener);
      return () => {
        hostEvents.delete(listener);
      };
    },
  };
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { oriaCore, botTaskLedger: runtime.api },
  });
  return async function emit(type: 'message.delta' | 'message.complete', text: string) {
    const id = shell.activeSessionId!;
    // The renderer reloads the gateway's durable history when the turn completes.
    if (type === 'message.complete') recordMessage(id, 'assistant', text);
    await act(async () =>
      hostEvents.forEach((listener) =>
        listener({ type, session_id: id, payload: { text }, receivedAt: Date.now(), ownerId: 1 })
      )
    );
  };
}

function Host({ standaloneDrawer = false }: { standaloneDrawer?: boolean }) {
  shell = useBotShell('zh');
  tasks = useBotTasks();
  return (
    <>
      <output aria-label="未读任务">{tasks.unacknowledgedCount}</output>
      {standaloneDrawer ? (
        <BotInfoDrawer
          language="zh"
          controller={shell}
          tasksController={tasks}
          onClose={() => shell.setDrawerTab(null)}
        />
      ) : (
        <BotConversationPane language="zh" controller={shell} tasksController={tasks} />
      )}
    </>
  );
}
function TeamHost() {
  team = useBotGroups('zh');
  tasks = useBotTasks();
  return (
    <>
      <output aria-label="未读任务">{tasks.unacknowledgedCount}</output>
      <BotGroupConversationPane language="zh" controller={team} tasksController={tasks} />
      <BotTaskQueuePanel controller={tasks} />
    </>
  );
}
async function mount() {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<Host />);
  });
  await waitFor(() => {
    expect(shell.selectedBot).toBeTruthy();
    expect(shell.loading).toBe(false);
    expect(tasks.loading).toBe(false);
    if (shell.activeSessionId) expect(shell.thread.loaded).toBe(true);
  });
  return view;
}
async function send(text: string) {
  const input = screen.getByRole('textbox', { name: '消息' });
  act(() => input.focus());
  fireEvent.change(input, { target: { value: text } });
  // Model keyboard navigation to Send. Blur clears the composer's typing timer.
  const submit = screen.getByRole('button', { name: '发送' });
  await act(async () => {
    submit.focus();
    fireEvent.click(submit);
  });
}
async function sendAs(mode: 'long-running' | 'overnight', text: string) {
  await send(text);
  await screen.findByText('准备进入托管模式');
  fireEvent.click(screen.getByText(mode === 'overnight' ? '过夜托管' : '标准托管'));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '开始托管' }));
  });
}
// The runner serializes disk commits. Wait for the matching published state
// in the renderer, then verify the ledger independently without polling its queue.
const taskUpdateTimeout = 4_000;
async function expectPublishedTask(
  runtime: Runtime,
  taskId: string,
  check: (record: BotTaskRecord | undefined) => void
) {
  await waitFor(() => check(tasks.tasks.find((task) => task.id === taskId)), {
    timeout: taskUpdateTimeout,
  });
  // The live custody card's elapsed timer can tick during a slow ledger read.
  check(await act(() => runtime.ledger.getTask(taskId)));
}
async function runningTask(runtime: Runtime, index = 0) {
  await waitFor(() => expect(backend.executions.length).toBeGreaterThan(index), {
    timeout: taskUpdateTimeout,
  });
  const execution = backend.executions[index];
  // The runner commits 'running' before start/resume, even before a remount.
  expect(execution.task.status).toBe('running');
  const persisted = await act(() => runtime.ledger.getTask(execution.task.id));
  expect(persisted?.status).toBe('running');
  return execution;
}
async function openTasks() {
  await act(async () => {
    shell.setDrawerTab('tasks');
  });
  expect(screen.getByRole('complementary', { name: '动态' })).toBeTruthy();
  expect(document.querySelector('[data-bot-task-panel]')).toBeTruthy();
}
async function diskTask(taskId: string) {
  const disk = JSON.parse(await act(() => readFile(join(rootDir, 'tasks.json'), 'utf8')));
  return disk.tasks[taskId] as BotTaskRecord;
}

beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'bot-full-lifecycle-'));
  idSequence = 0;
  powerSequence = 0;
  activeLocks = new Set();
  powerSave = {
    start: () => {
      const id = ++powerSequence;
      activeLocks.add(id);
      return id;
    },
    stop: (id) => {
      activeLocks.delete(id);
    },
  };
  runtimes = [];
  backend = executionAdapter();
  hostEvents = new Set();
  promptInputs = [];
  runtimeErrors = [];
  consoleErrors = [];
  previousApi = Object.getOwnPropertyDescriptor(window, 'electronAPI');
  previousSettings = useAppStore.getState().settings;
  previousLocal = snapshot(window.localStorage);
  previousSession = snapshot(window.sessionStorage);
  window.localStorage.clear();
  window.sessionStorage.clear();
  botComposerDrafts.clear();
  resetBotRuntimePersistence();
  resetGroupGoalStorage();
  useAppStore.setState({
    settings: { ...previousSettings, voiceDictationEnabled: false, voiceTranscriptionEndpoint: '' },
  });
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    consoleErrors.push(args);
  });
});

afterEach(async () => {
  try {
    // Unsubscribe React before shutting down services, so cleanup emits no updates.
    cleanup();
    resetBotRuntimePersistence();
    for (const runtime of runtimes) {
      await runtime.runner.shutdownForRestart();
      await runtime.store.flush();
      runtime.ledger.dispose();
      expect(runtime.subscriptions.size).toBe(0);
    }
    await Promise.all(backend.programs);
    expect(hostEvents.size).toBe(0);
    expect(activeLocks.size).toBe(0);
    expect(runtimeErrors).toEqual([]);
    expect(backend.errors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    useAppStore.setState({ settings: previousSettings });
    botComposerDrafts.clear();
    resetGroupGoalStorage();
    restore(window.localStorage, previousLocal);
    restore(window.sessionStorage, previousSession);
    if (previousApi) Object.defineProperty(window, 'electronAPI', previousApi);
    else delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    vi.restoreAllMocks();
    await rm(rootDir, { recursive: true, force: true });
  }
});

describe('full Bot lifecycle through real UI, hooks, runner and disk ledger', () => {
  it('routes a short prompt to the real conversation stream without creating a disk task', async () => {
    const runtime = createRuntime();
    const emit = installBridge(runtime);
    await mount();
    const prompt = '帮我总结一下刚才的日志';
    expect(classifyBotPromptTier(prompt).tier).toBe('short');
    await send(prompt);
    expect(promptInputs).toHaveLength(1);
    expect(promptInputs[0]).toMatchObject({
      sessionId: 'conversation-1',
      text: expect.stringContaining(prompt),
    });
    await emit('message.delta', '日志摘要：');
    expect(screen.getByRole('log').textContent).toContain('日志摘要：');
    expect(shell.running).toBe(true);
    await emit('message.delta', '所有检查通过');
    expect(screen.getByRole('log').textContent).toContain('日志摘要：所有检查通过');
    await emit('message.complete', '日志摘要：所有检查通过');
    expect(shell.thread.messages.at(-1)?.text).toBe('日志摘要：所有检查通过');
    expect(shell.running).toBe(false);
    expect(await runtime.ledger.listTasks()).toEqual([]);
    expect(await new BotTaskLedgerStore(rootDir).list()).toEqual([]);
    expect(backend.executions).toEqual([]);
  });

  describe.each(['codex-cli', 'claude-code'] as const)('%s hosted task permissions', (engine) => {
    it.each([
      { prompt: '帮我后台执行全仓重构并跑完告诉我', tier: 'long-running', posture: 'autonomous' },
      {
        prompt: '今晚挂一晚帮我把所有模块都做完深度审计，明早收结果',
        tier: 'overnight',
        posture: 'autonomous',
      },
      { prompt: '帮我后台执行全仓重构并跑完告诉我', tier: 'long-running', posture: undefined },
    ] as const)(
      'uses scoped permissions for $tier execution with legacy posture $posture',
      async ({ prompt, tier, posture }) => {
        const runtime = createRuntime();
        installBridge(runtime);
        await mount();
        writeBotBackendConfig('development', {
          engine,
          cwd: '/workspace/development',
          permissionMode: 'workspace-write',
          ...(posture ? { permissionPosture: posture } : {}),
        });
        await sendAs(tier, prompt);
        const execution = await runningTask(runtime);
        expect(execution.task).toMatchObject({
          botId: 'development',
          backend: engine,
          tier,
          cwd: '/workspace/development',
          metadata: { permissionMode: 'workspace-write' },
        });
        const persisted = await diskTask(execution.task.id);
        expect(execution.task.metadata).toHaveProperty('botPermissionPosture', 'autonomous');
        expect(persisted.metadata).toHaveProperty('botPermissionPosture', 'autonomous');
        expect(execution.task.metadata).not.toHaveProperty('permissionPosture');
        expect(persisted.metadata).not.toHaveProperty('permissionPosture');
      }
    );
  });

  it('hosts a long prompt the user sends as a background task, persists a structured delivery and acknowledges it from the drawer', async () => {
    const runtime = createRuntime();
    installBridge(runtime);
    await mount();
    const prompt = '帮我后台执行全仓重构并跑完告诉我';
    expect(classifyBotPromptTier(prompt).tier).toBe('long-running');
    await sendAs('long-running', prompt);
    const execution = await runningTask(runtime);
    expect(execution.task).toMatchObject({
      botId: 'development',
      prompt,
      tier: 'long-running',
      backend: 'oriaCore',
      sessionId: 'conversation-1',
    });
    expect(promptInputs).toEqual([]);
    expect((await diskTask(execution.task.id)).status).toBe('running');
    await act(async () => {
      execution.sink.checkpoint({
        phase: 1,
        summary: '已完成模块重构',
        attemptedPaths: ['src/core.ts'],
        lastArtifact: 'reports/refactor.md',
      });
      execution.sink.usage({ input: 18, output: 12 });
      execution.sink.settled({
        ok: true,
        briefing: {
          summary: '全仓重构与验证完成',
          artifacts: ['reports/refactor.md', 'src/core.ts'],
          diffStats: { additions: 24, deletions: 9, filesChanged: 2, branch: 'bot/refactor' },
        },
      });
    });
    await expectPublishedTask(runtime, execution.task.id, (task) =>
      expect(task?.status).toBe('completed')
    );
    expect(await diskTask(execution.task.id)).toMatchObject({
      checkpoint: { phase: 1, lastArtifact: 'reports/refactor.md' },
      delivery: {
        summary: '全仓重构与验证完成',
        artifacts: ['reports/refactor.md', 'src/core.ts'],
        tokenUsage: { input: 18, output: 12, total: 30 },
        acknowledgedAt: null,
      },
    });
    await openTasks();
    const sidebarRow = document.querySelector<HTMLElement>('[data-compact-sidebar-task]')!;
    expect(sidebarRow).toBeTruthy();
    expect(within(sidebarRow).getByText('执行完成')).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(sidebarRow).getByRole('button', { name: '详情' }));
    });
    const card = screen.getByRole('article', { name: /任务结果/ });
    expect(within(card).getByText('全仓重构与验证完成')).toBeTruthy();
    expect(within(card).getByText('执行完成')).toBeTruthy();
    expect(within(card).getByText('未核对')).toBeTruthy();
    expect(within(card).getByText('reports/refactor.md')).toBeTruthy();
    expect(within(card).getByText(/\+24 \/ -9/)).toBeTruthy();
    expect(screen.getByLabelText('未读任务').textContent).toBe('1');
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '标为已收到' }));
    });
    await expectPublishedTask(runtime, execution.task.id, (task) =>
      expect(task?.delivery?.acknowledgedAt).toBeTypeOf('number')
    );
    await waitFor(() => expect(screen.getByLabelText('未读任务').textContent).toBe('0'));
    expect((await diskTask(execution.task.id)).delivery?.acknowledgedAt).toBeGreaterThan(0);
    expect(await runtime.ledger.listTasks({ unacknowledgedOnly: true })).toEqual([]);
  });

  it('approves an overnight task, checkpoints a restart, resumes a fresh runner and preserves its UI timeline', async () => {
    const approved = deferred<string>();
    const continueFirst = deferred<void>();
    const finishResumed = deferred<void>();
    backend = executionAdapter(async (execution) => {
      if (execution.kind === 'start') {
        execution.sink.checkpoint({
          phase: 1,
          summary: '审计检查点：核心模块扫描完毕',
          attemptedPaths: ['src/core'],
          lastArtifact: 'reports/audit-draft.md',
        });
        const decision = await execution.sink.approval({
          id: 'audit-risk',
          summary: '批准覆盖审计报告？',
          operation: 'overwrite reports/audit.md',
          risk: 'high',
        });
        approved.resolve(decision);
        if (execution.cancelled) return;
        execution.sink.checkpoint({
          phase: 2,
          summary: '已获批准，继续审计其余模块',
          attemptedPaths: ['src/core', 'src/ui'],
          lastArtifact: 'reports/audit-draft.md',
        });
        await Promise.race([continueFirst.promise, execution.stopped.promise]);
      } else {
        await Promise.race([finishResumed.promise, execution.stopped.promise]);
        if (!execution.cancelled)
          execution.sink.settled({
            ok: true,
            briefing: {
              summary: '跨重启深度审计完成',
              artifacts: ['reports/audit.md'],
              diffStats: { additions: 8, deletions: 0, filesChanged: 1 },
            },
          });
      }
    });
    const firstRuntime = createRuntime();
    installBridge(firstRuntime);
    const view = await mount();
    const prompt = '今晚挂一晚帮我把所有模块都做完深度审计，明早收结果';
    expect(classifyBotPromptTier(prompt).tier).toBe('overnight');
    await sendAs('overnight', prompt);
    await waitFor(() => expect(backend.executions).toHaveLength(1), {
      timeout: taskUpdateTimeout,
    });
    const initial = backend.executions[0];
    expect(initial.task.tier).toBe('overnight');
    await expectPublishedTask(firstRuntime, initial.task.id, (task) =>
      expect(task?.status).toBe('awaiting_approval')
    );
    // The guard was acquired while running and released while waiting for consent.
    expect(powerSequence).toBeGreaterThan(0);
    expect(activeLocks.size).toBe(0);
    await openTasks();
    const panel = within(document.querySelector('[data-bot-task-panel]') as HTMLElement);
    expect(panel.queryByRole('button', { name: /^批准这一步/ })).toBeNull();
    fireEvent.click(panel.getByRole('button', { name: /查看请求.*批准覆盖审计报告/ }));
    expect(panel.getByText('批准覆盖审计报告？')).toBeTruthy();
    expect(document.querySelector('[data-status="awaiting_approval"]')).toBeTruthy();
    await act(async () => {
      fireEvent.click(
        within(document.querySelector('[data-bot-task-panel]') as HTMLElement).getByRole('button', {
          name: /^批准这一步/,
        })
      );
      expect(await approved.promise).toBe('approved');
    });
    await expectPublishedTask(firstRuntime, initial.task.id, (task) =>
      expect(task?.checkpoint?.phase).toBe(2)
    );
    expect(activeLocks.size).toBe(1);
    const beforeRestart = await act(() => firstRuntime.ledger.getTaskEvents(initial.task.id));
    view.unmount();
    expect(firstRuntime.subscriptions.size).toBe(0);
    await firstRuntime.runner.shutdownForRestart();
    expect(initial.cancelled).toBe(true);
    expect(activeLocks.size).toBe(0);
    const interrupted = await diskTask(initial.task.id);
    expect(interrupted).toMatchObject({
      status: 'retrying',
      checkpoint: {
        phase: 2,
        resumeReason: 'interrupted_by_restart',
        attemptedPaths: ['src/core', 'src/ui'],
      },
      approvals: [{ id: 'audit-risk', decision: 'approved' }],
    });

    const nextRuntime = createRuntime();
    expect(nextRuntime.store).not.toBe(firstRuntime.store);
    installBridge(nextRuntime);
    await nextRuntime.runner.start();
    const resumed = await runningTask(nextRuntime, 1);
    expect(resumed.kind).toBe('resume');
    expect(resumed.task).toMatchObject({
      id: initial.task.id,
      prompt,
      checkpoint: {
        phase: 2,
        attemptedPaths: ['src/core', 'src/ui'],
        lastArtifact: 'reports/audit-draft.md',
      },
      approvals: [{ id: 'audit-risk', decision: 'approved' }],
    });
    expect(activeLocks.size).toBe(1);
    await mount();
    await act(async () => {
      finishResumed.resolve();
    });
    await expectPublishedTask(nextRuntime, initial.task.id, (task) =>
      expect(task?.status).toBe('completed')
    );
    await openTasks();
    const sidebarRow = document.querySelector<HTMLElement>('[data-compact-sidebar-task]')!;
    expect(sidebarRow).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(sidebarRow).getByRole('button', { name: '详情' }));
    });
    const card = screen.getByRole('article', { name: /任务结果/ });
    expect(within(card).getByText('跨重启深度审计完成')).toBeTruthy();
    expect(
      within(document.querySelector('[data-custody-report-card]') as HTMLElement).getByText(
        '跨重启深度审计完成'
      )
    ).toBeTruthy();
    expect(within(card).getByText('执行完成')).toBeTruthy();
    expect(within(card).getByText('无需核对')).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '查看轨迹' }));
    });
    const timeline = await screen.findByRole('list', { name: '任务轨迹' });
    await waitFor(() =>
      expect(within(timeline).getByText('审计检查点：核心模块扫描完毕')).toBeTruthy()
    );
    expect(within(timeline).getByText('请求审批')).toBeTruthy();
    expect(within(timeline).getByText('审批结果')).toBeTruthy();
    expect(timeline.textContent).toContain('interrupted_by_restart');
    expect(within(timeline).getByText('重启恢复')).toBeTruthy();
    const afterRestart = await nextRuntime.ledger.getTaskEvents(initial.task.id);
    expect(afterRestart.slice(0, beforeRestart.length)).toEqual(beforeRestart);
    expect(afterRestart.map((event) => event.seq)).toEqual(
      afterRestart.map((_, index) => index + 1)
    );
    expect((await new BotTaskLedgerStore(rootDir).readEvents(initial.task.id)).events).toEqual(
      afterRestart
    );
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: '标为已收到' }));
    });
    await expectPublishedTask(nextRuntime, initial.task.id, (task) =>
      expect(task?.delivery?.acknowledgedAt).toBeGreaterThan(0)
    );
    expect(screen.getByLabelText('未读任务').textContent).toBe('0');
    expect(activeLocks.size).toBe(0);
  });

  it('deploys Chief, development and review stages from the real group board into ledger tasks and recovers the accepted team report', async () => {
    const runtime = createRuntime();
    installBridge(runtime);
    const room: BotGroupRoom = {
      room_id: 'delivery-team',
      name: '交付团队',
      authority_gateway_id: 'gateway',
      authority_epoch: 1,
      revision: 1,
      created_at: 1,
      updated_at: 1,
      members: [
        { member_id: 'chief-member', profile: 'default', handle: 'chief', display_name: 'Chief' },
        {
          member_id: 'dev-member',
          profile: 'development',
          handle: 'development',
          display_name: 'Development',
        },
        { member_id: 'review-member', profile: 'review', handle: 'review', display_name: 'Review' },
      ],
    };
    const groupApi: Pick<PublicOriaCoreGroupApi, 'listGroups' | 'getGroupState' | 'getGroupLog'> = {
      listGroups: async () => ({ rooms: [room] }),
      getGroupState: async () => ({
        room,
        context: {
          purpose: '交付可验收的模块',
          notes: '',
          routing: 'lead',
          lead_member_id: 'chief-member',
        },
        driver_status: {
          running: true,
          working: false,
          blocked: false,
          counts: {},
          pending_actions: [],
          member_activity: [],
          peer_routes: [],
        },
      }),
      getGroupLog: async () => ({
        events: [],
        cursor: 0,
        latest_seq: 0,
        has_more: false,
        authority: { gateway_id: 'gateway', epoch: 1 },
      }),
    };
    Object.assign(window.electronAPI, { oriaCoreRuntime: groupApi });
    const created = createGroupGoal(room.room_id, {
      title: '完成模块开发与独立复核',
      criteria: ['实现有代码产物', '独立复核有验收报告'],
      stages: [
        { title: '界定实施与验收方案', ownerBot: 'Chief' },
        { title: '实现核心模块', ownerBot: 'Development' },
        { title: '独立复核交付', ownerBot: 'Review' },
      ],
    });
    expect(saveGroupGoal(created, null).status).toBe('saved');
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(<TeamHost />);
    });
    await waitFor(() => expect(team.available).toBe(true));
    await act(async () => {
      team.selectGroup(room.room_id);
    });
    await waitFor(() => expect(team.state?.room.room_id).toBe(room.room_id));
    fireEvent.click(screen.getByRole('button', { name: '群组动态' }));
    fireEvent.click(screen.getByText('群目标与任务看板'));
    await screen.findByRole('region', { name: /群目标与任务看板/ });
    const goal = team.goalController.goal!;
    expect(goal.goalId).toBe(created.goalId);
    // These are production dependency checks, rather than a harness deciding order.
    expect(() => buildGroupGoalStageTaskInput(goal, goal.stages[2].id, room.members)).toThrow();
    const summaries = [
      'Chief 已核定实施和验收方案',
      'Development 已实现核心模块',
      'Review 已独立验证交付',
    ];
    const artifacts = ['reports/plan.md', 'src/feature.ts', 'reports/review.md'];
    const expectedBots = ['default', 'development', 'review'];
    const taskIds: string[] = [];
    for (const [index, stage] of goal.stages.entries()) {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: `部署阶段: ${stage.title}` }));
      });
      const execution = await runningTask(runtime, index);
      taskIds.push(execution.task.id);
      expect(execution.task).toMatchObject({
        botId: expectedBots[index],
        groupId: room.room_id,
        title: stage.title,
        tier: 'long-running',
        metadata: {
          goalId: goal.goalId,
          stageId: stage.id,
          stageOwner: stage.ownerBot,
          memberId: room.members[index].member_id,
          profileId: index === 0 ? null : expectedBots[index],
        },
      });
      expect(execution.task.prompt).toContain('独立复核有验收报告');
      if (index > 0) expect(execution.task.prompt).toContain(summaries[index - 1]);
      expect((await diskTask(execution.task.id)).groupId).toBe(room.room_id);
      expect(readGroupGoal(room.room_id)?.stages[index].status).toBe('in_progress');
      expect(() =>
        acceptGroupGoalTaskDelivery(team.goalController.goal!, execution.task)
      ).toThrow();
      await act(async () => {
        execution.sink.checkpoint({
          phase: 1,
          summary: `${stage.title} 已完成验证`,
          lastArtifact: artifacts[index],
        });
        execution.sink.usage({ input: 4, output: 3 });
        execution.sink.settled({
          ok: true,
          briefing: {
            summary: summaries[index],
            artifacts: [artifacts[index]],
            diffStats: { additions: index + 2, deletions: 0, filesChanged: 1 },
          },
        });
      });
      // The board exposes acceptance only after the persisted delivery reaches the renderer.
      const accept = await screen.findByRole(
        'button',
        { name: `验收阶段: ${stage.title}` },
        { timeout: taskUpdateTimeout }
      );
      expect((await runtime.ledger.getTask(execution.task.id))?.status).toBe('completed');
      // Executor completion alone cannot declare the goal stage accepted.
      expect(readGroupGoal(room.room_id)?.stages[index].status).toBe('in_progress');
      await act(async () => {
        fireEvent.click(accept);
      });
      expect(readGroupGoal(room.room_id)?.stages[index]).toMatchObject({
        status: 'done',
        note: expect.stringContaining(execution.task.id),
      });
      expect(readGroupGoal(room.room_id)?.status).toBe(index === 2 ? 'completed' : 'active');
    }
    expect(promptInputs).toEqual([]);
    expect(await runtime.ledger.listTasks({ groupId: room.room_id })).toHaveLength(3);
    const completedGoal = readGroupGoal(room.room_id)!;
    const report = collectGroupGoalDelivery(
      completedGoal,
      await runtime.ledger.listTasks({ groupId: room.room_id })
    );
    expect(report.taskIds).toEqual(taskIds);
    expect(report.artifacts).toEqual(artifacts);
    summaries.forEach((summary) => expect(report.summary).toContain(summary));
    const delivery = screen.getByRole('status', { name: '团队交付' });
    summaries.forEach((summary) => expect(delivery.textContent).toContain(summary));
    artifacts.forEach((artifact) => expect(delivery.textContent).toContain(artifact));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '签收团队成果' }));
    });
    await waitFor(() => expect(screen.getByLabelText('未读任务').textContent).toBe('0'), {
      timeout: taskUpdateTimeout,
    });
    expect(await runtime.ledger.listTasks({ unacknowledgedOnly: true })).toEqual([]);
    view.unmount();
    await runtime.runner.shutdownForRestart();
    const recoveredRuntime = createRuntime();
    installBridge(recoveredRuntime);
    Object.assign(window.electronAPI, { oriaCoreRuntime: groupApi });
    const recoveredGoal = readGroupGoal(room.room_id) as GroupGoalRecord;
    expect(recoveredGoal.status).toBe('completed');
    expect(
      collectGroupGoalDelivery(
        recoveredGoal,
        await recoveredRuntime.store.list({ groupId: room.room_id })
      )
    ).toEqual(report);
    await act(async () => {
      render(<TeamHost />);
    });
    await waitFor(() => expect(team.available).toBe(true));
    await act(async () => {
      team.selectGroup(room.room_id);
    });
    fireEvent.click(screen.getByRole('button', { name: '群组动态' }));
    fireEvent.click(screen.getByText('群目标与任务看板'));
    await waitFor(() =>
      expect(screen.getByRole('status', { name: '团队交付' }).textContent).toContain(summaries[2])
    );
    expect(screen.getByLabelText('未读任务').textContent).toBe('0');
  });

  it.each([
    { selectedProfile: null, returnedProfile: 'default' },
    { selectedProfile: 'default', returnedProfile: null },
  ])(
    'accepts default profile aliases in both directions through the real session consumer ($selectedProfile -> $returnedProfile)',
    async ({ selectedProfile, returnedProfile }) => {
      expect([null, undefined, '', 'default', ' Default '].map(normalizeProfileId)).toEqual([
        null,
        null,
        null,
        null,
        null,
      ]);
      expect(normalizeProfileId('development')).toBe('development');
      const runtime = createRuntime();
      const emit = installBridge(runtime, {
        selectedProfile,
        returnedProfile,
        existingSession: false,
      });
      await mount();
      await send('帮我总结一下刚才的日志');
      await waitFor(() => expect(promptInputs).toHaveLength(1));
      expect(shell.error).toBeNull();
      expect(shell.thread.error).toBeNull();
      expect(shell.activeSessionId).toBe('created-conversation');
      await emit('message.complete', '默认 Chief 对话已完成');
      expect(screen.getByRole('log').textContent).toContain('默认 Chief 对话已完成');
      expect(await runtime.ledger.listTasks()).toEqual([]);
    }
  );

  it('keeps the real voice button clickable, explains missing configuration and shows activation and recognition failure', async () => {
    const runtime = createRuntime();
    installBridge(runtime);
    await mount();
    const mic = screen.getByRole('button', { name: '开始听写' }) as HTMLButtonElement;
    expect(mic.disabled).toBe(false);
    const openSettings = vi.fn();
    window.addEventListener('oria:open-voice-dictation-settings', openSettings, { once: true });
    fireEvent.click(mic);
    expect(openSettings).toHaveBeenCalledOnce();
    const recognition = deferred<{ ok: boolean; error?: string }>();
    Object.assign(window.electronAPI, {
      voiceInput: {
        isAvailable: async () => true,
        start: () => recognition.promise,
        cancel: async () => {},
      },
    });
    act(() =>
      useAppStore.setState((state) => ({
        settings: { ...state.settings, voiceDictationEnabled: true },
      }))
    );
    fireEvent.click(screen.getByRole('button', { name: '开始听写' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '结束听写' }).getAttribute('aria-pressed')).toBe(
        'true'
      )
    );
    await act(async () => {
      recognition.resolve({ ok: false, error: 'microphone disconnected' });
    });
    expect(screen.getByRole('alert').textContent).toContain('microphone disconnected');
    expect((screen.getByRole('button', { name: '开始听写' }) as HTMLButtonElement).disabled).toBe(
      false
    );
    expect(promptInputs).toEqual([]);
  });
});
