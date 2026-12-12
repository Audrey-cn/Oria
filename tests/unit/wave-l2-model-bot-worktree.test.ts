import '@testing-library/jest-dom/vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import type { IpcRenderer } from 'electron';
import { createElement, Fragment } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotTaskLedgerService } from '../../electron/modules/bot-task-ledger';
import { BotTaskRunnerService } from '../../electron/modules/bot-task-runner/service';
import { parseOriaCoreModelCatalogPayload } from '../../electron/modules/oria-engine/protocol';
import { modelCatalog } from '../../electron/modules/oria-engine/service-parsers';
import { createBotTaskLedgerApi } from '../../electron/preload-api/bot-task-ledger';
import type { ChatSession, ProjectItem } from '../../src/entities/session';
import { BotTaskQueuePanel } from '../../src/modules/bot-shell/components/BotTaskInboxDrawer';
import { useBotShellMode } from '../../src/modules/bot-shell/hooks/useBotShellMode';
import type { BotTasksController } from '../../src/modules/bot-shell/hooks/useBotTasks';
import { writeEntityDrawerTab } from '../../src/modules/bot-shell/model/botPanelState';
import { useOriaCoreShellModelSelection } from '../../src/modules/oria-shell/hooks/useOriaCoreShellModelSelection';
import { useOriaCoreThreadHeader } from '../../src/modules/oria-shell/hooks/useOriaCoreThreadHeader';
import { projectOriaCoreModelCatalog } from '../../src/modules/oria-shell/model/oriaCoreModelCatalog';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('session Fast catalog', () => {
  it.each([true, false])('preserves the gateway session_fast value %s', (fast) => {
    const payload = parseOriaCoreModelCatalogPayload({
      profile: null,
      provider: '',
      model: '',
      providers: [],
      session_reasoning_effort: 'high',
    });
    expect(
      projectOriaCoreModelCatalog(modelCatalog({ ...payload, session_fast: fast }))
    ).toMatchObject({ sessionFast: fast, sessionReasoningEffort: 'high' });
  });

  it('rehydrates Fast on reload and waits for the new catalog on a same-profile switch', async () => {
    const baseCatalog = {
      profile: null,
      current: null,
      sessionCurrent: null,
      deferred: null,
      providers: [],
      refreshedAt: '2026-12-01T00:00:00.000Z',
    };
    let resolveNext!: (catalog: typeof baseCatalog & { sessionFast: boolean }) => void;
    const nextCatalog = new Promise<typeof baseCatalog & { sessionFast: boolean }>((resolve) => {
      resolveNext = resolve;
    });
    const listModelOptions = vi.fn(({ sessionId }: { sessionId?: string }) =>
      sessionId === 'slow-thread'
        ? nextCatalog
        : Promise.resolve({ ...baseCatalog, sessionFast: true })
    );
    vi.stubGlobal('electronAPI', { oriaCore: { listModelOptions } });
    const { result, rerender } = renderHook(
      ({ id }) => {
        const args = [
          { id, oriaCoreProfile: null },
          false,
          null,
          { current: { draft: null } },
          { profiles: [], loading: false },
        ] as unknown as Parameters<typeof useOriaCoreShellModelSelection>;
        return useOriaCoreShellModelSelection(...args);
      },
      { initialProps: { id: 'fast-thread' } }
    );
    await waitFor(() => expect(result.current.composerCapabilitySelection.fast).toBe(true));

    rerender({ id: 'slow-thread' });
    expect(result.current.composerModelController.catalog?.sessionFast).toBe(true);
    expect(result.current.composerCapabilitySelection.fast).toBe(false);
    await act(async () => resolveNext({ ...baseCatalog, sessionFast: false }));

    rerender({ id: 'fast-thread' });
    await waitFor(() => expect(result.current.composerCapabilitySelection.fast).toBe(true));
  });
});

