import { describe, expect, it } from 'vitest';
import { historyMessage } from '../../electron/modules/oria-engine/service-parsers';
import {
  mergeOriaCoreHistoryProjection,
  projectOriaCoreHistory,
  projectOriaCoreProductMessages,
} from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import { buildOriaCoreTurnOutcomeIndex } from '../../src/modules/oria-shell/model/oriaCoreTurnOutcomes';
import { buildOriaCoreActivitySnapshot } from '../../src/modules/oria-shell/model/oriaCoreActivityAdapter';
import {
  emptyOriaCoreChatProjection,
  projectOriaCoreEvent,
} from '../../src/modules/oria-shell/model/projectOriaCoreEvent';
import type {
  OriaCoreHistoryMessageView,
  OriaCoreHostEventView,
} from '../../src/modules/oria-shell/model/types';

function event(
  type: string,
  payload: Record<string, unknown>,
  receivedAt: number
): OriaCoreHostEventView {
  return { type, payload, receivedAt, ownerId: 1, session_id: 's' };
}
function state() {
  return {
    ...emptyOriaCoreChatProjection({ state: 'ready', version: 'test', commit: 'test' }),
    activeSessionId: 's',
  };
}

// This is the runtime's display transcript shape: reasoning sidecars, named tool
// rows with tool_call_id/args/result, and a separate final assistant row.
const transcript = [
  { role: 'user', text: 'Inspect the file', row_id: 1, timestamp: 100 },
  {
    role: 'assistant',
    text: 'I will inspect it.',
    reasoning: 'Check the contents',
    row_id: 2,
    timestamp: 101,
  },
  {
    role: 'tool',
    name: 'read_file',
    tool_call_id: 'read-1',
    args: { path: 'a.ts' },
    result: 'export {}',
    status: 'complete',
    timestamp: 102,
  },
  {
    role: 'assistant',
    text: 'Done.',
    reasoning_content: 'The file is empty',
    row_id: 4,
    timestamp: 103,
  },
];

describe('Hermes history thinking and tool chains', () => {
  it('keeps runtime reasoning sidecars and native call identity through the host parser', () => {
    expect(historyMessage(transcript[1])).toMatchObject({ reasoning: 'Check the contents' });
    expect(historyMessage(transcript[3])).toMatchObject({ reasoning_content: 'The file is empty' });
    expect(
      historyMessage({
        role: 'assistant',
        text: '',
        tool_calls: [{ id: 'c', function: { name: 'read_file', arguments: '{}' } }],
      })
    ).toHaveProperty('tool_calls');
  });

  it('rebuilds the chronological process on the final row with its own tool evidence', () => {
    const history = transcript.map(historyMessage).filter(Boolean) as OriaCoreHistoryMessageView[];
    const projected = projectOriaCoreHistory(history, 's');
    const final = projected.messages.at(-1)!;
    expect(final.turnSegments?.map((segment) => segment.kind)).toEqual([
      'thinking',
      'text',
      'tools',
      'thinking',
      'text',
    ]);
    expect(projected.messages[1]).toMatchObject({ rowId: 2, interim: true });
    expect(final.thinking).toEqual({ text: 'Check the contents\n\nThe file is empty' });
    expect(projected.tools).toMatchObject([
      {
        id: 'read-1',
        name: 'read_file',
        args: { path: 'a.ts' },
        result: 'export {}',
        status: 'complete',
      },
    ]);
    expect(
      projectOriaCoreProductMessages(projected.messages, new Date(0)).at(-1)?.runBlocks
    ).toMatchObject([
      { id: 'read-1', toolName: 'read_file', input: { path: 'a.ts' }, result: 'export {}' },
    ]);
  });

  it('pairs assistant tool_calls and toolCalls with tool messages without duplicate cards', () => {
    const projected = projectOriaCoreHistory(
      [
        { role: 'user', content: 'run' },
        {
          role: 'assistant',
          content: '',
          thinking: { text: 'Plan', elapsedMs: 2100 },
          tool_calls: [{ id: 'a', function: { name: 'terminal', arguments: '{"command":"pwd"}' } }],
          toolCalls: [{ id: 'a', toolName: 'terminal', args: { command: 'pwd' } }],
        },
        { role: 'tool', tool_call_id: 'a', content: '/tmp', is_error: true },
        { role: 'assistant', content: 'failed' },
      ] as OriaCoreHistoryMessageView[],
      's'
    );
    expect(projected.tools).toHaveLength(1);
    expect(projected.tools[0]).toMatchObject({
      id: 'a',
      name: 'terminal',
      args: { command: 'pwd' },
      result: '/tmp',
    });
    expect(projected.messages.at(-1)?.turnSegments?.filter((s) => s.kind === 'tools')).toEqual([
      expect.objectContaining({ toolIds: ['a'] }),
    ]);
    expect(projected.messages.at(-1)?.thinking).toEqual({ text: 'Plan', elapsedMs: 2100 });
    expect(buildOriaCoreActivitySnapshot('s', projected.tools, []).runBlocks[0]).toMatchObject({
      id: 'a',
      status: 'error',
    });
  });

  it('keeps the evidence for earlier turns independent of the latest turn', () => {
    const history = [
      ...transcript,
      { role: 'user', text: 'Again' },
      { role: 'assistant', text: 'No tools needed' },
    ]
      .map(historyMessage)
      .filter(Boolean) as OriaCoreHistoryMessageView[];
    const projected = projectOriaCoreHistory(history, 's');
    const messages = projectOriaCoreProductMessages(projected.messages, new Date(0));
    expect(messages.find((m) => m.oriaCoreRowId === 4)?.runBlocks?.map((b) => b.id)).toEqual([
      'read-1',
    ]);
    expect(messages.at(-1)?.runBlocks).toBeUndefined();
  });
});

