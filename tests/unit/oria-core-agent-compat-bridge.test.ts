import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, it, expect, vi } from 'vitest';

const ipcHarness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => Promise<any>>(),
}));
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/newcc-compat-unused' },
  ipcMain: {
    handle: (channel: string, handler: (...args: any[]) => Promise<any>) =>
      ipcHarness.handlers.set(channel, handler),
    removeHandler: (channel: string) => ipcHarness.handlers.delete(channel),
  },
}));
import {
  buildAgentSendMessageCompatHandler,
  buildAgentConfigureCompatHandler,
  buildAgentGoalCompatHandlers,
  buildAgentSubTaskCompatHandlers,
  buildAgentWorkspaceCompatHandler,
  buildAgentListKernelsCompatHandler,
  buildAgentEvaluatorModelCompatHandler,
  buildAgentThreadTodoCompatHandler,
  registerAgentCompatBridgeIpc,
} from '../../electron/modules/oria-engine/agentCompatBridge';
import { createAgentApi } from '../../electron/preload-api/agent';
import type {
  GoalCompatHandlers,
  SubTaskCompatHandlers,
} from '../../electron/modules/oria-engine/agentCompatBridge';

describe('hermes-runtime → legacy agent IPC compat bridge', () => {
  describe('buildAgentSendMessageCompatHandler', () => {
    it('returns a handler that produces a valid AgentMessageResponse with hermes-mode note', async () => {
      const service = { request: vi.fn().mockResolvedValue({ status: 'ok' }) };
      const handler = buildAgentSendMessageCompatHandler(service as any);
      const response = await handler({
        sessionId: 's1',
        message: 'hello',
        mode: 'act',
        projectContext: null as any,
      });
      expect(response).toEqual({
        id: expect.stringMatching(/^oria-core-compat-/),
        role: 'assistant',
        content: expect.stringContaining('Oria'),
        createdAt: expect.any(String),
        source: 'oria-core-compat',
      });
    });

    it('invokes hermes service request for sendTurn when sessionId present', async () => {
      const service = {
        request: vi.fn().mockResolvedValue({
          messages: [{ id: 't1', role: 'assistant', content: 'hi from hermes' }],
        }),
      };
      const handler = buildAgentSendMessageCompatHandler(service as any);
      await handler({
        sessionId: 's1',
        message: 'hello',
        mode: 'plan',
      } as any);
      // We do NOT mandate the JSON-RPC method name for a stub; just that the
      // service was reached. The bridge currently falls back to the friendly
      // response when no explicit message shape is configured.
      expect(service.request).toHaveBeenCalled();
    });
  });

  describe('buildAgentConfigureCompatHandler', () => {
    it('returns configured:true with hermes catalog reason when called', async () => {
      const service = { request: vi.fn().mockResolvedValue({ ok: true }) };
      const handler = buildAgentConfigureCompatHandler(service as any);
      const result = await handler({
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4',
        apiKey: 'sk-test',
      });
      expect(result.configured).toBe(true);
      expect(result.reason).toContain('Oria');
    });
  });

  // ============================================================
  // TDD RED-1: Goal state machine + token budget (legacy-unique D)
  // ============================================================
  describe('buildAgentGoalCompatHandlers — Goal/tokenBudget state machine', () => {
    type Status = 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete';
    function build(): GoalCompatHandlers {
      return buildAgentGoalCompatHandlers();
    }

    it('returns empty goal before any set', async () => {
      const h = build();
      const got = await h.get('sess-1');
      expect(got).toEqual(null);
    });

    it('set() stores and get returns the complete stored Goal shape (w/ defaults)', async () => {
      const h = build();
      const set = await h.set('sess-1', {
        objective: 'Migrate legacy stack to hermes',
        tokenBudget: 500_000,
      });
      expect(set.status).toBe<Status>('active');
      expect(set.objective).toBe('Migrate legacy stack to hermes');
      expect(set.tokenBudget).toBe(500_000);
      expect(set.tokensUsed).toBe(0);
      expect(set.authority).toBe('oriaCore');
      const got = await h.get('sess-1');
      expect(got?.status).toBe<Status>('active');
      expect(got?.objective).toContain('Migrate');
    });

    it('enforces strict status enum and transitions budgetLimited when tokensUsed >= budget', async () => {
      const h = build();
      // explicit status passed in
      const s = await h.set('sess-2', {
        objective: 'x',
        status: 'blocked' as Status,
        tokenBudget: 1000,
      });
      expect(s.status).toBe<Status>('blocked');
      // now "consume" budget: set with tokensUsed >= budget → auto promote to budgetLimited
      const over = await h.set('sess-2', {
        objective: 'x',
        status: 'active' as Status,
        tokenBudget: 1000,
        tokensUsed: 1200,
      });
      expect(over.status).toBe<Status>('budgetLimited');
      expect(over.tokensUsed).toBe(1200);
    });

    it('clear() wipes and returns true; subsequent get returns null', async () => {
      const h = build();
      await h.set('sess-3', { objective: 'temp' });
      const cleared = await h.clear('sess-3');
      expect(cleared).toBe(true);
      expect(await h.get('sess-3')).toEqual(null);
      // clearing non-existent is idempotent true
      expect(await h.clear('no-such')).toBe(true);
    });

    it('rejects invalid status enum with meaningful error (Zod-level validation parity)', async () => {
      const h = build();
      await expect(
        h.set('sess-bad', {
          objective: 'bad',
          status: 'does-not-exist' as Status,
        })
      ).rejects.toThrow(/status/i);
    });
  });

  // ============================================================
  // TDD RED-2: SubAgent + Team fan-out (legacy-unique F)
  // ============================================================
  describe('buildAgentSubTaskCompatHandlers — SubTask lifecycle + Team fan-out', () => {
    function build(): SubTaskCompatHandlers {
      return buildAgentSubTaskCompatHandlers();
    }

    it('getSessionSubTasks / getActiveSubTasks return empty, well-typed list before any create', async () => {
      const h = build();
      const list1 = await h.getSessionSubTasks('s-0');
      expect(list1).toEqual(expect.any(Array));
      expect(list1).toHaveLength(0);
      const list2 = await h.getActiveSubTasks();
      expect(Array.isArray(list2)).toBe(true);
      expect(list2).toHaveLength(0);
    });

    it('create returns taskId + status=pending; get returns it; start→running; cancel→cancelled', async () => {
      const h = build();
      const created = await h.createSubTask({
        sessionId: 's-1',
        title: 'Write adapter',
        description: 'port goal state to hermes',
        owner: 'avery',
        parentId: null,
      });
      expect(typeof created.taskId).toBe('string');
      expect(created.status).toBe('pending');
      const _list = await h.getSubTasks('p1'); // parent key independent
      // by-session lookup should find it
      const bySess = await h.getSessionSubTasks('s-1');
      expect(bySess[0].taskId).toBe(created.taskId);
      const started = await h.startSubTask(created.taskId);
      expect(started.status).toBe('running');
      const cancelled = await h.cancelSubTask(created.taskId);
      expect(cancelled.status).toBe('cancelled');
      const active = await h.getActiveSubTasks();
      expect(active.find((t) => t.taskId === created.taskId)).toBeUndefined(); // cancelled = not active
    });

    it('teamFanOut dispatches N tasks and returns summaries; teamStatus returns fan-out aggregate', async () => {
      const h = build();
      const fan = await h.teamFanOut({
        sessionId: 's-2',
        title: 'Review sprint backlog',
        items: [
          { role: 'designer', brief: 'UX audit' },
          { role: 'engineer', brief: 'estimate points' },
          { role: 'pm', brief: 'prioritise' },
        ],
      });
      expect(fan.fanOutId).toMatch(/^fan-/);
      expect(fan.items).toHaveLength(3);
      fan.items.forEach((it) => {
        expect(it.taskId).toBeTruthy();
        expect(it.status).toBe('pending');
        expect(typeof it.role).toBe('string');
      });
      const status = await h.teamStatus(fan.fanOutId);
      expect(status.fanOutId).toBe(fan.fanOutId);
      expect(status.phase).toBe('running'); // fan-out lives until all done
      expect(status.aggregates.total).toBe(3);
      expect(status.aggregates.pending).toBe(3);
    });

    it('starting / cancelling inside team adjusts aggregates; teamStatus becomes idle for unknown id', async () => {
      const h = build();
      const fan = await h.teamFanOut({
        sessionId: 's-3',
        title: 't',
        items: [
          { role: 'a', brief: '1' },
          { role: 'b', brief: '2' },
        ],
      });
      const [a, b] = fan.items;
      await h.startSubTask(a.taskId);
      await h.cancelSubTask(b.taskId);
      const st = await h.teamStatus(fan.fanOutId);
      expect(st.aggregates.running).toBe(1);
      expect(st.aggregates.cancelled).toBe(1);
      expect(st.aggregates.total).toBe(2);
      // unknown id → idle phase with zeroes
      const idle = await h.teamStatus('fan-nonexistent');
      expect(idle.phase).toBe('idle');
      expect(idle.aggregates.total).toBe(0);
    });
  });

  // ============================================================
  // TDD RED-3: Adviser ecosystem + WorkspaceMode + listKernels
  // ============================================================

  describe('buildAgentWorkspaceCompatHandler / listKernels — WorkspaceMode tier (C) + multi-kernel (A)', () => {
    it('workspace mode defaults to guided; set/get for known enum values persists', async () => {
      const getSet = buildAgentWorkspaceCompatHandler();
      expect(await getSet.get()).toBe('guided');
      const strict = await getSet.set('strict');
      expect(strict.mode).toBe('strict');
      expect(strict.authority).toBe('oriaCore');
      expect(await getSet.get()).toBe('strict');
      const auto = await getSet.set('autonomous-sandbox');
      expect(auto.mode).toBe('autonomous-sandbox');
      // invalid mode → rejects
      await expect(getSet.set('does-not-exist' as any)).rejects.toThrow(/workspaceMode|mode/i);
    });

    it('listKernels returns the hermes gateway as the only kernel with health+identity fields', async () => {
      const handler = buildAgentListKernelsCompatHandler({
        version: '0.20.5',
        commit: 'fcbd1076',
      } as any);
      const kernels = await handler();
      expect(Array.isArray(kernels)).toBe(true);
      expect(kernels).toHaveLength(1);
      const k = kernels[0];
      expect(k.id).toBe('oria-core-gateway');
      expect(k.type).toBe('oriaCore');
      expect(k.status).toBe('ready');
      expect(k.version).toBe('0.20.5');
      expect(k.commit).toBe('fcbd1076');
      expect(k.health).toBeTruthy();
      expect(k.health.diagnosticsAvailable).toBe(true);
    });
  });
});

