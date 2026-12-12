import { fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ChatSession } from '../../src/entities/session';
import { MessageBubble } from '../../src/modules/chat-shell/components/MessageBubble';
import { useSessionMessageActions } from '../../src/modules/chat-shell/hooks/useSessionMessageActions';
import {
  emptyOriaCoreChatProjection,
  projectOriaCoreEvent,
} from '../../src/modules/oria-shell/model/projectOriaCoreEvent';
import { projectOriaCoreProductMessages } from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';

const usage = { inputTokens: 100, cacheReadInputTokens: 600, cacheCreationInputTokens: 50 };
const content = 'The assistant reply';
type FinishListener = Parameters<Window['electronAPI']['agent']['onFinish']>[0];

afterEach(() => vi.unstubAllGlobals());

describe('final assistant message usage', () => {
  it.each([
    ['finish', 'en', 'Cache 80%'],
    ['finish', 'zh', '缓存命中 80%'],
    ['response', 'en', 'Cache 80%'],
  ] as const)('renders usage from the %s payload in %s', async (delivery, language, label) => {
    const initialSession: ChatSession = {
      id: 'usage-session',
      title: 'Usage session',
      description: '',
      mode: 'auto',
      updatedAt: new Date(0),
      messages: [],
    };
    const finishListeners = new Set<FinishListener>();
    const onFinish = (listener: FinishListener) => {
      finishListeners.add(listener);
      return () => finishListeners.delete(listener);
    };
    const sendMessage = async (input: { sessionId: string; messageIds: { assistant: string } }) => {
      const event = {
        sessionId: input.sessionId,
        content,
        source: 'newcc-native' as const,
        ...(delivery === 'finish' ? { metadata: { usage } } : {}),
      };
      const unrelatedEvent = { ...event, sessionId: 'other-session', metadata: { usage: {} } };
      for (const listener of finishListeners) {
        listener(event);
        listener(unrelatedEvent);
      }
      return {
        id: input.messageIds.assistant,
        role: 'assistant',
        content,
        source: event.source,
        createdAt: new Date(0).toISOString(),
        ...(delivery === 'response' ? { metadata: { usage } } : {}),
      };
    };
    vi.stubGlobal('electronAPI', { agent: { onFinish, sendMessage } });
    const createMessage = vi.fn(async (_message: ChatMessage, _sessionId: string) => true);

    function Harness() {
      const sessionsRef = useRef([initialSession]);
      const [sessions, setSessionState] = useState(sessionsRef.current);
      const actions = useSessionMessageActions({
        db: { createMessage, updateSession: vi.fn(async () => true) } as never,
        currentSession: sessions[0],
        currentSessionIdRef: useRef(initialSession.id),
        inputRef: useRef('Show cache usage'),
        isApplyingPlanRef: useRef(false),
        respondingSessionIdsRef: useRef(new Set<string>()),
        sessionsRef,
        setDrafts: vi.fn(),
        setSessionResponding: vi.fn(),
        setSessions: (update) => {
          sessionsRef.current = typeof update === 'function' ? update(sessionsRef.current) : update;
          setSessionState(sessionsRef.current);
        },
      });

      return (
        <>
          <button onClick={() => void actions.sendMessage()}>Send</button>
          {sessions[0].messages.map((message) => (
            <MessageBubble key={message.id} message={message} language={language} />
          ))}
        </>
      );
    }

    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await screen.findByText(content);
    expect(createMessage.mock.lastCall).toEqual([
      expect.objectContaining({
        role: 'assistant',
        content,
        source: 'newcc-native',
        metadata: { usage },
      }),
      initialSession.id,
    ]);
    expect(screen.getByText(label)).toBeTruthy();
    expect(finishListeners.size).toBe(0);
  });

  it('preserves turn metadata supplied by Hermes message completion', () => {
    const sessionId = 'hermes-usage-session';
    const initial = {
      ...emptyOriaCoreChatProjection({ state: 'ready', version: 'fixture', commit: 'fixture' }),
      activeSessionId: sessionId,
    };
    const completed = projectOriaCoreEvent(initial, {
      ownerId: 1,
      receivedAt: 1,
      session_id: sessionId,
      type: 'message.complete',
      payload: { text: content, metadata: { usage } },
    });
    const [message] = projectOriaCoreProductMessages(completed.messages, new Date(0));

    expect(message).toMatchObject({ role: 'assistant', content, metadata: { usage } });
    render(<MessageBubble message={message} language="en" />);
    expect(screen.getByText('Cache 80%')).toBeTruthy();
  });
});