describe('Hermes live chain boundaries', () => {
  it('shows a standalone initial reasoning snapshot', () => {
    const projected = projectOriaCoreEvent(
      state(),
      event('reasoning.available', { text: 'Plan' }, 100)
    );
    expect(projected.turnSegments).toMatchObject([
      { kind: 'thinking', text: 'Plan', running: true },
    ]);
  });

  it('preserves whitespace deltas between reasoning tokens', () => {
    let projected = projectOriaCoreEvent(state(), event('reasoning.delta', { text: 'Think' }, 100));
    projected = projectOriaCoreEvent(projected, event('reasoning.delta', { text: ' ' }, 200));
    projected = projectOriaCoreEvent(
      projected,
      event('reasoning.delta', { text: 'carefully' }, 300)
    );
    expect(projected.thinkingText).toBe('Think carefully');
  });

  it('places a completion-only tool into the timeline once', () => {
    let projected = projectOriaCoreEvent(
      state(),
      event('tool.complete', { tool_id: 'a', name: 'terminal', result: 'ok' }, 200)
    );
    expect(projected.turnSegments).toMatchObject([{ kind: 'tools', toolIds: ['a'] }]);
    projected = projectOriaCoreEvent(
      projected,
      event('tool.start', { tool_id: 'a', name: 'terminal' }, 300)
    );
    expect(projected.turnSegments).toMatchObject([{ kind: 'tools', toolIds: ['a'] }]);
  });

  it('measures reasoning intervals without counting tool and answer time', () => {
    let projected = projectOriaCoreEvent(state(), event('message.start', {}, 10));
    projected = projectOriaCoreEvent(projected, event('thinking.delta', { text: 'Plan' }, 100));
    projected = projectOriaCoreEvent(
      projected,
      event('tool.start', { tool_id: 'a', name: 'terminal' }, 1100)
    );
    projected = projectOriaCoreEvent(projected, event('message.delta', { text: 'done' }, 5100));
    projected = projectOriaCoreEvent(projected, event('message.complete', { text: 'done' }, 6100));
    expect(projected.messages.at(-1)?.thinking).toEqual({ text: 'Plan', elapsedMs: 1000 });
  });
});

it('uses the known thinking duration from a partially timed history chain', async () => {
  const { totalThinkingElapsedMs } =
    await import('../../src/modules/chat-shell/components/oriaCoreProcessSummary');
  expect(
    totalThinkingElapsedMs([
      { id: 'a', kind: 'thinking', text: 'known', elapsedMs: 1000 },
      { id: 'b', kind: 'thinking', text: 'unknown' },
    ])
  ).toBe(1000);
});

it('rejoins a thinking/tool chain split by the visible history window', async () => {
  const { prependOlderOriaCoreHistory } =
    await import('../../src/modules/oria-shell/model/projectOriaCoreProductShell');
  const history = transcript.map(historyMessage).filter(Boolean) as OriaCoreHistoryMessageView[];
  const recent = projectOriaCoreHistory(history.slice(2), 's', new Date(0).toISOString(), 2);
  const current = { ...state(), ...recent, hiddenMessageCount: 2 };
  const merged = prependOlderOriaCoreHistory(current, history, 's', new Date(0).toISOString());
  expect(merged.messages.at(-1)?.turnSegments?.map((segment) => segment.kind)).toEqual([
    'thinking',
    'text',
    'tools',
    'thinking',
    'text',
  ]);
  expect(merged.tools.map((tool) => tool.id)).toEqual(['read-1']);
  expect(new Set(merged.messages.map((message) => message.id)).size).toBe(3);
});

it('keeps each completed live turn tool evidence attached after another turn starts', () => {
  let projected = projectOriaCoreEvent(
    state(),
    event('tool.start', { tool_id: 'a', name: 'terminal', args: { command: 'pwd' } }, 100)
  );
  projected = projectOriaCoreEvent(
    projected,
    event('tool.complete', { tool_id: 'a', result: '/tmp' }, 200)
  );
  projected = projectOriaCoreEvent(projected, event('message.complete', { text: 'done' }, 300));
  projected = projectOriaCoreEvent(projected, event('thinking.delta', { text: 'Next turn' }, 400));
  expect(
    projectOriaCoreProductMessages(projected.messages, new Date(0))[0]?.runBlocks
  ).toMatchObject([{ id: 'a', toolName: 'terminal', input: { command: 'pwd' }, result: '/tmp' }]);
});

