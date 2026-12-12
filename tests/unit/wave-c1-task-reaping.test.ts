import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { BotTaskLedgerService } from '../../electron/modules/bot-task-ledger/service';
import { CliBotTaskExecutor } from '../../electron/modules/bot-task-runner/cli-adapter';
import { OriaCoreBotTaskExecutor } from '../../electron/modules/bot-task-runner/oria-core-adapter';
import { BotTaskRunnerService } from '../../electron/modules/bot-task-runner/service';
import type { BotTaskExecutorSink } from '../../electron/modules/bot-task-runner/types';
import { CliAgentBotService } from '../../electron/modules/cli-agent-bot/service';
import type { OriaCoreHostEvent } from '../../electron/modules/oria-engine/service-types';
import { registerOriaCoreWorktreeIpc } from '../../electron/modules/worktree/oria-core-ipc';
import { OriaCoreWorktreeTaskCoordinator } from '../../electron/modules/worktree/oria-core-task-coordinator';
import { ManagedWorktreeService } from '../../electron/modules/worktree/service';
import { WorktreeTaskGate } from '../../electron/modules/worktree/task-gate';
import {
  loadSubagentSnapshot,
  saveSubagentSnapshot,
} from '../../src/modules/oria-shell/model/oriaCoreSubagentSnapshot';
import {
  emptyOriaCoreChatProjection,
  projectOriaCoreEvent,
} from '../../src/modules/oria-shell/model/projectOriaCoreEvent';
import { closeOriaCoreSubagentActivity } from '../../src/modules/oria-shell/model/projectOriaCoreSubagentActivity';
import type { OriaCoreSubagentActivityProjection } from '../../src/modules/oria-shell/model/types';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: { sender: { id: number } }, input: unknown) => unknown>(),
  listBindings: vi.fn(),
  spawn: vi.fn(),
  spawnSync: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => '/unused' },
  ipcMain: {
    handle: (channel: string, handler: never) => mocks.handlers.set(channel, handler),
    removeHandler: (channel: string) => mocks.handlers.delete(channel),
  },
}));
vi.mock('../../electron/modules/window-registry', () => ({
  windowRegistryService: { isSessionAuthorized: () => true },
}));
vi.mock('../../electron/modules/worktree/default', () => ({
  getDefaultManagedWorktreeService: () => ({ list: mocks.listBindings }),
  getDefaultManagedWorktreeBranchPrefix: () => undefined,
}));
vi.mock('../../electron/modules/model-settings/service', () => ({
  modelSettingsService: { getRuntimeConfig: vi.fn() },
}));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const execFile = Object.assign(
    (...args: Parameters<typeof actual.execFile>) => {
      if (Array.isArray(args[1]) && args[1][0] === '--version') {
        const callback = args.at(-1) as (error: null, stdout: string, stderr: string) => void;
        callback(null, 'codex 1.0.0', '');
        return;
      }
      return actual.execFile(...args);
    },
    {
      [Symbol.for('nodejs.util.promisify.custom')]: Reflect.get(
        actual.execFile,
        Symbol.for('nodejs.util.promisify.custom')
      ),
    }
  );
  return { ...actual, execFile, spawn: mocks.spawn, spawnSync: mocks.spawnSync };
});

const tempDirs: string[] = [];
async function tempDir() {
  const root = await mkdtemp(join(tmpdir(), 'oria-c1-'));
  tempDirs.push(root);
  return root;
}

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function gitFixture() {
  const root = await tempDir();
  const git = (args: string[], cwd = root) =>
    execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Oria Test',
        GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'Oria Test',
        GIT_COMMITTER_EMAIL: 'test@example.invalid',
      },
    }).trim();
  git(['init', '-q', '-b', 'main']);
  const initial = git(['commit-tree', git(['write-tree']), '-m', 'Initial']);
  git(['update-ref', 'HEAD', initial]);
  return { root, git };
}

