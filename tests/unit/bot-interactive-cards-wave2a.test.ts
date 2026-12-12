import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  emptyBotInteractiveRuntime,
  parseBotInteractiveCards,
  reduceBotInteractiveEvent,
  type BotInteractiveRuntimeState,
} from '../../src/modules/bot-shell/model/botInteractiveCards';

import {
  botCompletionNotice,
  persistDetachedBotRuntimeEvent,
  readBotRuntimePersistence,
  resetBotRuntimePersistence,
} from '../../src/modules/bot-shell/model/botRuntimePersistence';

const event = (state: BotInteractiveRuntimeState, type: string, payload: unknown) =>
  reduceBotInteractiveEvent(state, 'chief', type, payload);
const dispatch = () =>
  event(emptyBotInteractiveRuntime(), 'tool.complete', {
    tool_id: 'send-writer',
    name: 'message_agent',
    args: { target: 'writer', message: 'Prepare the report' },
    result: { status: 'queued', delivery_id: 'delivery-1', process_id: 'process-1' },
  });

it.each(['oria', 'newcc'])('accepts the three interactive %s fences', (prefix) => {
  for (const [name, type] of [
    ['takeover-request', 'takeover'],
    ['bot-draft', 'bot-draft'],
    ['group-draft', 'group-draft'],
  ]) {
    expect(
      parseBotInteractiveCards(['~~~' + prefix + '-' + name, '{}', '~~~'].join('\n'))
    ).toMatchObject([{ type }]);
  }
});

describe('background delivery receipt projection', () => {
  it.each([
    ['queued', 'dispatched'],
    ['claimed', 'running'],
    ['pending', 'running'],
    ['dispatched', 'dispatched'],
    ['running', 'running'],
  ])('keeps a %s JSON receipt active after its background process exits', (status, expected) => {
    const state = event(dispatch(), 'background.complete', {
      task_id: 'process-1',
      text: JSON.stringify({ status, delivery_id: 'delivery-1' }),
    });
    expect(state.tasks).toHaveLength(1);
    expect(state.tasks[0].value).toMatchObject({ status: expected, totalCount: 1 });
    expect(state.tasks[0].value.result).toBeUndefined();
  });

  it.each([
    { data: { status: 'claimed', delivery_id: 'delivery-1' } },
    { text: JSON.stringify({ data: { status: 'claimed', delivery_id: 'delivery-1' } }) },
    { result: JSON.stringify({ data: { status: 'claimed', delivery_id: 'delivery-1' } }) },
  ])('inspects the receipt inside a data envelope: %j', (receipt) => {
    const state = event(dispatch(), 'background.complete', {
      task_id: 'process-1',
      ...receipt,
    });
    expect(state.tasks).toHaveLength(1);
    expect(state.tasks[0].value.status).toBe('running');
    expect(state.tasks[0].value.result).toBeUndefined();
  });

  it.each([
    {
      receipt: { text: JSON.stringify({ status: 'settled', reply: '# Report\n\nReady.' }) },
      status: 'recovered',
      result: '# Report\n\nReady.',
    },
    {
      receipt: { data: { status: 'settled', reply: 'The sources are verified.' } },
      status: 'recovered',
      result: 'The sources are verified.',
    },
    {
      receipt: {
        text: JSON.stringify({
          data: { status: 'failed', error: 'The writer is offline.', reason: 'runtime_offline' },
        }),
      },
      status: 'failed',
      result: 'The writer is offline.',
    },
    {
      receipt: { data: { status: 'failed', reason: 'delivery_refused' } },
      status: 'failed',
      result: 'delivery_refused',
    },
  ])('shows the receipt outcome instead of its envelope: $status', (testCase) => {
    const state = event(dispatch(), 'background.complete', {
      task_id: 'process-1',
      ...testCase.receipt,
    });
    expect(state.tasks[0].value).toMatchObject({
      status: testCase.status,
      result: testCase.result,
    });
  });

  it.each([
    { status: 'settled', reply: 'Verified report', expected: 'recovered' },
    { status: 'failed', error: 'Delivery refused', expected: 'failed' },
  ])('keeps a terminal $status receipt when a stale active receipt is replayed', (receipt) => {
    const completion = {
      task_id: 'process-1',
      text: JSON.stringify({ ...receipt, delivery_id: 'delivery-1' }),
    };
    let state = event(dispatch(), 'background.complete', completion);
    state = event(state, 'background.complete', completion);
    state = event(state, 'background.complete', {
      task_id: 'process-1',
      text: JSON.stringify({ status: 'queued', delivery_id: 'delivery-1' }),
    });
    expect(state.tasks).toHaveLength(1);
    expect(state.tasks[0].value).toMatchObject({
      status: receipt.expected,
      result: receipt.reply ?? receipt.error,
      totalCount: 1,
    });
    expect(state.tasks[0].value.items).toHaveLength(1);
  });

  it('joins a receipt by its delivery identity when the process identity differs', () => {
    const state = event(dispatch(), 'background.complete', {
      task_id: 'replayed-process',
      text: JSON.stringify({
        status: 'settled',
        delivery_id: 'delivery-1',
        reply: 'One durable result',
      }),
    });
    expect(state.tasks).toHaveLength(1);
    expect(state.tasks[0].value).toMatchObject({
      status: 'recovered',
      result: 'One durable result',
      totalCount: 1,
    });
  });

  it('preserves ordinary background text and failure projection', () => {
    const success = event(dispatch(), 'background.complete', {
      task_id: 'process-1',
      text: 'Ordinary background result',
    });
    expect(success.tasks[0].value).toMatchObject({
      status: 'recovered',
      result: 'Ordinary background result',
    });
    const failure = event(dispatch(), 'background.complete', {
      task_id: 'process-1',
      text: 'error: delivery unavailable',
    });
    expect(failure.tasks[0].value.status).toBe('failed');
  });
});