it('updates a late tool result without reopening an already completed turn', () => {
  let projected = projectOriaCoreEvent(
    state(),
    event('tool.start', { tool_id: 'a', name: 'terminal' }, 100)
  );
  projected = projectOriaCoreEvent(projected, event('message.complete', { text: 'done' }, 200));
  projected = projectOriaCoreEvent(
    projected,
    event('tool.complete', { tool_id: 'a', result: 'late result' }, 300)
  );
  expect(projected.activeTurnStatus).toBe('complete');
  expect(projected.turnSegments).toEqual([]);
  expect(projected.tools[0]?.result).toBe('late result');
  expect(projected.messages[0]?.runBlocks?.[0]).toMatchObject({
    status: 'complete',
    result: 'late result',
  });
});

it('keeps hidden history rows from splitting or leaking into a visible process', () => {
  const projected = projectOriaCoreHistory(
    [
      { role: 'user', content: 'Question' },
      { role: 'assistant', content: 'Checking', reasoning: 'First thought' },
      { role: 'user', content: 'Hidden scaffolding', display_kind: 'hidden' },
      {
        role: 'tool',
        content: 'Hidden output',
        toolId: 'hidden',
        toolName: 'hidden_tool',
        display_kind: 'hidden',
      },
      { role: 'assistant', content: 'Done', reasoning: 'Second thought' },
    ],
    's'
  );
  expect(projected.messages.map((message) => message.content)).toEqual([
    'Question',
    'Checking',
    'Done',
  ]);
  expect(projected.messages.at(-1)?.turnSegments?.map((segment) => segment.kind)).toEqual([
    'thinking',
    'text',
    'thinking',
    'text',
  ]);
  expect(projected.tools).toEqual([]);
  expect(projected.messages[1]?.interim).toBe(true);
});

describe('unconfirmed workbench tools', () => {
  const call = {
    role: 'assistant' as const,
    content: '',
    toolCalls: [{ id: 'pending', name: 'write_file', args: { path: '/tmp/something.md' } }],
  };
  const history = [{ role: 'user' as const, content: 'write once', rowId: 1 }, call];
  it('allows only the open tail to be live and accepts a later durable result', () => {
    const rows = [
      ...history,
      { role: 'user' as const, content: 'new turn', rowId: 4 },
      { ...call, toolCalls: [{ id: 'new', name: 'read_file' }] },
    ];
    const active = projectOriaCoreHistory(rows, 's', undefined, 0, true);
    expect(active.tools.map((t) => [t.id, t.status])).toEqual([
      ['pending', 'interrupted'],
      ['new', 'running'],
    ]);
    const confirmed = projectOriaCoreHistory(
      [...rows, { role: 'tool', toolId: 'new', content: 'read' }],
      's'
    );
    const merged = mergeOriaCoreHistoryProjection({ ...state(), ...active }, confirmed);
    expect(merged.tools.map((t) => [t.id, t.status, t.result])).toEqual([
      ['pending', 'interrupted', undefined],
      ['new', 'complete', 'read'],
    ]);
  });
  it('does not make an unknown turn successful when the owner reports idle', () => {
    const projected = projectOriaCoreHistory(
      [
        ...history,
        {
          role: 'assistant',
          content: 'Execution result unconfirmed.',
          display_kind: 'failed_turn',
        },
      ],
      's'
    );
    const activity = buildOriaCoreActivitySnapshot('s', projected.tools, []);
    const outcome = buildOriaCoreTurnOutcomeIndex({
      sessionId: 's',
      events: activity.events,
      turnStatus: 'idle',
      messages: projectOriaCoreProductMessages(projected.messages, new Date(0)),
      streamingText: '',
      registeredArtifacts: [],
    });
    expect(outcome.latest?.outputs).toEqual([]);
    expect(outcome.latest?.status).toBe('cancelled');
  });
  it('keeps an old call idle across late progress but accepts the matching terminal event', () => {
    const loaded = { ...state(), ...projectOriaCoreHistory(history, 's') };
    const progress = projectOriaCoreEvent(
      loaded,
      event('tool.progress', { tool_id: 'pending' }, 4)
    );
    expect(progress.tools[0]?.status).toBe('interrupted');
    const complete = projectOriaCoreEvent(
      progress,
      event('tool.complete', { tool_id: 'pending', result: 'verified' }, 5)
    );
    expect(complete.tools[0]).toMatchObject({ status: 'complete', result: 'verified' });
    expect(complete.activeTurnStatus).toBe('idle');
  });
  it('keeps explicit old running rows idle on pagination even when the new page omits the user row', () => {
    const page = projectOriaCoreHistory(
      [{ role: 'tool', toolId: 'pending', toolStatus: 'running', content: '' }],
      's'
    );
    const merged = mergeOriaCoreHistoryProjection(state(), page);
    expect(merged.tools[0]?.status).toBe('interrupted');
  });
});
