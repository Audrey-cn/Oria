import { describe, expect, it } from 'vitest';

import {
  buildOriaCoreActivitySnapshot,
  projectOriaCoreToolEvent,
  projectOriaCoreToolHistory,
} from '../../src/modules/oria-shell/model/oriaCoreActivityAdapter';
import type { OriaCoreHostEventView } from '../../src/modules/oria-shell/model/types';
import type { OriaCoreApprovalView } from '../../src/modules/oria-shell/model/types';

function hostEvent(type: string, payload: unknown, receivedAt = 1): OriaCoreHostEventView {
  return { ownerId: 1, receivedAt, type, payload, session_id: 'session-1' };
}

function approval(
  approvalId: string,
  toolId?: string,
  status: OriaCoreApprovalView['status'] = 'pending'
): OriaCoreApprovalView {
  return {
    approvalId,
    sessionId: 'session-1',
    command: 'rm /tmp/example',
    description: 'delete a test artifact',
    choices: ['once', 'session', 'always', 'deny'],
    createdAt: 5,
    expiresAt: 60,
    status,
    ...(toolId ? { toolId, toolName: 'terminal' } : {}),
  };
}

describe('Hermes activity adapter', () => {
  it('retains separate hydrated turn identities and real event timestamps', () => {
    const tools = projectOriaCoreToolHistory([
      { role: 'user', content: 'First', timestamp: '2026-08-22T00:00:00Z' },
      {
        role: 'tool',
        content: 'Created /tmp/trending.html',
        toolId: 'old',
        toolName: 'write_file',
        timestamp: '2026-08-22T00:00:01Z',
      },
      { role: 'user', content: 'Second', timestamp: '2026-08-22T00:00:02Z' },
      {
        role: 'tool',
        content: 'Created /tmp/note.md',
        toolId: 'new',
        toolName: 'write_file',
        timestamp: '2026-08-22T00:00:03Z',
      },
    ]);
    const events = buildOriaCoreActivitySnapshot('session-1', tools, []).events;
    expect(events[0]?.runId).not.toBe(events[1]?.runId);
    expect(events.map((event) => event.timestamp.toISOString())).toEqual([
      '2026-08-22T00:00:01.000Z',
      '2026-08-22T00:00:03.000Z',
    ]);
  });

  it('keeps completion monotonic when a late start arrives', () => {
    let tools = projectOriaCoreToolEvent(
      [],
      hostEvent(
        'tool.complete',
        {
          tool_id: 't2',
          name: 'terminal',
          args: { command: 'npm test' },
          result: 'ok',
        },
        2
      )
    );
    tools = projectOriaCoreToolEvent(
      tools,
      hostEvent('tool.start', { tool_id: 't2', name: 'terminal' }, 3)
    );

    expect(tools).toEqual([
      expect.objectContaining({
        id: 't2',
        status: 'complete',
        order: 0,
        args: { command: 'npm test' },
        result: 'ok',
        receivedAt: 2,
      }),
    ]);
  });

  it('deduplicates repeated deliveries and preserves first-seen order', () => {
    let tools = projectOriaCoreToolEvent(
      [],
      hostEvent('tool.start', { tool_id: 'second', name: 'read_file' }, 1)
    );
    tools = projectOriaCoreToolEvent(
      tools,
      hostEvent('tool.start', { tool_id: 'first', name: 'terminal' }, 2)
    );
    tools = projectOriaCoreToolEvent(
      tools,
      hostEvent('tool.complete', { tool_id: 'second', name: 'read_file', result: 'done' }, 3)
    );
    tools = projectOriaCoreToolEvent(
      tools,
      hostEvent('tool.complete', { tool_id: 'second', name: 'read_file', result: 'done' }, 4)
    );

    expect(tools.map(({ id, order, status }) => ({ id, order, status }))).toEqual([
      { id: 'second', order: 0, status: 'complete' },
      { id: 'first', order: 1, status: 'running' },
    ]);
    expect(
      buildOriaCoreActivitySnapshot('session-1', tools, []).runBlocks.map((block) => block.id)
    ).toEqual(['second', 'first']);
  });

  it('accepts completion without start and rejects missing native identity', () => {
    const completeOnly = projectOriaCoreToolEvent(
      [],
      hostEvent('tool.complete', { tool_id: 'complete-only', name: 'search', result: [] })
    );
    const malformed = projectOriaCoreToolEvent(
      completeOnly,
      hostEvent('tool.start', { name: 'terminal', args: { command: 'npm test' } }, 2)
    );

    expect(completeOnly).toEqual([
      expect.objectContaining({ id: 'complete-only', status: 'complete', result: [] }),
    ]);
    expect(malformed).toBe(completeOnly);
  });

  it('normalizes live and hydrated history to the same tool and run-block data', () => {
    let live = projectOriaCoreToolEvent(
      [],
      hostEvent('tool.start', {
        tool_id: 'call-1',
        name: 'terminal',
        context: 'npm test',
        args: { command: 'npm test' },
      })
    );
    live = projectOriaCoreToolEvent(
      live,
      hostEvent(
        'tool.complete',
        {
          tool_id: 'call-1',
          name: 'terminal',
          args: { command: 'npm test' },
          result: { exitCode: 0 },
        },
        2
      )
    );
    const hydrated = projectOriaCoreToolHistory([
      {
        role: 'tool',
        content: 'npm test',
        toolId: 'call-1',
        toolName: 'terminal',
        toolContext: 'npm test',
        toolArgs: { command: 'npm test' },
        toolResult: { exitCode: 0 },
        toolStatus: 'complete',
      },
    ]);

    expect(hydrated[0]).toMatchObject({
      id: live[0]?.id,
      name: live[0]?.name,
      status: live[0]?.status,
      order: live[0]?.order,
      context: live[0]?.context,
      args: live[0]?.args,
      result: live[0]?.result,
    });

    const liveBlock = buildOriaCoreActivitySnapshot('session-1', live, []).runBlocks[0];
    const hydratedBlock = buildOriaCoreActivitySnapshot('session-1', hydrated, []).runBlocks[0];
    expect(hydratedBlock).toMatchObject({
      id: liveBlock?.id,
      kind: 'tool',
      status: liveBlock?.status,
      title: liveBlock?.title,
      input: liveBlock?.input,
      result: liveBlock?.result,
      toolName: liveBlock?.toolName,
    });
  });

  it('preserves structured outcome targets and diffs from live and hydrated tool results', () => {
    const result = {
      output: 'published',
      turn_item: {
        itemId: 'publish-result',
        type: 'artifact',
        phase: 'complete',
        title: 'Published outputs',
        targets: [
          { type: 'file', value: '/tmp/hermes-report.md', title: 'Hermes report' },
          { type: 'url', value: 'https://example.com/hermes-report', title: 'Published report' },
        ],
        status: 'complete',
      },
      diff_summary: {
        fileCount: 1,
        additions: 3,
        deletions: 1,
        hasChanges: true,
        files: [{ path: 'src/hermes.ts', kind: 'modified', additions: 3, deletions: 1 }],
      },
    };
    const live = projectOriaCoreToolEvent(
      [],
      hostEvent('tool.complete', {
        tool_id: 'publish',
        name: 'publish',
        result,
      })
    );
    const hydrated = projectOriaCoreToolHistory([
      {
        role: 'tool',
        content: 'publish',
        toolId: 'publish',
        toolName: 'publish',
        toolResult: result,
        toolStatus: 'complete',
      },
    ]);

    for (const tools of [live, hydrated]) {
      const event = buildOriaCoreActivitySnapshot('session-1', tools, []).events[0];
      expect(event?.turnItem).toMatchObject({
        itemId: 'publish-result',
        targets: [
          { type: 'file', value: '/tmp/hermes-report.md' },
          { type: 'url', value: 'https://example.com/hermes-report' },
        ],
      });
      expect(event?.diffSummary).toMatchObject({
        hasChanges: true,
        files: [{ path: 'src/hermes.ts', kind: 'modified' }],
      });
    }
  });

  it('projects every approval and places it only by exact tool identity', () => {
    const tools = projectOriaCoreToolEvent(
      [],
      hostEvent('tool.start', { tool_id: 'tool-2', name: 'terminal' }, 2)
    );
    const snapshot = buildOriaCoreActivitySnapshot('session-1', tools, [
      approval('approval-1', 'tool-2'),
      approval('approval-2', 'missing-tool'),
      approval('approval-3'),
    ]);

    expect(snapshot.runBlocks.filter((block) => block.kind === 'approval')).toHaveLength(3);
    expect(snapshot.approvalPlacements).toEqual({
      'approval-1': { toolId: 'tool-2' },
      'approval-2': { standalone: true },
      'approval-3': { standalone: true },
    });
    expect(snapshot.runBlocks.find((block) => block.id === 'approval:approval-1')).toMatchObject({
      kind: 'approval',
      status: 'running',
      title: 'Approval required',
      summary: 'delete a test artifact',
    });
  });

  it('keeps approval identity stable when a late tool event changes placement', () => {
    const before = buildOriaCoreActivitySnapshot(
      'session-1',
      [],
      [approval('approval-1', 'tool-1')]
    );
    const tools = projectOriaCoreToolEvent(
      [],
      hostEvent('tool.start', { tool_id: 'tool-1', name: 'terminal' }, 2)
    );
    const after = buildOriaCoreActivitySnapshot('session-1', tools, [
      approval('approval-1', 'tool-1'),
    ]);

    expect(before.runBlocks[0]?.id).toBe('approval:approval-1');
    expect(after.runBlocks.find((block) => block.kind === 'approval')?.id).toBe(
      'approval:approval-1'
    );
    expect(before.approvalPlacements['approval-1']).toEqual({ standalone: true });
    expect(after.approvalPlacements['approval-1']).toEqual({ toolId: 'tool-1' });
  });

  it('retains early operations and waiting approvals beyond the recent activity window', () => {
    const tools = projectOriaCoreToolHistory([
      { role: 'tool', toolId: 'guarded', toolName: 'terminal', toolStatus: 'running', content: '' },
      ...Array.from({ length: 30 }, (_, index) => ({
        role: 'tool' as const,
        toolId: 'read-' + index,
        toolName: 'read_file',
        content: 'evidence',
      })),
    ]);
    const { runBlocks } = buildOriaCoreActivitySnapshot('session-1', tools, [
      approval('a', 'guarded'),
    ]);
    expect(runBlocks.filter((block) => block.kind === 'tool')).toHaveLength(31);
    expect(runBlocks.find((block) => block.id === 'guarded')?.approvalGate).toBe('pending');
  });

  it('matches only the exact invocation, even when commands repeat or a different session has an approval', () => {
    const tools = ['one', 'two', 'three'].reduce<ReturnType<typeof projectOriaCoreToolEvent>>(
      (current, id) =>
        projectOriaCoreToolEvent(
          current,
          hostEvent('tool.start', {
            tool_id: id,
            name: 'terminal',
            args: { command: 'rm /tmp/example' },
          })
        ),
      []
    );
    const gates = (requests: OriaCoreApprovalView[]) =>
      buildOriaCoreActivitySnapshot('session-1', tools, requests)
        .runBlocks.filter((block) => block.kind === 'tool')
        .map((block) => [block.id, block.approvalGate]);
    expect(
      gates([
        approval('pending', 'one'),
        { ...approval('wrong-owner', 'two'), sessionId: 'other' },
        approval('unknown', 'other-id'),
        approval('ambiguous'),
      ])
    ).toEqual([
      ['one', 'pending'],
      ['two', undefined],
      ['three', undefined],
    ]);
    expect(
      gates([
        approval('deny', 'one', 'denied'),
        approval('timeout', 'two', 'timed_out'),
        approval('approve', 'three', 'approved_once'),
      ])
    ).toEqual([
      ['one', 'denied'],
      ['two', 'timed_out'],
      ['three', undefined],
    ]);
  });

  it('uses a unique live command only for display when the gateway omits tool identity', () => {
    let tools = projectOriaCoreToolEvent(
      [],
      hostEvent('tool.start', {
        tool_id: 'call',
        name: 'terminal',
        args: { command: 'rm /tmp/example', cwd: '/one' },
      })
    );
    const snapshot = (request = approval('pending')) =>
      buildOriaCoreActivitySnapshot('session-1', tools, [request]);
    const row = (request?: OriaCoreApprovalView) =>
      snapshot(request).runBlocks.find((block) => block.id === 'call');
    expect(snapshot().approvalPlacements?.pending).toEqual({ standalone: true });
    expect(row()?.approvalGate).toBe('pending');
    expect(
      row({ ...approval('pending'), command: 'rm /tmp/example2' })?.approvalGate
    ).toBeUndefined();
    expect(row({ ...approval('pending'), cwd: '/two' })?.approvalGate).toBeUndefined();
    tools = projectOriaCoreToolEvent(
      tools,
      hostEvent('tool.complete', {
        tool_id: 'call',
        name: 'terminal',
        result: 'real output',
      })
    );
    expect(row()?.approvalGate).toBeUndefined();
    expect(row(approval('late', 'call'))?.approvalGate).toBeUndefined();
    expect(row()?.result).toBe('real output');
  });

  it.each(['approved_once', 'approved_session', 'approved_always'] as const)(
    'keeps the observed lifecycle and result after %s',
    (status) => {
      const tools = projectOriaCoreToolEvent(
        [],
        hostEvent('tool.start', {
          tool_id: 'call',
          name: 'terminal',
          args: { command: 'rm /tmp/example' },
        })
      );
      const decision = approval('a', 'call', status);
      const snapshot = (current: typeof tools) =>
        buildOriaCoreActivitySnapshot('session-1', current, [decision]).runBlocks.find(
          (block) => block.id === 'call'
        );
      expect(snapshot(tools)?.approvalGate).toBeUndefined();
      expect(snapshot(tools)?.status).toBe('running');
      const completed = projectOriaCoreToolEvent(
        tools,
        hostEvent('tool.complete', {
          tool_id: 'call',
          name: 'terminal',
          result: 'verified output',
        })
      );
      expect(snapshot(completed)).toMatchObject({ status: 'complete', result: 'verified output' });
      expect(snapshot(completed)?.approvalGate).toBeUndefined();
    }
  );

  it.each([
    ['BLOCKED: Command denied by user. Do not retry.', 'denied'],
    ['BLOCKED: Command timed out without user response.', 'timed_out'],
    ['A policy refused this command', 'blocked'],
  ])('recovers a blocked command after history reload from %s', (error, gate) => {
    const result = JSON.stringify({ status: 'blocked', error });
    const tools = projectOriaCoreToolHistory([
      { role: 'tool', toolId: 'cmd', toolName: 'terminal', content: result },
      { role: 'tool', toolId: 'echo', toolName: 'terminal', content: error },
    ]);
    const blocks = buildOriaCoreActivitySnapshot('session-1', tools, []).runBlocks;
    expect(blocks[0]).toMatchObject({ result, approvalGate: gate });
    expect(blocks[1]?.approvalGate).toBeUndefined();
  });

  it('preserves task-plan steps from the declared turn_item payload (B8 §6.5 channel)', () => {
    const result = {
      output: 'plan',
      turn_item: {
        itemId: 'plan-1',
        type: 'task-plan',
        phase: 'complete',
        title: '执行计划',
        steps: [
          { id: 'step-1', title: '安装依赖', status: 'completed' },
          { id: 'step-2', title: '运行测试', status: 'in_progress' },
          { id: 'step-3', title: '提交', status: 'pending' },
        ],
      },
    };
    const tools = projectOriaCoreToolEvent(
      [],
      hostEvent('tool.complete', { tool_id: 'task-plan', name: 'task-plan', result })
    );

    const event = buildOriaCoreActivitySnapshot('session-1', tools, []).events[0];
    expect(event?.turnItem).toMatchObject({
      itemId: 'plan-1',
      type: 'task-plan',
      steps: [
        { id: 'step-1', title: '安装依赖', status: 'completed' },
        { id: 'step-2', title: '运行测试', status: 'in_progress' },
        { id: 'step-3', title: '提交', status: 'pending' },
      ],
    });
  });

  it('drops malformed task-plan steps (per-entry string validation)', () => {
    const result = {
      turn_item: {
        itemId: 'plan-2',
        type: 'task-plan',
        steps: [
          { id: 'keep', title: '有效步骤', status: 'pending' },
          { id: 42, title: null, status: ['bad'] },
          {},
        ],
      },
    };
    const tools = projectOriaCoreToolEvent(
      [],
      hostEvent('tool.complete', { tool_id: 'task-plan-2', name: 'task-plan', result })
    );

    const event = buildOriaCoreActivitySnapshot('session-1', tools, []).events[0];
    expect(event?.turnItem).toMatchObject({
      steps: [{ id: 'keep', title: '有效步骤', status: 'pending' }],
    });
  });
});
