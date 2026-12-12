import { describe, expect, it } from 'vitest';
import { detectLatestTerminalError } from '../../src/widgets/terminal/model/terminal-diagnostic';

describe('terminal error detection', () => {
  it('finds the latest TypeScript location and strips ANSI', () => {
    expect(
      detectLatestTerminalError('\u001b[31msrc/app.ts:42:5: error TS2322: bad\u001b[0m')
    ).toEqual({ file: 'src/app.ts', line: 42, headline: 'src/app.ts:42:5: error TS2322: bad' });
  });
  it('finds Python locations and ignores clean output', () => {
    expect(detectLatestTerminalError('File "app.py", line 18')).toEqual({
      file: 'app.py',
      line: 18,
      headline: 'File "app.py", line 18',
    });
    expect(detectLatestTerminalError('Build completed successfully')).toBeNull();
  });
});

import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { CodexHeader } from '../../src/widgets/codex-shell/ui/CodexHeader';
import { useSummaryPanelRuntime } from '../../src/widgets/codex-shell/model/useSummaryPanelRuntime';
import { MessageBubble } from '../../src/modules/chat-shell/components/MessageBubble';
import { ContextChipList } from '../../src/widgets/composer/ui/ContextChipList';
import { InputArea } from '../../src/widgets/composer/ui/InputArea';
import { OriaCoreTerminalWorkspace } from '../../src/modules/oria-shell/components/OriaCoreTerminalWorkspace';
import { projectOriaCoreLivePromptCache } from '../../src/modules/oria-shell/hooks/useOriaCoreChat';
import { startingStatus } from '../../src/modules/oria-shell/hooks/useOriaCoreChatAuthority';
import {
  emptyOriaCoreChatProjection,
  projectOriaCoreEvent,
} from '../../src/modules/oria-shell/model/projectOriaCoreEvent';
import {
  projectOriaCoreHistory,
  projectOriaCoreProductMessages,
} from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import type { ComponentProps } from 'react';

vi.mock('../../src/widgets/terminal', async (original) => ({
  ...(await original<typeof import('../../src/widgets/terminal')>()),
  TerminalView: () => <div />,
}));
vi.mock('../../src/shared/hooks', () => ({ useInbox: () => ({ items: [], unreadCount: 0 }) }));
vi.mock('../../src/entities/thread-runtime', () => ({
  selectThreadGoal: () => null,
  useThreadRuntimeSnapshot: () => null,
}));
afterEach(cleanup);

it('offers a diagnostic handoff and dismisses the current headline', () => {
  const send = vi.fn();
  const terminals = {
    sessions: [],
    activeSession: undefined,
    createSession: vi.fn(),
    setActiveSessionId: vi.fn(),
    startSession: vi.fn(),
    killSession: vi.fn(),
  } as unknown as ComponentProps<typeof OriaCoreTerminalWorkspace>['terminalSessions'];
  render(
    <OriaCoreTerminalWorkspace
      sessionId="v18"
      cwd={null}
      language="en"
      state={{
        activeView: 'terminal',
        previewTabs: [],
        activePreviewId: null,
        activeTerminalId: 'agent',
        agentTerminals: [{ processId: 'agent', chunks: ['src/a.ts:42:5: error TS2322: bad'] }],
      }}
      terminalSessions={terminals}
      onSelectTerminal={vi.fn()}
      onCloseTerminal={vi.fn()}
      onSendToAI={send}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: '✦ Send Line 42 Error to Oria' }));
  expect(send.mock.calls[0][0]).toContain('TS2322');
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByTestId('terminal-error-handoff')).toBeNull();
});