describe('manual bot task retry', () => {
  async function withRunner(
    run: (ledger: BotTaskLedgerService, runner: BotTaskRunnerService) => Promise<void>
  ) {
    const rootDir = await mkdtemp(join(tmpdir(), 'oria-manual-bot-retry-'));
    const ledger = new BotTaskLedgerService({ rootDir });
    const runner = new BotTaskRunnerService(ledger, {
      oriaCore: {
        mode: 'oriaCore',
        start: async () => ({ cancel: async () => {} }),
        resume: async () => null,
      },
    });
    try {
      await runner.start();
      await run(ledger, runner);
    } finally {
      try {
        await runner.shutdownForRestart();
      } finally {
        ledger.dispose();
        await rm(rootDir, { recursive: true, force: true });
      }
    }
  }

  const input = {
    botId: 'reviewer',
    groupId: 'release-room',
    backend: 'oriaCore',
    prompt: 'Review the release notes',
    cwd: '/tmp/release',
    metadata: { permissionMode: 'read-only' },
  } as const;

  it.each(['failed', 'cancelled'] as const)(
    'submits a fresh execution of a %s task and deduplicates simultaneous requests',
    async (status) => {
      await withRunner(async (ledger, runner) => {
        const original = await ledger.createTask(input);
        await ledger.transitionTask(original.id, status);

        const [first, second] = await Promise.all([
          runner.retryTask(original.id),
          runner.retryTask(original.id),
        ]);

        expect(first).toMatchObject({
          ok: true,
          task: { ...input, status: 'running', retryCount: 0, approvals: [] },
        });
        expect(first.task.id).not.toBe(original.id);
        expect(second.task.id).toBe(first.task.id);
        expect(await ledger.getTask(original.id)).toMatchObject({ status });
        expect(await ledger.listTasks()).toHaveLength(2);
      });
    }
  );

  it('rejects retrying a running task with a typed transition error', async () => {
    await withRunner(async (ledger, runner) => {
      const task = await runner.submitAndRun(input);
      expect(task.status).toBe('running');
      await expect(runner.retryTask(task.id)).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
      expect(await ledger.listTasks()).toHaveLength(1);
    });
  });

  it('shows retry progress and an error on the task card, then refreshes after success', async () => {
    await withRunner(async (ledger, runner) => {
      const original = await ledger.createTask(input);
      const failed = await ledger.transitionTask(original.id, 'failed');
      let rejectRetry!: (error: Error) => void;
      const failedRequest = new Promise<never>((_resolve, reject) => {
        rejectRetry = reject;
      });
      const invoke = vi
        .fn()
        .mockReturnValueOnce(failedRequest)
        .mockImplementation((_channel, taskId: string) => runner.retryTask(taskId));
      vi.stubGlobal('electronAPI', {
        botTaskLedger: createBotTaskLedgerApi({ invoke } as unknown as IpcRenderer),
      });
      const refresh = vi.fn().mockResolvedValue(undefined);
      const controller = { tasks: [failed], refresh } as unknown as BotTasksController;
      render(createElement(BotTaskQueuePanel, { controller, language: 'en' }));

      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(screen.getByRole('button', { name: 'Retrying…' })).toBeDisabled();
      await act(async () => rejectRetry(new Error('The task service is unavailable.')));
      expect(screen.getByRole('alert')).toHaveTextContent('The task service is unavailable.');

      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
      expect(invoke).toHaveBeenLastCalledWith('bot-task-runner:retry-task', failed.id);
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });
});

it('hands a Bot Tasks target from Workbench to the Bot surface and consumes it once', () => {
  const { result } = renderHook(() => useBotShellMode('en'));
  const target = { botId: 'reviewer', groupId: 'release-room', drawerTab: 'tasks' } as const;

  act(() => result.current.openBotTarget(target));
  expect(result.current.isBotsMode).toBe(true);
  expect(result.current.pendingBotTarget).toEqual(target);

  act(() => result.current.consumeBotTarget());
  expect(result.current.pendingBotTarget).toBeNull();
  expect(result.current.isBotsMode).toBe(true);

  const directTarget = { botId: 'reviewer', drawerTab: 'tasks' } as const;
  act(() => result.current.switchToBots(directTarget));
  expect(result.current.pendingBotTarget).toEqual(directTarget);
});

it('selects the target Bot and opens Tasks over its saved drawer tab', async () => {
  await import('../../src/modules/bot-shell/components/BotShell');
  vi.stubGlobal('electronAPI', {
    oriaCore: {
      listProfiles: async () => ['reviewer'],
      getProfileCatalog: async () => ({
        activeProfile: null,
        profiles: [{ profile: 'reviewer', name: 'Release Reviewer' }],
      }),
      listSessions: async () => [],
    },
  });
  writeEntityDrawerTab('bot:profile:reviewer', 'settings');
  function Workbench() {
    const { botsSurface, openBotTarget } = useBotShellMode('en');
    return createElement(
      Fragment,
      null,
      createElement(
        'button',
        { onClick: () => openBotTarget({ botId: 'reviewer', drawerTab: 'tasks' }) },
        'Open review tasks'
      ),
      botsSurface
    );
  }

  render(createElement(Workbench));
  fireEvent.click(screen.getByRole('button', { name: 'Open review tasks' }));
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Select Bot Release Reviewer' })).toHaveAttribute(
      'aria-current',
      'true'
    );
    expect(screen.getByRole('tab', { name: 'Activity' })).toHaveAttribute('aria-selected', 'true');
  });
});

it('creates a managed worktree from the thread menu', () => {
  const date = new Date('2026-08-01T00:00:00.000Z');
  const project: ProjectItem = {
    id: 'project',
    name: 'Release',
    rootPath: '/tmp/release',
    description: '',
    createdAt: date,
    updatedAt: date,
  };
  const session: ChatSession = {
    id: 'thread',
    title: 'Release notes',
    description: '',
    updatedAt: date,
    messages: [],
    mode: 'act',
    workspaceKind: 'project',
    projectId: project.id,
  };
  const createTask = vi.fn().mockResolvedValue(true);
  const options = {
    chat: {},
    projection: { activeSessionId: session.id },
    sessions: [session],
    activeSession: session,
    settings: { language: 'en' },
    projects: [project],
    taskStatusBySessionId: {},
    managedWorktrees: { createTask },
    startNewConversationDraft: vi.fn(),
  } as unknown as Parameters<typeof useOriaCoreThreadHeader>[0];
  const { result } = renderHook(() => useOriaCoreThreadHeader(options));
  const item = result.current.threadTitleMenuGroups
    .flatMap((group) => group.items)
    .find((entry) => entry.id === 'new-chat-in-worktree');

  expect(item?.onSelect).toBeDefined();
  act(() => item?.onSelect?.());
  expect(createTask).toHaveBeenCalledExactlyOnceWith(project);
});