it.each(['main', 'HEAD'])('records %s as the worktree base', async (baseRef) => {
  const { root, git } = await gitFixture();
  if (baseRef === 'HEAD') git(['switch', '--quiet', '--detach']);
  const project = { id: 'p', path: root, isAuto: false, profile: null };
  const worktrees = new ManagedWorktreeService({ managedRoot: await tempDir() });
  const coordinator = new OriaCoreWorktreeTaskCoordinator({
    oriaCore: {
      resolveProject: async () => ({ projectId: 'p', root, profile: null, isAuto: false }),
      createManagedSession: async () => ({ publicSessionId: 'public', storedSessionId: 'stored' }),
    } as never,
    worktrees,
    journal: {
      load: async () => ({ version: 1, creations: [], removals: [] }),
      save: async () => {},
    },
    gate: new WorktreeTaskGate(),
    terminalUsage: { hasActiveTerminal: async () => false },
    pathExists: async () => true,
    createId: () => 'creation',
    createBranchSuffix: () => 'abcdefgh',
  });
  await expect(coordinator.createTask({ ownerId: 1, project })).resolves.toMatchObject({
    ok: true,
    binding: { baseRef },
  });
});

it('merges a legacy HEAD binding into the checked-out branch', async () => {
  const { root, git } = await gitFixture();
  await writeFile(join(root, 'result.txt'), 'worktree output');
  git(['add', 'result.txt']);
  const tip = git(['commit-tree', git(['write-tree']), '-p', 'HEAD', '-m', 'Task']);
  git(['update-ref', 'refs/heads/task', tip]);
  git(['reset', '--hard', 'HEAD']);
  const bindingId = 'df97a15b-e40a-4387-81c7-c219bce058af';
  mocks.listBindings.mockResolvedValue([
    { id: bindingId, repoRoot: root, branch: 'task', baseRef: 'HEAD' },
  ]);
  const unregister = registerOriaCoreWorktreeIpc({} as never);
  // The IPC merge's author comes from the test repository.
  git(['config', 'user.name', 'Oria Test']);
  git(['config', 'user.email', 'test@example.invalid']);
  try {
    const merge = mocks.handlers.get('oria-core-worktree:merge')!;
    await expect(merge({ sender: { id: 1 } }, { sessionId: 's', bindingId })).resolves.toEqual({
      ok: true,
    });
    expect(git(['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('main');
    expect(git(['show', 'HEAD:result.txt'])).toBe('worktree output');
  } finally {
    unregister();
  }
});

const taskInput = {
  botId: 'default',
  prompt: 'Do the task',
  backend: 'oriaCore' as const,
  tier: 'overnight' as const,
};
const sink = (): BotTaskExecutorSink => ({
  output: vi.fn(),
  checkpoint: vi.fn(),
  usage: vi.fn(),
  approval: vi.fn(async () => 'approved' as const),
  settled: vi.fn(),
});
function coreRuntime() {
  const events = new Set<(event: OriaCoreHostEvent) => void>();
  const emit = (type: string) => {
    for (const listener of events) {
      listener({ ownerId: 1, type, session_id: 'native-session', payload: {}, receivedAt: 1 });
    }
  };
  const service = {
    getStatus: () => ({ state: 'ready' }),
    onEvent: (listener: (event: OriaCoreHostEvent) => void) => {
      events.add(listener);
      return () => events.delete(listener);
    },
    createSession: vi.fn(async () => ({ sessionId: 'native-session' })),
    submitPrompt: vi.fn(async () => ({ accepted: true, admissionId: 'native-admission' })),
    interrupt: vi.fn(async () => {
      emit('turn.interrupted');
      return { accepted: true };
    }),
    closeSession: vi.fn(async () => {}),
  };
  const executor = new OriaCoreBotTaskExecutor({ service: service as never, ownerId: 1 });
  return { service, emit, executor, events };
}

it.each(['message.complete', 'turn.failed', 'cancel'])(
  'closes the native session once on %s',
  async (outcome) => {
    const ledger = new BotTaskLedgerService({ rootDir: await tempDir() });
    const task = await ledger.createTask(taskInput);
    const { service, emit, executor, events } = coreRuntime();
    const handle = await executor.start(task, sink());
    await vi.waitFor(() => expect(service.submitPrompt).toHaveBeenCalledTimes(1));
    if (outcome === 'cancel') await handle.cancel();
    else emit(outcome);
    await vi.waitFor(() => expect(service.closeSession).toHaveBeenCalledWith(1, 'native-session'));
    await handle.cancel();
    expect(service.closeSession).toHaveBeenCalledTimes(1);
    expect(events.size).toBe(0);
  }
);

it('closes a native session created after cancellation begins', async () => {
  const ledger = new BotTaskLedgerService({ rootDir: await tempDir() });
  const task = await ledger.createTask(taskInput);
  const { service, executor } = coreRuntime();
  let finishCreating!: (session: { sessionId: string }) => void;
  service.createSession.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishCreating = resolve;
      })
  );
  const handle = await executor.start(task, sink());
  await vi.waitFor(() => expect(service.createSession).toHaveBeenCalled());
  const stopped = handle.cancel();
  finishCreating({ sessionId: 'native-session' });
  await stopped;
  expect(service.submitPrompt).not.toHaveBeenCalled();
  expect(service.closeSession).toHaveBeenCalledExactlyOnceWith(1, 'native-session');
});