it('shows only real cache usage from the latest assistant', () => {
  const props: ComponentProps<typeof CodexHeader> = {
    title: 'Thread',
    language: 'en',
    activityCount: 0,
    activityStatus: 'idle',
    isWorkspaceOpen: false,
    isProgressOpen: false,
    activeView: null,
    isSidebarOpen: true,
    threadId: '',
    onToggleSidebar: vi.fn(),
  };
  const { rerender } = render(<CodexHeader {...props} />);
  expect(screen.queryByTestId('workbench-header-cache-pill')).toBeNull();
  const message = {
    id: 'a',
    role: 'assistant' as const,
    content: '',
    timestamp: new Date(),
    usage: { inputTokens: 100, cacheReadInputTokens: 300, rpeSavedTokens: 42 },
  };
  rerender(<CodexHeader {...props} messages={[message]} />);
  expect(screen.getByTestId('workbench-header-cache-pill').textContent).toContain('75%');
  expect(screen.getByTestId('workbench-header-cache-pill').title).toContain('42');
  for (const [raw, expected] of [
    [undefined, false],
    [Number.NaN, false],
    [-1, false],
    [0, true],
  ] as const) {
    const usage = { inputTokens: 100, cacheReadInputTokens: 300, rpe_saved_tokens: raw };
    rerender(<CodexHeader {...props} messages={[{ ...message, usage }]} />);
    const title = screen.getByTestId('workbench-header-cache-pill').title;
    expect(title.includes('Saved tokens') || title.includes('节省 token')).toBe(expected);
    if (expected) expect(title).toMatch(/0$/);
  }
  rerender(
    <CodexHeader
      {...props}
      messages={[message, { id: 'b', role: 'assistant', content: '', timestamp: new Date() }]}
    />
  );
  expect(screen.queryByTestId('workbench-header-cache-pill')).toBeNull();
});

it('attaches the runtime cache counters to the settled assistant and scopes them to its turn', () => {
  let projection = { ...emptyOriaCoreChatProjection(startingStatus), activeSessionId: 'v18' };
  const emit = (type: string, payload: unknown, session_id = 'v18') => {
    const event = { type, payload, session_id, ownerId: 1, receivedAt: 10 };
    projection = projectOriaCoreLivePromptCache(
      projection,
      projectOriaCoreEvent(projection, event),
      event
    ) as typeof projection;
  };
  emit('message.start', {});
  emit('session.usage', {
    usage: { input: 100, prompt: 420 },
    cache_read_tokens: 300,
    cache_write_tokens: 20,
    rpe_verified_artifacts: 99,
    rpe_total_artifacts: 101,
    rpe_saved_tokens: 500,
  });
  emit('usage.update', { usage: { cache_read_input_tokens: 999 } }, 'other-thread');
  emit('message.complete', { text: 'First reply', usage: { input: 100, prompt: 420 } });
  emit('turn.completed', { usage: { rpe_saved_tokens: 42 } });
  emit('message.start', {});
  emit('message.complete', { text: 'Second reply' });

  const [first, second] = projectOriaCoreProductMessages(projection.messages, new Date(0));
  expect(first).toMatchObject({
    content: 'First reply',
    metadata: {
      usage: {
        inputTokens: 100,
        totalPromptTokens: 420,
        cacheReadInputTokens: 300,
        cacheCreationInputTokens: 20,
        rpeSavedTokens: 42,
      },
    },
  });
  expect(first.metadata?.usage).not.toHaveProperty('rpeVerifiedArtifacts');
  expect(first.metadata?.usage).not.toHaveProperty('rpeTotalArtifacts');
  expect(second).not.toHaveProperty('metadata');
});

it('projects usage supplied by assistant history rows', () => {
  const row = {
    role: 'assistant' as const,
    content: 'Previously generated',
    usage: { input_tokens: 30, cache_read_input_tokens: 70 },
  };
  const { messages } = projectOriaCoreHistory([row]);
  expect(projectOriaCoreProductMessages(messages, new Date(0))[0]).toMatchObject({
    metadata: { usage: { inputTokens: 30, cacheReadInputTokens: 70 } },
  });
});