describe('Bot pending prompt projection', () => {
  it('projects clarify and sudo metadata alongside pending approvals', () => {
    let state = event(emptyBotInteractiveRuntime(), 'approval.request', {
      approval_id: 'approval-1',
      command: 'pwd',
    });
    state = event(state, 'clarify.request', {
      request_id: 'clarify-1',
      question: 'Which environment?',
      choices: ['Staging', 'Production'],
      multi_select: false,
    });
    expect(state.pendingPrompt).toEqual({
      kind: 'clarify',
      requestId: 'clarify-1',
      sessionId: 'chief',
      payload: {
        question: 'Which environment?',
        choices: ['Staging', 'Production'],
        multi_select: false,
      },
    });
    state = event(state, 'sudo.request', {
      request_id: 'sudo-1',
      command: 'sudo service restart',
    });
    expect(state.pendingPrompt).toEqual({
      kind: 'sudo',
      requestId: 'sudo-1',
      sessionId: 'chief',
      payload: { command: 'sudo service restart' },
    });
    expect(state.pendingApprovals).toHaveLength(1);
    state = event(state, 'approval.resolved', { approval_id: 'approval-1' });
    expect(state.pendingApprovals).toEqual([]);
    expect(state.pendingPrompt?.requestId).toBe('sudo-1');
  });

  it('stores only secret request metadata, excluding answers and arbitrary fields', () => {
    const state = event(emptyBotInteractiveRuntime(), 'secret.request', {
      request_id: 'secret-1',
      prompt: 'Enter the API token',
      env_var: 'API_TOKEN',
      value: 'sensitive-value',
      answer: 'sensitive-answer',
      password: 'sensitive-password',
      answers: { token: 'sensitive-nested-answer' },
      data: { value: 'sensitive-data' },
    });
    expect(state.pendingPrompt).toEqual({
      kind: 'secret',
      requestId: 'secret-1',
      sessionId: 'chief',
      payload: { prompt: 'Enter the API token', env_var: 'API_TOKEN' },
    });
    expect(JSON.stringify(state)).not.toContain('sensitive-');
  });

  it('replaces earlier clarify steps instead of accumulating obsolete prompts', () => {
    let state = event(emptyBotInteractiveRuntime(), 'clarify.request', {
      request_id: 'batch:0',
      question: 'First question?',
    });
    state = event(state, 'clarify.request', {
      request_id: 'batch:1',
      question: 'Next question?',
    });
    state = event(state, 'host.prompt.withdrawn', { request_id: 'batch:0' });
    expect(state.pendingPrompt).toMatchObject({ requestId: 'batch:1' });
    state = event(state, 'host.prompt.withdrawn', { request_id: 'batch:1' });
    expect(state.pendingPrompt).toBeNull();
  });

  it.each(['clarify', 'sudo', 'secret'])('expires only the matching %s request', (kind) => {
    let state = event(emptyBotInteractiveRuntime(), `${kind}.request`, {
      request_id: 'request-1',
    });
    state = event(state, `${kind}.expire`, { request_id: 'other' });
    expect(state.pendingPrompt?.requestId).toBe('request-1');
    state = event(state, 'host.prompt.withdrawn', {
      session_id: 'another-session',
      request_id: 'request-1',
    });
    expect(state.pendingPrompt?.requestId).toBe('request-1');
    state = event(state, `${kind}.expire`, { request_id: 'request-1' });
    expect(state.pendingPrompt).toBeNull();
  });

  it('ignores malformed and mismatched prompt events without losing the current prompt', () => {
    const state = event(emptyBotInteractiveRuntime(), 'secret.request', { request_id: 'secret-1' });
    expect(event(state, 'clarify.request', { question: 'No request identity' })).toBe(state);
    expect(event(state, 'sudo.request', { request_id: 'wrong-session', sessionId: 'other' })).toBe(
      state
    );
    expect(event(state, 'sudo.expire', { request_id: 'secret-1' })).toBe(state);
  });
});