it.each(['completed', 'cancelled'])('releases the CLI owner after a %s task', async (outcome) => {
  const ledger = new BotTaskLedgerService({ rootDir: await tempDir() });
  const task = await ledger.createTask({ ...taskInput, backend: 'codex-cli' });
  const run = vi.fn<CliAgentBotService['run']>().mockResolvedValue({ ok: true, runId: 'cli-run' });
  const service = { run, cancel: vi.fn(() => ({ ok: true })), stop: vi.fn(async () => {}) };
  const executor = new CliBotTaskExecutor({ service });
  const handle = await executor.start(task, sink());
  const first = run.mock.calls[0]![1];
  if (outcome === 'completed') {
    first.send('cli-agent-bot:event', {
      type: 'done',
      engine: 'codex-cli',
      sessionKey: 'bot-task:' + task.id,
      runId: 'cli-run',
      exitCode: 0,
    });
  } else await handle.cancel();
  const nextHandle = await executor.start(task, sink());
  expect(run.mock.calls[1]![1].id).not.toBe(first.id);
  await nextHandle.cancel();
});

it('pauses a crashed overnight task with an unverifiable admission across restarts', async () => {
  const rootDir = await tempDir();
  const ledger = new BotTaskLedgerService({ rootDir });
  const admitted = await ledger.createTask({
    ...taskInput,
    metadata: { admissionId: 'native-admission' },
  });
  const legacy = await ledger.createTask(taskInput);
  await ledger.transitionTask(admitted.id, 'running');
  await ledger.transitionTask(legacy.id, 'running');
  const restarted = new BotTaskLedgerService({ rootDir });
  const report = await restarted.recoverOnStartup();
  expect(report.paused).toEqual([
    expect.objectContaining({
      id: admitted.id,
      resumeHint: expect.stringContaining('Could not verify native receipt'),
    }),
  ]);
  expect(report.resumable.map(({ id }) => id)).toEqual([legacy.id]);
  expect((await restarted.recoverOnStartup()).resumable.map(({ id }) => id)).toEqual([legacy.id]);
});

it('persists the admission returned to the live runner', async () => {
  const ledger = new BotTaskLedgerService({ rootDir: await tempDir() });
  const { executor } = coreRuntime();
  const service = new BotTaskRunnerService(ledger, { oriaCore: executor });
  const task = await service.submitAndRun(taskInput);
  try {
    await vi.waitFor(async () =>
      expect(await ledger.getTask(task.id)).toMatchObject({
        status: 'running',
        sessionId: 'native-session',
        metadata: { admissionId: 'native-admission' },
      })
    );
  } finally {
    await service.shutdownForRestart();
  }
});