it('offers a separate steer button while keeping Queue as the default submit', async () => {
  const onSteer = vi.fn().mockResolvedValue(true);
  const onQueue = vi.fn().mockResolvedValue(true);
  const { container } = render(
    <InputArea
      sessionId="v18"
      input="Look at the latest error"
      isResponding
      modelProvider="ollama"
      modelName="model"
      mode="act"
      runMode="standard"
      language="en"
      hasMessages
      agentStatus="configured"
      capabilities={{ runningSubmit: 'queue', attachments: false, goal: false }}
      onInputChange={vi.fn()}
      onSend={vi.fn()}
      onOpenSettings={vi.fn()}
      onStop={vi.fn()}
      onSteer={onSteer}
      onQueue={onQueue}
    />
  );
  expect(container.querySelector('[data-composer-action="queue"]')?.getAttribute('type')).toBe(
    'submit'
  );
  const steer = screen.getByRole('button', { name: 'Steer' });
  expect(steer.getAttribute('type')).toBe('button');
  await act(async () => fireEvent.click(steer));
  expect(onSteer).toHaveBeenCalledWith('Look at the latest error');
  expect(onQueue).not.toHaveBeenCalled();
});

it('never starts the legacy usage poll under Hermes authority', async () => {
  const getRecords = vi.fn().mockResolvedValue([]);
  const getAuthority = vi.fn().mockResolvedValue('oriaCore');
  vi.useFakeTimers();
  vi.stubGlobal('electronAPI', { oriaCoreRuntime: { getAuthority }, usageTracker: { getRecords } });
  try {
    const { result } = renderHook(() => useSummaryPanelRuntime('v18'));
    await act(async () => vi.advanceTimersByTimeAsync(6000));
    expect(getAuthority).toHaveBeenCalledOnce();
    expect(getRecords).not.toHaveBeenCalled();
    expect(result.current).toBeNull();
  } finally {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each([
  ['en', 'MID-TURN GENTLE STEER'],
  ['zh', '中途无感引导'],
] as const)('marks explicit steer in %s', (language, label) => {
  const message = {
    id: 'u',
    role: 'user' as const,
    content: 'Guide',
    timestamp: new Date(),
    midTurnSteer: true,
  };
  const { rerender } = render(<MessageBubble message={message} language={language} />);
  expect(screen.getByTestId('mid-turn-steer-badge').textContent).toContain(label);
  expect(screen.getByTestId('mid-turn-steer-badge').parentElement?.className).toContain(
    'border-amber-400'
  );
  rerender(<MessageBubble message={{ ...message, midTurnSteer: false }} language={language} />);
  expect(screen.queryByTestId('mid-turn-steer-badge')).toBeNull();
});

it('shows prefetch only for matching paths', () => {
  const props = {
    contextChips: [{ id: '1', kind: 'context' as const, label: 'File', title: 'src/a.ts' }],
    activeContextChipId: null,
    onToggleChip: vi.fn(),
    onCloseDetail: vi.fn(),
    removeLabel: 'Remove',
    detailLabel: 'Details',
    noteLabel: 'Note',
  };
  const { rerender } = render(
    <ContextChipList {...props} prefetchedPaths={new Set(['src/a.ts'])} language="zh" />
  );
  expect(screen.getByTestId('composer-prefetch-chip').title).toContain('已预取');
  rerender(<ContextChipList {...props} prefetchedPaths={new Set()} />);
  expect(screen.queryByTestId('composer-prefetch-chip')).toBeNull();
});

it('opens context hygiene only when a real count and control are provided', () => {
  const open = vi.fn();
  const props: ComponentProps<typeof InputArea> = {
    sessionId: 'v18',
    input: '',
    isResponding: false,
    modelProvider: 'ollama',
    modelName: 'model',
    mode: 'act',
    runMode: 'standard',
    language: 'en',
    hasMessages: true,
    agentStatus: 'configured',
    onInputChange: vi.fn(),
    onSend: vi.fn(),
    onOpenSettings: vi.fn(),
    onStop: vi.fn(),
    onSteer: vi.fn(),
  };
  const { rerender } = render(
    <InputArea {...props} coolingAssetCount={2} onOpenContextHygiene={open} />
  );
  fireEvent.click(screen.getByTestId('composer-hygiene-pill'));
  expect(open).toHaveBeenCalledOnce();
  rerender(<InputArea {...props} coolingAssetCount={0} onOpenContextHygiene={open} />);
  expect(screen.queryByTestId('composer-hygiene-pill')).toBeNull();
});