describe('native async delegation notifications', () => {
  afterEach(() => {
    resetBotRuntimePersistence();
    vi.useRealTimers();
  });
  const dispatched = () =>
    event(emptyBotInteractiveRuntime(), 'tool.complete', {
      tool_id: 'dispatch',
      name: 'delegate_task',
      args: { goals: ['Draft report', 'Check sources'] },
      result: { status: 'dispatched', delegation_id: 'batch' },
    });
  const failure = `[ASYNC DELEGATION TASK FAILED — batch, task 1/2]
One subagent in a background fan-out you dispatched has failed while its siblings are still running. The batch's consolidated results will still arrive when the last sibling finishes; this is an early warning so you can re-dispatch or investigate now instead of then.
Task: Draft report
Status: error   Duration: 2s
Error: Provider unavailable`;
  const batch = `[ASYNC DELEGATION BATCH COMPLETE — batch]
A background fan-out unit you dispatched earlier — 2 subagent(s) — has finished; its consolidated results are below.
Role: leaf   Total duration: 4s

--- ✗ TASK 1/2: Draft report  (status=error, 2s) ---
(no summary — status=error: Provider unavailable)

--- ✓ TASK 2/2: Check sources  (status=success, api_calls=1, 4s) ---
Verified sources`;

  it('preserves structured native failure metadata in the live id/text forwarding path', () => {
    const notice = botCompletionNotice('message.start', {
      display_kind: 'async_delegation_complete',
      display_text: 'Subagent Task Failed: Draft report',
      text: failure,
    });
    expect(notice?.results[0]).toMatchObject({
      status: 'failed',
      delegationId: 'batch',
      taskIndex: 0,
      taskCount: 2,
      error: 'Provider unavailable',
    });
    let next = dispatched();
    for (const result of notice!.results)
      next = event(next, 'background.complete', { task_id: result.id, text: result.text });
    expect(next.tasks[0].value).toMatchObject({
      status: 'running',
      totalCount: 2,
      items: [{ status: 'failed' }, { status: 'dispatched' }],
    });
  });

  it('keeps the native per-task failure through detached subscription recovery', () => {
    persistDetachedBotRuntimeEvent({
      ownerId: 1,
      receivedAt: Date.now(),
      session_id: 'chief',
      type: 'tool.complete',
      payload: {
        tool_id: 'dispatch',
        name: 'delegate_task',
        args: { goals: ['Draft report', 'Check sources'] },
        result: { status: 'dispatched', delegation_id: 'batch' },
      },
    });
    persistDetachedBotRuntimeEvent({
      ownerId: 1,
      receivedAt: Date.now(),
      session_id: 'chief',
      type: 'message.start',
      payload: {
        display_kind: 'async_delegation_complete',
        display_text: 'Subagent Task Failed: Draft report',
        text: failure,
      },
    });
    expect(readBotRuntimePersistence().chief.interactiveState.tasks[0].value).toMatchObject({
      status: 'running',
      totalCount: 2,
      items: [{ status: 'failed' }, { status: 'dispatched' }],
    });
  });

  it('uses distinct task identities when a native batch is the first observed event', () => {
    const next = event(emptyBotInteractiveRuntime(), 'background.complete', {
      task_id: 'batch',
      text: batch,
    });
    const items = next.tasks[0].value.items!;
    expect(items).toHaveLength(2);
    expect(new Set(items.map((item) => item.id)).size).toBe(2);
    expect(items.map((item) => item.title)).toEqual(['Draft report', 'Check sources']);
  });

  it('expires abandoned polling records before accepting new polls', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-28T00:00:00Z'));
    let state = event(dispatched(), 'tool.start', {
      tool_id: 'old-poll',
      name: 'task_read',
      args: { task_id: 'batch' },
    });
    vi.advanceTimersByTime(24 * 60 * 60 * 1000 + 1);
    state = event(state, 'tool.start', {
      tool_id: 'new-poll',
      name: 'task_read',
      args: { task_id: 'batch' },
    });
    expect(state.pollingCalls?.['old-poll']).toBeUndefined();
    expect(state.pollingCalls?.['new-poll']).toBeDefined();
  });

  it('marks only the failed native task and keeps its siblings active', () => {
    const next = event(dispatched(), 'background.complete', { task_id: 'batch', text: failure });
    expect(next.tasks).toHaveLength(1);
    expect(next.tasks[0].value).toMatchObject({
      status: 'running',
      totalCount: 2,
      items: [
        { title: 'Draft report', status: 'failed', result: 'Provider unavailable' },
        { title: 'Check sources', status: 'dispatched' },
      ],
    });
  });

  it('projects the native batch task outcomes without inserting a synthetic child', () => {
    const next = event(dispatched(), 'background.complete', { task_id: 'batch', text: batch });
    expect(next.tasks).toHaveLength(1);
    expect(next.tasks[0].value).toMatchObject({
      status: 'failed',
      totalCount: 2,
      items: [
        { status: 'failed', result: 'Provider unavailable' },
        { status: 'recovered', result: 'Verified sources' },
      ],
    });
  });

  it.each(['completed', 'success', 'error'])(
    'reads a native single completion with status %s',
    (status) => {
      const text = `[ASYNC DELEGATION COMPLETE — single]
A background subagent you dispatched earlier has finished.
Original goal: Prepare report
Role: leaf
Status: ${status}   API calls: 1   Duration: 2s
--- RESULT ---
${status === 'error' ? 'The subagent did not complete successfully (status=error).\nProvider unavailable' : 'Report ready'}`;
      const next = event(emptyBotInteractiveRuntime(), 'background.complete', {
        task_id: 'single',
        text,
      });
      expect(next.tasks[0].value).toMatchObject({
        status: status === 'error' ? 'failed' : 'recovered',
        totalCount: 1,
      });
    }
  );

  it('drops completed poll correlation records and bounds abandoned polls', () => {
    let state = dispatched();
    for (let index = 0; index < 250; index++)
      state = event(state, 'tool.start', {
        tool_id: `poll-${index}`,
        name: 'delegate_task',
        args: { action: 'status', delegation_id: 'batch' },
      });
    expect(Object.keys(state.pollingCalls ?? {}).length).toBeLessThanOrEqual(200);
    state = event(state, 'tool.complete', { tool_id: 'poll-249', result: {} });
    expect(state.pollingCalls?.['poll-249']).toBeUndefined();
  });
});
