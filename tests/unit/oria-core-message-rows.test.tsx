import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, expect, it, vi } from 'vitest';
import { MessageRows } from '../../src/modules/chat-shell/components/MessageRows';

vi.mock('../../src/modules/chat-shell/components/OutputArtifacts', () => ({
  OutputArtifacts: () => null,
  extractOutputArtifacts: () => [],
}));
vi.mock('../../src/modules/chat-shell/components/MarkdownRenderer', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../src/modules/chat-shell/components/MarkdownRenderer')
  >()),
  MarkdownRenderer: () => null,
}));
vi.mock('../../src/modules/chat-shell/components/MessageBubble', () => ({
  MessageBubble: ({ message, hideTimestamp }: any) => (
    <div data-bubble-clock={!hideTimestamp}>{message.content}</div>
  ),
}));
vi.mock('../../src/modules/chat-shell/components/StreamingText', () => ({
  StreamingText: ({ text }: any) => <div>{text}</div>,
}));
vi.mock('../../src/modules/chat-shell/components/CodexInProgressPillRow', () => ({
  CodexInProgressPillRow: () => null,
}));
vi.mock('../../src/modules/chat-shell/components/ThinkingBlock', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    ThinkingBlock: () => null,
  };
});

let renderer: RenderedTree;
afterEach(() => {
  act(() => renderer?.unmount());
});
const messages = [
  { id: 'u', role: 'user' as const, content: 'Hi', timestamp: new Date() },
  {
    id: 'i',
    role: 'assistant' as const,
    content: 'Sealed segment',
    interim: true,
    timestamp: new Date(),
  },
];
const base = {
  sessionId: 's',
  messages,
  oriaCoreTurnPresentation: true,
  isResponding: true,
  isStreaming: true,
  streamingText: 'New tail',
  language: 'en' as const,
  runBlocks: [
    {
      id: 'tool1',
      kind: 'tool' as const,
      title: 'read_file',
      toolName: 'read_file',
      status: 'complete' as const,
      result: 'contents',
    },
  ],
  expandedItemState: {},
  highlightedMessageId: '',
  windowingEnabled: false,
  windowedRows: [],
  totalHeight: 0,
  copy: { sourceNewccNative: '', sourceFallback: '', sourcePreview: '' },
  onAssignMessageNode: () => {},
};

