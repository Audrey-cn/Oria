import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseBotInteractiveCards } from '../../src/modules/bot-shell/model/botInteractiveCards';
import { resetBotRuntimePersistence } from '../../src/modules/bot-shell/model/botRuntimePersistence';
import { useBotShell } from '../../src/modules/bot-shell/hooks/useBotShell';
import type { BotHostEvent, BotSession } from '../../src/modules/bot-shell/model/types';

const session = (sessionId: string, profile: string): BotSession =>
  ({
    sessionId,
    profile,
    title: profile,
    updatedAt: '2026-11-28T00:00:00Z',
    workspaceKind: 'projectless',
    parentSessionId: null,
    pinned: false,
    source: 'desktop',
    archived: false,
    semanticArchive: null,
  }) as BotSession;
const pending = (approvalId: string) => ({
  approvalId,
  command: `run ${approvalId}`,
  description: `Confirm ${approvalId}`,
  choices: ['once', 'deny'] as Array<'once' | 'deny'>,
  createdAt: 10,
  expiresAt: 9999999999,
  status: 'pending' as const,
  toolName: 'terminal',
});
function setup(listApprovals = vi.fn(async (_id: string) => [] as ReturnType<typeof pending>[])) {
  const listeners = new Set<(event: BotHostEvent) => void>();
  const onEvent = vi.fn((listener: (event: BotHostEvent) => void) => {
    listeners.add(listener);
    return vi.fn(() => listeners.delete(listener));
  });
  const api = {
    listProfiles: vi.fn(async () => ['alpha', 'beta']),
    getProfileCatalog: vi.fn(async () => ({
      activeProfile: 'alpha',
      profiles: [
        { profile: 'alpha', name: 'Alpha' },
        { profile: 'beta', name: 'Beta' },
      ],
    })),
    listSessions: vi.fn(async () => [session('a', 'alpha'), session('b', 'beta')]),
    activateSession: vi.fn(async () => ({})),
    getHistory: vi.fn(async () => []),
    onEvent,
    listApprovals,
    createProfile: vi.fn(async () => ({ profile: 'actual-profile', name: 'Actual' })),
  };
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { oriaCore: api, oriaCoreRuntime: api },
  });
  return {
    api,
    listeners,
    emit(type: string, payload: unknown, sessionId: string | null = 'a') {
      act(() =>
        listeners.forEach((listener) =>
          listener({
            type,
            payload,
            session_id: sessionId ?? undefined,
            ownerId: 1,
            receivedAt: Date.now(),
          })
        )
      );
    },
  };
}
afterEach(() => {
  cleanup();
  resetBotRuntimePersistence();
  localStorage.clear();
  // useBotShell persists the selected card in sessionStorage; clear it so each test mounts fresh.
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe('interactive fenced drafts', () => {
  it('projects closed validated drafts and preserves surrounding markdown exactly', () => {
    expect(
      parseBotInteractiveCards(
        'Before\n```newcc-bot-draft\n{"displayName":"Research","soul":"Read carefully"}\n```\nAfter\n```newcc-group-draft\n{"name":"Team","members":["alpha"],"routing":"lead","lead":"alpha"}\n```'
      )
    ).toEqual([
      { type: 'text', text: 'Before\n' },
      { type: 'bot-draft', draft: { displayName: 'Research', soul: 'Read carefully' } },
      { type: 'text', text: '\nAfter\n' },
      {
        type: 'group-draft',
        draft: { name: 'Team', members: ['alpha'], routing: 'lead', lead: 'alpha' },
      },
    ]);
  });
  it('allows empty editable objects only in explicitly named New CC fences', () => {
    expect(parseBotInteractiveCards('```newcc-bot-draft\n{}\n```')).toEqual([
      { type: 'bot-draft', draft: {} },
    ]);
    const example = '```bot-draft\n{"name":"Ordinary code"}\n```';
    expect(parseBotInteractiveCards(example)).toEqual([{ type: 'text', text: example }]);
  });
  it.each([
    '```newcc-bot-draft\n{"name":"Still streaming"}',
    '```newcc-bot-draft\n{broken}\n```',
    '```newcc-bot-draft\n{"name":123}\n```',
    '```newcc-group-draft\n{"members":[1]}\n```',
    '```newcc-group-draft\n{"routing":"random"}\n```',
    '```newcc-bot-draft\n["not an object"]\n```',
    '````markdown\n```newcc-bot-draft\n{"name":"Example"}\n```\n````',
    '~~~markdown\n```newcc-bot-draft\n{"name":"Example"}\n```\n~~~',
  ])('keeps invalid, incomplete, or enclosed markdown intact: %s', (markdown) => {
    expect(parseBotInteractiveCards(markdown)).toEqual([{ type: 'text', text: markdown }]);
  });
});

describe('Bot runtime projection', () => {
  it('waits for session activation before hydrating approval ownership', async () => {
    const host = setup(vi.fn(async () => [pending('after-activation')]));
    let finish!: () => void;
    host.api.activateSession.mockImplementationOnce(
      () =>
        new Promise<Record<string, never>>((resolve) => {
          finish = () => resolve({});
        })
    );
    const { result } = renderHook(() => useBotShell());
    await waitFor(() => expect(host.api.activateSession).toHaveBeenCalledOnce());
    expect(host.api.listApprovals).not.toHaveBeenCalled();
    await act(async () => finish());
    await waitFor(() => expect(result.current.pendingApprovals?.[0]?.id).toBe('after-activation'));
    expect(result.current.pendingApprovals?.[0]?.summary).toContain('run after-activation');
  });

  it('hydrates exact approvals and isolates wire events by the envelope session', async () => {
    const host = setup(
      vi.fn(async (id: string) =>
        id === 'a' ? [pending('first'), pending('second')] : [pending('beta')]
      )
    );
    const { result, unmount } = renderHook(() => useBotShell());
    await waitFor(() =>
      expect(result.current.pendingApprovals?.map((item) => item.id)).toEqual(['first', 'second'])
    );
    expect(result.current.pendingApprovals?.[0]?.summary).toContain('run first');
    host.emit('approval.resolved', { approval_id: 'unrelated' });
    expect(result.current.pendingApprovals).toHaveLength(2);
    host.emit('approval.resolved', { approval_id: 'second', status: 'denied' });
    expect(result.current.pendingApprovals?.map((item) => item.id)).toEqual(['first']);
    host.emit('approval.request', { approval_id: 'wrong', session_id: 'b', command: 'wrong' });
    host.emit('approval.request', { approval_id: 'global', command: 'global' }, null);
    host.emit('approval.request', { approval_id: 'new', command: 'new', tool_name: 'terminal' });
    expect(result.current.pendingApprovals?.map((item) => item.id)).toEqual(['first', 'new']);
    act(() => result.current.selectProfile('beta'));
    await waitFor(() =>
      expect(result.current.pendingApprovals?.map((item) => item.id)).toEqual(['beta'])
    );
    host.emit('approval.resolved', { approval_id: 'beta' }, 'a');
    expect(result.current.pendingApprovals).toHaveLength(1);
    act(() => result.current.resolveApproval?.('beta'));
    expect(result.current.pendingApprovals).toEqual([]);
    unmount();
    // Persistent background listener stays attached across mode switches until reset.
    expect(host.listeners.size).toBe(1);
    resetBotRuntimePersistence();
    expect(host.listeners.size).toBe(0);
  });
  it('merges approval hydration without resurrecting resolved requests or dropping live requests', async () => {
    let finish!: (items: ReturnType<typeof pending>[]) => void;
    const host = setup(
      vi.fn(
        () =>
          new Promise<ReturnType<typeof pending>[]>((resolve) => {
            finish = resolve;
          })
      )
    );
    const { result } = renderHook(() => useBotShell());
    await waitFor(() => expect(host.api.listApprovals).toHaveBeenCalledWith('a'));
    host.emit('approval.resolved', { approval_id: 'old' });
    host.emit('approval.request', { approval_id: 'live', command: 'live' });
    await act(async () => finish([pending('old'), pending('snapshot')]));
    expect(result.current.pendingApprovals?.map((item) => item.id)).toEqual(['snapshot', 'live']);
  });
  it('ignores hydration that finishes after changing sessions or unmounting', async () => {
    let finish!: (items: ReturnType<typeof pending>[]) => void;
    const host = setup(
      vi.fn((id: string) =>
        id === 'a'
          ? new Promise<ReturnType<typeof pending>[]>((resolve) => {
              finish = resolve;
            })
          : Promise.resolve([pending('b-only')])
      )
    );
    const { result, unmount } = renderHook(() => useBotShell());
    await waitFor(() => expect(host.api.listApprovals).toHaveBeenCalledWith('a'));
    act(() => result.current.selectProfile('beta'));
    await waitFor(() => expect(result.current.pendingApprovals?.[0]?.id).toBe('b-only'));
    await act(async () => finish([pending('stale')]));
    expect(result.current.pendingApprovals?.map((item) => item.id)).toEqual(['b-only']);
    unmount();
  });
  it('refreshes canonical approval snapshots for the emitting session without reviving settled IDs', async () => {
    const host = setup(
      vi.fn(async (id: string) => (id === 'a' ? [pending('settled')] : [pending('b-only')]))
    );
    const { result } = renderHook(() => useBotShell());
    await waitFor(() => expect(result.current.pendingApprovals?.[0]?.id).toBe('settled'));
    act(() => result.current.resolveApproval?.('settled'));
    await act(async () =>
      host.emit('approval.snapshot.changed', { prompt_id: 'canonical-private' })
    );
    await waitFor(() => expect(host.api.listApprovals).toHaveBeenCalledTimes(2));
    expect(result.current.pendingApprovals).toEqual([]);
    await act(async () =>
      host.emit('approval.snapshot.changed', { prompt_id: 'other-private' }, 'b')
    );
    await waitFor(() => expect(host.api.listApprovals).toHaveBeenLastCalledWith('b'));
    expect(result.current.pendingApprovals).toEqual([]);
  });
  it('keeps the latest canonical approval snapshot when requests finish out of order', async () => {
    const pendingSnapshots: Array<(items: ReturnType<typeof pending>[]) => void> = [];
    const host = setup(
      vi.fn(
        () => new Promise<ReturnType<typeof pending>[]>((resolve) => pendingSnapshots.push(resolve))
      )
    );
    const { result } = renderHook(() => useBotShell());
    await waitFor(() => expect(pendingSnapshots).toHaveLength(1));
    host.emit('approval.snapshot.changed', { prompt_id: 'newer' });
    expect(pendingSnapshots).toHaveLength(2);
    await act(async () => pendingSnapshots[1]([pending('newest')]));
    await act(async () => pendingSnapshots[0]([pending('outdated')]));
    expect(result.current.pendingApprovals?.map((item) => item.id)).toEqual(['newest']);
  });
  it('keeps sibling subagents distinct inside their batch and preserves a completed child after a late dispatch acknowledgement', async () => {
    const host = setup();
    const { result } = renderHook(() => useBotShell());
    await waitFor(() => expect(result.current.activeSessionId).toBe('a'));
    host.emit('subagent.start', {
      subagent_id: 'one',
      delegation_id: 'batch',
      task_count: 2,
      goal: 'First',
    });
    host.emit('subagent.start', {
      subagent_id: 'two',
      delegation_id: 'batch',
      task_count: 2,
      goal: 'Second',
    });
    host.emit('subagent.complete', {
      subagent_id: 'two',
      delegation_id: 'batch',
      status: 'completed',
      summary: 'Second output',
    });
    expect(result.current.taskRecoveries).toHaveLength(1);
    expect(result.current.taskRecoveries?.[0]).toMatchObject({
      status: 'running',
      totalCount: 2,
      items: [
        { id: 'one', title: 'First', status: 'running' },
        { id: 'two', title: 'Second', status: 'recovered', result: 'Second output' },
      ],
    });
    host.emit('tool.start', {
      tool_id: 'delegate',
      name: 'delegate_task',
      args: { target: 'reviewer' },
    });
    host.emit('subagent.start', {
      subagent_id: 'single',
      delegation_id: 'delegate-batch',
      task_count: 1,
      goal: 'Review',
    });
    host.emit('subagent.complete', {
      subagent_id: 'single',
      delegation_id: 'delegate-batch',
      status: 'completed',
      summary: 'Done',
    });
    host.emit('tool.complete', {
      tool_id: 'delegate',
      name: 'delegate_task',
      result: { status: 'dispatched', delegation_id: 'delegate-batch' },
    });
    expect(result.current.taskRecoveries).toHaveLength(2);
    expect(result.current.taskRecoveries?.find((item) => item.id === 'delegate')).toMatchObject({
      status: 'recovered',
      totalCount: 1,
      result: 'Done',
      items: [{ id: 'single', status: 'recovered', result: 'Done' }],
    });
    await act(async () => {});
  });
  it('projects errors returned inside delegate results as failed recovery', async () => {
    const host = setup();
    const { result } = renderHook(() => useBotShell());
    await waitFor(() => expect(result.current.activeSessionId).toBe('a'));
    host.emit('tool.complete', {
      tool_id: 'delegate-failed',
      name: 'delegate_task',
      result: { results: [{ status: 'error', error: 'No provider' }] },
    });
    expect(result.current.taskRecoveries?.[0]).toMatchObject({
      status: 'failed',
      result: 'No provider',
    });
  });
  it('correlates task_start and task_read IDs and leaves empty running reads pending', async () => {
    const host = setup();
    const { result } = renderHook(() => useBotShell());
    await waitFor(() => expect(result.current.activeSessionId).toBe('a'));
    host.emit('tool.start', {
      tool_id: 'start-call',
      name: 'task_start',
      args: { target: 'beta', prompt: 'Research this' },
    });
    expect(result.current.taskRecoveries?.[0]).toMatchObject({
      status: 'dispatched',
      target: 'beta',
    });
    host.emit('tool.progress', {
      tool_id: 'start-call',
      name: 'task_start',
      progress: 1,
      total: 2,
      percent: 50,
      message: 'Connecting',
    });
    expect(result.current.taskRecoveries?.[0]).toMatchObject({ status: 'running', target: 'beta' });
    host.emit('tool.complete', {
      tool_id: 'start-call',
      name: 'task_start',
      result: { task_id: 'remote-task', status: 'running' },
    });
    expect(result.current.taskRecoveries?.[0]).toMatchObject({
      id: 'start-call',
      items: [{ id: 'remote-task', title: 'Research this', status: 'running' }],
    });
    host.emit('tool.start', {
      tool_id: 'read-call',
      name: 'task_read',
      args: { task_id: 'remote-task' },
    });
    host.emit('tool.complete', {
      tool_id: 'read-call',
      name: 'task_read',
      result: { task_id: 'remote-task', status: 'running', result: '' },
    });
    expect(result.current.taskRecoveries).toHaveLength(1);
    expect(result.current.taskRecoveries?.[0]).toMatchObject({
      id: 'start-call',
      status: 'running',
      target: 'beta',
      items: [{ id: 'remote-task', status: 'running' }],
    });
    expect(result.current.taskRecoveries?.[0].result).toBeUndefined();
    await act(async () =>
      host.emit('tool.complete', {
        tool_id: 'later-read',
        name: 'task_read',
        args: { task_id: 'remote-task' },
        result: { status: 'completed', output: 'Evidence found' },
      })
    );
    expect(result.current.taskRecoveries?.[0]).toMatchObject({
      status: 'recovered',
      result: 'Evidence found',
      target: 'beta',
    });
  });
  it('updates only the named child when polling rows share their delegation identity', async () => {
    const host = setup();
    const { result } = renderHook(() => useBotShell());
    await waitFor(() => expect(result.current.activeSessionId).toBe('a'));
    for (const [id, goal] of [
      ['one', 'First'],
      ['two', 'Second'],
    ]) {
      host.emit('subagent.start', {
        subagent_id: id,
        delegation_id: 'batch',
        task_count: 2,
        goal,
      });
    }
    host.emit('tool.complete', {
      tool_id: 'poll-first',
      name: 'delegate_task',
      args: { action: 'status' },
      result: {
        subagents: [
          {
            subagent_id: 'one',
            delegation_id: 'batch',
            status: 'completed',
            output: 'First output',
          },
        ],
      },
    });
    host.emit('tool.complete', {
      tool_id: 'poll-second',
      name: 'delegate_task',
      args: { action: 'status' },
      result: {
        subagents: [
          {
            subagent_id: 'two',
            delegation_id: 'batch',
            status: 'completed',
            output: 'Second output',
          },
        ],
      },
    });
    expect(result.current.taskRecoveries).toHaveLength(1);
    expect(result.current.taskRecoveries?.[0]).toMatchObject({
      status: 'recovered',
      items: [
        { id: 'one', status: 'recovered', result: 'First output' },
        { id: 'two', status: 'recovered', result: 'Second output' },
      ],
    });
  });
  it.each([undefined, 0])(
    'does not replace a known child with an unknown sibling returned by a batch poll (slot %s)',
    async (taskIndex) => {
      const host = setup();
      const { result } = renderHook(() => useBotShell());
      await waitFor(() => expect(result.current.activeSessionId).toBe('a'));
      host.emit('subagent.start', {
        subagent_id: 'one',
        delegation_id: 'batch',
        task_count: 2,
        task_index: 0,
        goal: 'First',
      });
      host.emit('tool.complete', {
        tool_id: 'poll',
        name: 'delegate_task',
        args: { action: 'list' },
        result: {
          subagents: [
            {
              subagent_id: 'two',
              delegation_id: 'batch',
              task_index: taskIndex,
              status: 'completed',
              output: 'Other',
            },
          ],
        },
      });
      expect(result.current.taskRecoveries?.[0]).toMatchObject({
        status: 'running',
        totalCount: 2,
        items: [{ id: 'one', status: 'running' }],
      });
      expect(result.current.taskRecoveries?.[0].result).toBeUndefined();
    }
  );
  it('keeps message dispatch pending until output and handles failure and subagent events', async () => {
    const host = setup();
    const { result } = renderHook(() => useBotShell());
    await waitFor(() => expect(result.current.activeSessionId).toBe('a'));
    host.emit('tool.start', {
      tool_id: 'dm',
      name: 'message_agent',
      args: { target: 'beta', message: 'Please inspect' },
    });
    host.emit('tool.complete', {
      tool_id: 'dm',
      name: 'message_agent',
      result: { status: 'queued', delivery_id: 'delivery', process_id: 'process', to: 'beta' },
    });
    expect(result.current.taskRecoveries?.[0]).toMatchObject({
      status: 'dispatched',
      target: 'beta',
    });
    await act(async () =>
      host.emit('background.complete', { task_id: 'process', text: 'error: delivery unavailable' })
    );
    expect(result.current.taskRecoveries?.[0]).toMatchObject({
      status: 'failed',
      target: 'beta',
      result: 'error: delivery unavailable',
    });
    host.emit('subagent.spawn_requested', {
      subagent_id: 'child',
      delegation_id: 'batch',
      task_count: 1,
      task_index: 0,
      goal: 'Review changes',
    });
    host.emit('subagent.start', {
      subagent_id: 'child',
      delegation_id: 'batch',
      task_count: 1,
      task_index: 0,
      goal: 'Review changes',
    });
    await act(async () =>
      host.emit('subagent.complete', {
        subagent_id: 'child',
        delegation_id: 'batch',
        task_count: 1,
        task_index: 0,
        goal: 'Review changes',
        status: 'failed',
        summary: 'Compiler failed',
      })
    );
    expect(result.current.taskRecoveries?.find((item) => item.id === 'child')).toMatchObject({
      status: 'failed',
      result: 'Compiler failed',
    });
    await act(async () =>
      host.emit('background.complete', { task_id: 'unrelated', text: 'Wrong session' }, 'b')
    );
    expect(result.current.taskRecoveries).toHaveLength(2);
  });
  it('creates inline bots without changing the selected conversation and reports the actual profile', async () => {
    setup();
    const { result } = renderHook(() => useBotShell());
    await waitFor(() => expect(result.current.activeSessionId).toBe('a'));
    const onCreated = vi.fn();
    await act(async () => {
      expect(
        await result.current.createBot({ name: 'Suggested' }, { select: false, onCreated })
      ).toBe(true);
    });
    expect(result.current.selectedProfile).toBe('alpha');
    expect(onCreated).toHaveBeenCalledWith('actual-profile');
    expect(result.current.allCards.some((item) => item.profile === 'actual-profile')).toBe(true);
  });
});
