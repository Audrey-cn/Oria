import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ChatSession } from '../../src/entities/session';
import { buildAssistantResponse } from '../../src/modules/chat-shell/services/assistantResponse';
import { useSessionMessageActions } from '../../src/modules/chat-shell/hooks/useSessionMessageActions';

vi.mock('../../src/modules/chat-shell/services/assistantResponse', () => ({
  buildAssistantResponse: vi.fn(async () => ({ content: 'Done' })),
}));

function session(): ChatSession {
  return {
    id: 'queued-session',
    title: 'Queued session',
    description: '',
    mode: 'agent',
    updatedAt: new Date('2026-07-31T00:00:00.000Z'),
    messages: [],
  };
}

describe('session message send acknowledgement', () => {
  it('acknowledges after the user message persists and the session starts responding', async () => {
    const currentSession = session();
    const responding: boolean[] = [];
    let sendMessage: ReturnType<typeof useSessionMessageActions>['sendMessage'] | undefined;

    function Harness() {
      ({ sendMessage } = useSessionMessageActions({
        db: {
          createMessage: vi.fn(async () => true),
          updateSession: vi.fn(async () => true),
        } as never,
        currentSession,
        currentSessionIdRef: { current: currentSession.id },
        inputRef: { current: 'Send this queued turn' },
        isApplyingPlanRef: { current: false },
        respondingSessionIdsRef: { current: new Set() },
        sessionsRef: { current: [currentSession] },
        setDrafts: vi.fn(),
        setSessionResponding: (_sessionId, value) => responding.push(value),
        setSessions: vi.fn(),
      }));
      return null;
    }

    renderToStaticMarkup(<Harness />);

    await expect(sendMessage?.()).resolves.toBe(true);
    expect(responding).toContain(true);
  });

  it('contains a fallback persistence failure from the detached agent task', async () => {
    const currentSession = session();
    const unhandled: unknown[] = [];
    const onUnhandled = (error: unknown) => unhandled.push(error);
    process.on('unhandledRejection', onUnhandled);
    vi.mocked(buildAssistantResponse).mockRejectedValueOnce(new Error('Agent failed'));
    let sendMessage: ReturnType<typeof useSessionMessageActions>['sendMessage'] | undefined;
    let replacements = 0;

    function Harness() {
      ({ sendMessage } = useSessionMessageActions({
        db: {
          createMessage: vi.fn(async () => true),
          updateSession: vi.fn(async () => true),
        } as never,
        currentSession,
        currentSessionIdRef: { current: currentSession.id },
        inputRef: { current: 'Send this queued turn' },
        isApplyingPlanRef: { current: false },
        respondingSessionIdsRef: { current: new Set() },
        sessionsRef: { current: [currentSession] },
        setDrafts: vi.fn(),
        setSessionResponding: vi.fn(),
        setSessions: vi.fn(() => {
          replacements += 1;
          if (replacements === 2) throw new Error('Fallback persistence failed');
        }),
      }));
      return null;
    }

    renderToStaticMarkup(<Harness />);
    await expect(sendMessage?.()).resolves.toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    process.off('unhandledRejection', onUnhandled);

    expect(unhandled).toEqual([]);
  });
});