const skillBlock = {
  id: 'created-skill',
  kind: 'tool' as const,
  status: 'complete' as const,
  title: 'skill_manage',
  toolName: 'skill_manage',
  input: { action: 'create', name: 'release-notes' },
  result: '{"success":true}',
};
it('hoists a created skill from interim tools to a single final-turn receipt', () => {
  act(() => {
    renderer = create(
      <MessageRows
        {...base}
        isResponding={false}
        isStreaming={false}
        runBlocks={[skillBlock]}
        messages={[
          messages[0],
          { ...messages[1], runBlocks: [skillBlock] },
          {
            id: 'final',
            role: 'assistant',
            content: 'Done',
            timestamp: new Date(),
            runBlocks: [skillBlock],
          },
        ]}
      />
    );
  });
  const receipts = renderer.root.findAllByProps({ 'data-skill-creation-receipt': true });
  expect(receipts).toHaveLength(1);
  expect(receipts[0].findByProps({ role: 'status' }).children.join('')).toContain('release-notes');
  let owner = receipts[0].parent;
  while (owner && !owner.props['data-message-id']) owner = owner.parent;
  expect(owner?.props['data-message-id']).toBe('final');
});
it('shows completed skill creation immediately at the live turn bottom', () => {
  act(() => {
    renderer = create(<MessageRows {...base} runBlocks={[skillBlock]} />);
  });
  const live = renderer.root.findByProps({ 'data-live-assistant-turn': true });
  expect(live.findAllByProps({ 'data-skill-creation-receipt': true })).toHaveLength(1);
});
it('keeps an undone live skill undone when the final message replaces the live tail', async () => {
  const deleteLocalSkill = vi.fn(async () => ({ ok: true, message: 'deleted' }));
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { oriaCore: { deleteLocalSkill } },
  });
  act(() => {
    renderer = create(<MessageRows {...base} runBlocks={[skillBlock]} />);
  });
  const receipt = renderer.root.findByProps({ 'data-skill-creation-receipt': true });
  await act(async () => {
    await receipt
      .findAllByType('button')
      .find((button) => button.children.join('') === 'Undo')!
      .props.onClick();
  });
  act(() => {
    renderer.update(
      <MessageRows
        {...base}
        isResponding={false}
        isStreaming={false}
        runBlocks={[skillBlock]}
        messages={[
          messages[0],
          {
            id: 'final',
            role: 'assistant',
            content: 'Done',
            timestamp: new Date(),
            runBlocks: [skillBlock],
          },
        ]}
      />
    );
  });
  const finalReceipt = renderer.root.findByProps({ 'data-skill-creation-receipt': true });
  expect(finalReceipt.findByProps({ role: 'status' }).children.join('')).toContain('Undone');
  expect(finalReceipt.findAllByType('button')).toHaveLength(0);
});
it('renders answered clarify tools as one-line history receipts', () => {
  act(() => {
    renderer = create(
      <MessageRows
        {...base}
        isResponding={false}
        isStreaming={false}
        messages={[
          messages[0],
          {
            id: 'answer',
            role: 'assistant',
            content: 'Done',
            timestamp: new Date(),
            runBlocks: [
              {
                id: 'clarify1',
                kind: 'tool',
                title: 'clarify',
                toolName: 'clarify',
                status: 'complete',
                result: '{"responses":[{"status":"answered","user_response":"Option B"}]}',
              },
            ],
          },
        ]}
      />
    );
  });
  expect(renderer.root.findAllByProps({ 'data-clarify-receipt': true })).toHaveLength(1);
  expect(renderer.root.findAllByProps({ 'data-tool-activity-card': true })).toHaveLength(0);
});
it('keeps the live tail and collapsed tool visible after an assistant interim', () => {
  act(() => {
    renderer = create(
      <MessageRows
        {...base}
        liveTurnSegments={[{ id: 'to1', kind: 'tools', toolIds: ['tool1'] }]}
      />
    );
  });
  expect(renderer.root.findAllByProps({ 'data-live-assistant-turn': true })).toHaveLength(1);
  expect(renderer.root.findAllByProps({ 'data-message-id': 'i' })).toHaveLength(0);
  expect(renderer.root.findAllByProps({ 'data-tool-activity-card': true })).toHaveLength(1);
  expect(renderer.root.findAllByProps({ 'aria-expanded': false }).length).toBeGreaterThan(0);
  expect(renderer.root.findAllByProps({ 'data-turn-timestamp': true })).toHaveLength(0);
});
it('shows individual collapsed completed tools and one clock for an assistant chain', () => {
  act(() => {
    renderer = create(
      <MessageRows
        {...base}
        isResponding={false}
        isStreaming={false}
        streamingText=""
        messages={[
          ...messages,
          {
            id: 'f',
            role: 'assistant',
            content: 'Final answer',
            timestamp: new Date(),
            runBlocks: base.runBlocks,
          },
        ]}
      />
    );
  });
  expect(renderer.root.findAllByProps({ 'data-tool-activity-card': true })).toHaveLength(1);
  // run8: single tools use the same collapsible details chrome
  expect(renderer.root.findAllByType('details').length).toBeGreaterThan(0);
  expect(renderer.root.findAllByProps({ 'data-turn-timestamp': true })).toHaveLength(0);
  const clocks = renderer.root.findAllByProps({ 'data-bubble-clock': true });
  expect(clocks).toHaveLength(1);
  expect(clocks[0].children).toEqual(['Final answer']);
});
it('keeps the previous turn timestamp visible while the next turn is responding', () => {
  act(() => {
    renderer = create(
      <MessageRows
        {...base}
        messages={[
          messages[0],
          { id: 'a1', role: 'assistant', content: 'First answer', timestamp: new Date() },
          { id: 'u2', role: 'user', content: 'Next question', timestamp: new Date() },
        ]}
      />
    );
  });
  const timestamps = renderer.root.findAllByProps({ 'data-bubble-clock': true });
  expect(timestamps).toHaveLength(1);
  expect(timestamps[0].children).toEqual(['First answer']);
});