it.each(['cancel', 'timeout'])(
  'signals the POSIX process group on %s without a permission lease',
  async (outcome) => {
    if (process.platform === 'win32') return;
    vi.useFakeTimers();
    const proc = Object.assign(new EventEmitter(), {
      pid: 12345,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: new PassThrough(),
      kill: vi.fn(() => true),
    });
    mocks.spawn.mockReturnValue(proc);
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const service = new CliAgentBotService();
    const sender = Object.assign(new EventEmitter(), {
      id: 1,
      send: vi.fn(),
      isDestroyed: () => false,
    });
    const result = await service.run(
      {
        engine: 'codex-cli',
        prompt: 'task',
        sessionKey: 'c1',
        maxDurationMs: 1000,
      },
      sender
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    if (outcome === 'cancel') service.cancel(result.runId, sender.id);
    else await vi.advanceTimersByTimeAsync(1000);
    // The leader can exit promptly while a descendant ignores SIGTERM.
    proc.emit('exit', null, 'SIGTERM');
    proc.emit('close', null, 'SIGTERM');
    expect(mocks.spawn.mock.lastCall?.[2]?.detached).toBe(true);
    expect(kill).toHaveBeenNthCalledWith(1, -proc.pid, 'SIGTERM');
    expect(kill).toHaveBeenNthCalledWith(2, -proc.pid, 'SIGKILL');
    expect(proc.kill).not.toHaveBeenCalled();
  }
);

it('uses taskkill for an unleased Windows CLI run', async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  try {
    const proc = Object.assign(new EventEmitter(), {
      pid: 12345,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: new PassThrough(),
      kill: vi.fn(() => true),
    });
    mocks.spawn.mockReturnValue(proc);
    mocks.spawnSync.mockReturnValue({ status: 0 });
    const service = new CliAgentBotService();
    const sender = Object.assign(new EventEmitter(), {
      id: 1,
      send: vi.fn(),
      isDestroyed: () => false,
    });
    const result = await service.run(
      { engine: 'codex-cli', prompt: 'task', sessionKey: 'c1' },
      sender
    );
    if (!result.ok) throw new Error(result.error);
    expect(service.cancel(result.runId, sender.id)).toEqual({ ok: true });
    proc.emit('exit', null, 'SIGTERM');
    proc.emit('close', null, 'SIGTERM');
    expect(mocks.spawn.mock.lastCall?.[2]?.detached).toBe(false);
    expect(mocks.spawnSync).toHaveBeenCalledWith(
      expect.stringMatching(/taskkill\.exe$/i),
      ['/PID', String(proc.pid), '/T', '/F'],
      expect.objectContaining({ windowsHide: true })
    );
    expect(proc.kill).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
});

const activity: OriaCoreSubagentActivityProjection = {
  open: [
    { id: 'active', displayName: 'Active', status: 'active' },
    { id: 'updated', displayName: 'Updated', status: 'updated' },
    { id: 'done', displayName: 'Done', status: 'done' },
  ],
  groups: [],
};
const statuses = (docs: OriaCoreSubagentActivityProjection['open']) =>
  docs.map(({ status }) => status);

it('interrupts unfinished subagents when anchoring a completed turn', () => {
  const closed = closeOriaCoreSubagentActivity(activity, 'message');
  expect(closed.open).toEqual([]);
  expect(statuses(closed.groups[0]!.items)).toEqual(['interrupted', 'interrupted', 'done']);
});

it('interrupts subagents when a turn closes without an assistant message', () => {
  const state = {
    ...emptyOriaCoreChatProjection({ state: 'ready' }),
    activeSessionId: 's',
    subagentActivity: activity,
  };
  const ended = projectOriaCoreEvent(state, {
    ownerId: 1,
    type: 'message.complete',
    session_id: 's',
    receivedAt: 2,
    payload: {},
  });
  expect(statuses(ended.subagentActivity.open)).toEqual(['interrupted', 'interrupted', 'done']);
});

it('interrupts active and background subagents on a global runtime exit', () => {
  const state = {
    ...emptyOriaCoreChatProjection({ state: 'ready' }),
    activeSessionId: 's',
    subagentActivity: activity,
  };
  const background = projectOriaCoreEvent(state, {
    ownerId: 1,
    type: 'subagent.start',
    session_id: 'other',
    receivedAt: 1,
    payload: { subagent_id: 'b' },
  });
  const crashed = projectOriaCoreEvent(background, {
    ownerId: 1,
    type: 'host.runtime-exit',
    receivedAt: 2,
    payload: {},
  });
  expect(statuses(crashed.subagentActivity.open)).toEqual(['interrupted', 'interrupted', 'done']);
  expect(crashed.liveTurnsBySession?.get('other')?.subagentActivity?.open[0]?.status).toBe(
    'interrupted'
  );
});

it('restores persisted running subagents as interrupted in both open and anchored activity', () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  saveSubagentSnapshot(
    's',
    { ...activity, groups: [{ anchorMessageId: 'm', items: activity.open }] },
    storage
  );
  const restored = loadSubagentSnapshot('s', storage)!;
  expect(statuses(restored.open)).toEqual(['interrupted', 'interrupted', 'done']);
  expect(statuses(restored.groups[0]!.items)).toEqual(['interrupted', 'interrupted', 'done']);
});