describe('compat bridge contract regressions', () => {
  const disposers: Array<() => void> = [];
  const tempDirs: string[] = [];
  afterEach(async () => {
    disposers.splice(0).forEach((dispose) => dispose());
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('forwards the real IPC sender separately from renderer-controlled input', async () => {
    const request = vi.fn(async () => ({ messages: [{ role: 'assistant', content: 'sent' }] }));
    disposers.push(registerAgentCompatBridgeIpc({ request }));
    await ipcHarness.handlers.get('agent:send-message')!(
      { sender: { id: 42 } },
      { sessionId: 's1', message: 'hello', ownerId: 99 }
    );
    expect(request).toHaveBeenCalledWith(
      {
        method: 'turn.send',
        params: { session_id: 's1', message: 'hello', mode: 'act' },
      },
      42
    );
  });

  it('persists provider/model objects across recreated evaluator handlers and acknowledges saves', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'newcc-evaluator-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'nested', 'evaluator.json');
    const handler = buildAgentEvaluatorModelCompatHandler(file);
    const result = await handler.set({ providerId: 'anthropic', modelId: 'claude-small' });
    expect(result).toMatchObject({ ok: true, providerId: 'anthropic', modelId: 'claude-small' });
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
      providerId: 'anthropic',
      modelId: 'claude-small',
    });
    expect(await buildAgentEvaluatorModelCompatHandler(file).get()).toEqual(
      expect.objectContaining({
        providerId: 'anthropic',
        modelId: 'claude-small',
        updatedAt: result.updatedAt,
      })
    );
  });

  it('accepts the string model ID and empty default used by permission settings', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'newcc-evaluator-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'evaluator.json');
    const handler = buildAgentEvaluatorModelCompatHandler(file);
    expect(await handler.get()).toMatchObject({ modelId: '' });
    expect(await handler.set('gpt-small')).toMatchObject({
      ok: true,
      providerId: '',
      modelId: 'gpt-small',
    });
    expect(await buildAgentEvaluatorModelCompatHandler(file).get()).toMatchObject({
      modelId: 'gpt-small',
    });
    expect(await handler.set('')).toMatchObject({ ok: true, modelId: '' });
    expect(await buildAgentEvaluatorModelCompatHandler(file).get()).toMatchObject({ modelId: '' });
  });

  it('rejects invalid evaluator selections without overwriting the persisted choice', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'newcc-evaluator-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'evaluator.json');
    const handler = buildAgentEvaluatorModelCompatHandler(file);
    await handler.set({ providerId: 'openai', modelId: 'gpt-small' });
    await expect(handler.set({ providerId: 'openai' } as any)).rejects.toThrow(/evaluator/i);
    await expect(handler.set({ providerId: 42, modelId: 'other' } as any)).rejects.toThrow(
      /evaluator/i
    );
    expect(await buildAgentEvaluatorModelCompatHandler(file).get()).toMatchObject({
      providerId: 'openai',
      modelId: 'gpt-small',
    });
  });

  it.each(['agent:cancel', 'agent:steer-active-run', 'agent:resume-active-run'])(
    'reports unavailable for %s when its runtime method is absent',
    async (channel) => {
      disposers.push(registerAgentCompatBridgeIpc({ request: async () => undefined }));
      expect(await ipcHarness.handlers.get(channel)!({}, 's1', 'guidance')).toEqual({
        ok: false,
        error: 'unavailable',
      });
    }
  );

  it('invokes wired cancellation, steering and resume methods and reports success', async () => {
    const cancelAllActivePrompts = vi.fn(async () => undefined);
    const continueTurn = vi.fn(async () => undefined);
    disposers.push(
      registerAgentCompatBridgeIpc({
        request: async () => undefined,
        cancelAllActivePrompts,
        continueTurn,
      })
    );
    expect(await ipcHarness.handlers.get('agent:cancel')!({}, 's1')).toMatchObject({
      ok: true,
      cancelled: true,
    });
    expect(
      await ipcHarness.handlers.get('agent:steer-active-run')!({}, 's1', 'focus')
    ).toMatchObject({ ok: true, steered: true });
    expect(await ipcHarness.handlers.get('agent:resume-active-run')!({}, 's1', '')).toMatchObject({
      ok: true,
      resumed: true,
    });
    expect(cancelAllActivePrompts).toHaveBeenCalledOnce();
    expect(continueTurn.mock.calls).toEqual([
      ['s1', { prompt: '[steer] focus' }],
      ['s1', { prompt: '[resume]' }],
    ]);
  });

  it('roundtrips structured todos and the preload list envelope without losing status', async () => {
    const handler = buildAgentThreadTodoCompatHandler();
    expect(await handler.get('s1')).toEqual({ items: [], updatedAt: '' });
    const items = [
      { id: 't1', content: 'Write adapter', status: 'in_progress' as const },
      { id: 't2', content: 'Review adapter', status: 'pending' as const },
      { id: 't3', content: 'Trace contract', status: 'completed' as const },
    ];
    const saved = await handler.replace('s1', items);
    expect(saved).toEqual({ items, updatedAt: expect.any(String) });
    expect(Number.isNaN(Date.parse(saved.updatedAt))).toBe(false);
    expect(await handler.get('s1')).toEqual(saved);
    expect(await handler.get('s2')).toEqual({ items: [], updatedAt: '' });
  });

  it('roundtrips the structured todo envelope through the exposed preload methods', async () => {
    disposers.push(registerAgentCompatBridgeIpc({ request: async () => undefined }));
    const api = createAgentApi({
      invoke: async (channel: string, ...args: unknown[]) =>
        ipcHarness.handlers.get(channel)!({ sender: { id: 42 } }, ...args),
    } as never);
    const items = [{ id: 'todo-1', content: 'Review result', status: 'completed' as const }];
    const saved = await api.replaceThreadTodos('thread-1', items);
    expect(saved).toEqual({ items, updatedAt: expect.any(String) });
    expect(await api.getThreadTodos('thread-1')).toEqual(saved);
  });

  it('rejects malformed todo objects instead of silently losing the list', async () => {
    const handler = buildAgentThreadTodoCompatHandler();
    await expect(
      handler.replace('s1', [{ id: 't1', content: 'task', status: 'wrong' }] as any)
    ).rejects.toThrow(/todo/i);
    expect(await handler.get('s1')).toEqual({ items: [], updatedAt: '' });
  });
});