it('keeps prior-turn final body outside process block while next turn responds', () => {
  const prior = {
    id: 'a1',
    role: 'assistant' as const,
    content: 'First final answer',
    timestamp: new Date(),
    thinking: { text: 'plan', elapsedMs: 4000 },
    turnSegments: [
      { id: 'th1', kind: 'thinking' as const, text: 'plan', elapsedMs: 4000 },
      { id: 'to1', kind: 'tools' as const, toolIds: ['tool1'] },
      { id: 'tx-mid', kind: 'text' as const, text: 'mid note', interim: true },
      { id: 'tx-final', kind: 'text' as const, text: 'First final answer' },
    ],
    runBlocks: base.runBlocks,
  };
  act(() => {
    renderer = create(
      <MessageRows
        {...base}
        isResponding={true}
        isStreaming={true}
        streamingText="working…"
        messages={[
          { id: 'u1', role: 'user', content: 'Q1', timestamp: new Date() },
          prior,
          { id: 'u2', role: 'user', content: 'Q2', timestamp: new Date() },
        ]}
      />
    );
  });
  const process = renderer.root.findAllByProps({ 'data-oria-core-process-block': true });
  expect(process).toHaveLength(1);
  expect(renderer.root.findByProps({ 'data-process-title': true }).children.join('')).toMatch(
    /4(?:s| 秒)/
  );
  const bubbles = renderer.root.findAllByProps({ 'data-bubble-clock': true });
  expect(bubbles.some((n) => n.children.includes('First final answer'))).toBe(true);
});

it('splits completed process for a sealed turn when idle', () => {
  act(() => {
    renderer = create(
      <MessageRows
        {...base}
        isResponding={false}
        isStreaming={false}
        streamingText=""
        messages={[
          { id: 'u1', role: 'user', content: 'Q1', timestamp: new Date() },
          {
            id: 'a1',
            role: 'assistant',
            content: 'Done answer',
            timestamp: new Date(),
            thinking: { text: 'plan', elapsedMs: 2000 },
            turnSegments: [
              { id: 'th1', kind: 'thinking' as const, text: 'plan', elapsedMs: 2000 },
              { id: 'to1', kind: 'tools' as const, toolIds: ['tool1'] },
              { id: 'tx-final', kind: 'text' as const, text: 'Done answer' },
            ],
            runBlocks: base.runBlocks,
          },
        ]}
      />
    );
  });
  expect(renderer.root.findAllByProps({ 'data-oria-core-process-block': true })).toHaveLength(1);
  expect(
    renderer.root
      .findAllByProps({ 'data-bubble-clock': true })
      .some((n) => n.children.includes('Done answer'))
  ).toBe(true);
});

it('suppresses intermediate history rows owned by final-turn timelines in every completed turn', () => {
  const completedTurn = (prefix: string) => [
    { id: `${prefix}-u`, role: 'user' as const, content: 'Question', timestamp: new Date() },
    {
      id: `${prefix}-mid`,
      role: 'assistant' as const,
      content: `${prefix} intermediate`,
      interim: true,
      timestamp: new Date(),
    },
    {
      id: `${prefix}-final`,
      role: 'assistant' as const,
      content: `${prefix} final answer`,
      timestamp: new Date(),
      turnSegments: [
        {
          id: `${prefix}-text-mid`,
          kind: 'text' as const,
          text: `${prefix} intermediate`,
          messageId: `${prefix}-mid`,
          interim: true,
        },
        {
          id: `${prefix}-text-final`,
          kind: 'text' as const,
          text: `${prefix} final answer`,
          messageId: `${prefix}-final`,
        },
      ],
    },
  ];
  act(() => {
    renderer = create(
      <MessageRows
        {...base}
        isResponding={false}
        isStreaming={false}
        streamingText=""
        messages={[...completedTurn('first'), ...completedTurn('second')]}
      />
    );
  });
  expect(renderer.root.findAllByProps({ 'data-message-id': 'first-mid' })).toHaveLength(0);
  expect(renderer.root.findAllByProps({ 'data-message-id': 'second-mid' })).toHaveLength(0);
  expect(renderer.root.findAllByProps({ 'data-message-id': 'first-final' })).toHaveLength(1);
  expect(renderer.root.findAllByProps({ 'data-message-id': 'second-final' })).toHaveLength(1);
});

it('does not borrow latest live tool cards for a final message before the newest user prompt', () => {
  act(() => {
    renderer = create(
      <MessageRows
        {...base}
        isResponding={false}
        isStreaming={false}
        streamingText=""
        messages={[
          { id: 'u1', role: 'user', content: 'First question', timestamp: new Date() },
          {
            id: 'a1',
            role: 'assistant',
            content: 'First final answer',
            timestamp: new Date(),
            turnSegments: [
              { id: 'historical-tools', kind: 'tools', toolIds: ['tool1'] },
              { id: 'historical-final', kind: 'text', text: 'First final answer' },
            ],
          },
          { id: 'u2', role: 'user', content: 'Next question', timestamp: new Date() },
        ]}
      />
    );
  });
  expect(renderer.root.findAllByProps({ 'data-tool-activity-card': true })).toHaveLength(0);
});
