import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';

import { buildOriaCoreActivitySnapshot } from '../../src/modules/oria-shell/model/oriaCoreActivityAdapter';
import { MessageBubble } from '../../src/modules/chat-shell/components/MessageBubble';
import {
  emptyOriaCoreChatProjection,
  projectOriaCoreEvent,
  projectOriaCoreReaction,
  replayBufferedPendingPrompt,
} from '../../src/modules/oria-shell/model/projectOriaCoreEvent';

const readyStatus = {
  state: 'ready' as const,
  version: 'fixture-version' as const,
  commit: 'fixture-commit' as const,
};

const event = (type: string, payload: unknown, receivedAt = 1) => ({
  ownerId: 1,
  receivedAt,
  type,
  payload,
  session_id: 's1',
});

describe('Hermes event projection', () => {
  it('uses native completion status and preserves approval records', () => {
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: 's1' };
    state = projectOriaCoreEvent(state, event('message.delta', { text: 'hel' }));
    state = projectOriaCoreEvent(
      state,
      event('message.complete', { text: 'hello', status: 'interrupted' }, 2)
    );
    expect(state.streamingText).toBe('');
    expect(state.activeTurnStatus).toBe('interrupted');
    expect(state.messages.at(-1)?.content).toBe('hello');
    expect(state.messages.at(-1)?.timestamp).toBe(new Date(2).toISOString());

    state = projectOriaCoreEvent(
      state,
      event(
        'approval.request',
        {
          approval_id: 'approval-1',
          command: 'git status',
          description: 'dangerous command',
          choices: ['once', 'deny'],
          created_at: 1,
          expires_at: 2,
          status: 'pending',
        },
        3
      )
    );
    expect(state.approvalsBySession.s1?.['approval-1']).toMatchObject({
      approvalId: 'approval-1',
      sessionId: 's1',
      status: 'pending',
    });
    expect(state.pendingPrompt).toBeNull();

    state = projectOriaCoreEvent(
      state,
      event('approval.resolved', {
        approval_id: 'approval-1',
        status: 'denied',
        choice: 'deny',
      })
    );
    expect(state.approvalsBySession.s1?.['approval-1']?.status).toBe('denied');
  });

  it('keeps clarify, sudo, and secret requests distinct', () => {
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: 's1' };
    state = projectOriaCoreEvent(
      state,
      event('clarify.request', { request_id: 'c1', question: 'Which?', choices: ['A', 'B'] })
    );
    expect(state.pendingPrompt).toMatchObject({ kind: 'clarify', requestId: 'c1' });
    state = projectOriaCoreEvent(state, event('sudo.request', { request_id: 'u1' }));
    expect(state.pendingPrompt).toMatchObject({ kind: 'sudo', requestId: 'u1' });
    state = projectOriaCoreEvent(
      state,
      event('secret.request', { request_id: 'k1', env_var: 'TOKEN', prompt: 'Token' })
    );
    expect(state.pendingPrompt).toMatchObject({ kind: 'secret', requestId: 'k1' });
  });

  it('keeps a terminal approval when resolution arrives before its request', () => {
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: 's1' };
    const publicPayload = {
      approval_id: 'approval-early',
      command: 'redacted command',
      description: 'dangerous operation',
      choices: ['once', 'deny'],
      created_at: 1,
      expires_at: 2,
    };
    state = projectOriaCoreEvent(
      state,
      event('approval.resolved', {
        ...publicPayload,
        status: 'denied',
        choice: 'deny',
      })
    );
    state = projectOriaCoreEvent(
      state,
      event('approval.request', { ...publicPayload, status: 'pending' }, 2)
    );

    expect(state.approvalsBySession.s1?.['approval-early']).toMatchObject({
      status: 'denied',
      choice: 'deny',
      command: 'redacted command',
    });
  });

  it('projects tool lifecycle without turning failures into success', () => {
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: 's1' };
    state = projectOriaCoreEvent(
      state,
      event('tool.start', { tool_id: 't1', name: 'terminal', preview: 'npm test' })
    );
    state = projectOriaCoreEvent(
      state,
      event('tool.progress', { tool_id: 't1', name: 'terminal', preview: 'running' }, 2)
    );
    state = projectOriaCoreEvent(
      state,
      event('tool.complete', { tool_id: 't1', name: 'terminal', result: 'failed' }, 3)
    );
    expect(state.tools).toHaveLength(1);
    expect(state.tools[0]).toMatchObject({ id: 't1', name: 'terminal', status: 'complete' });

    state = projectOriaCoreEvent(
      state,
      event('message.complete', { text: 'failed', status: 'error', error: 'boom' }, 4)
    );
    expect(state.activeTurnStatus).toBe('error');
    expect(state.messages.at(-1)?.status).toBe('error');
    expect(state.messages.at(-1)?.timestamp).toBe(new Date(4).toISOString());
  });

  it.each(['disconnect', 'idle gap', 'interrupted turn'])(
    'keeps an unconfirmed file write out of completed operations after %s',
    (mode) => {
      const initial = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: 's1' };
      const started = projectOriaCoreEvent(
        initial,
        event('tool.start', {
          tool_id: 'write',
          name: 'write_file',
          args: { path: '/tmp/fixture.txt' },
        })
      );
      const interrupted = projectOriaCoreEvent(
        started,
        mode === 'disconnect'
          ? {
              ...event('host.runtime-exit', { status: 'reconnecting' }, 2),
              transportFailure: { code: 'ORIA_CORE_TRANSPORT_CLOSED', message: 'closed' },
            }
          : mode === 'idle gap'
            ? event('session.replay_gap', { running: false }, 2)
            : event('message.complete', { status: 'interrupted' }, 2)
      );
      expect(interrupted.tools[0]?.status).toBe('interrupted');
      const snapshot = buildOriaCoreActivitySnapshot('s1', interrupted.tools, []);
      expect(snapshot.events[0]).toMatchObject({ executionStatus: 'interrupted' });
      expect(snapshot.events[0]?.turnItem).toBeUndefined();
      expect(snapshot.runBlocks[0]?.status).toBe('error');
      const late = projectOriaCoreEvent(
        interrupted,
        event('tool.complete', { tool_id: 'write', result: 'verified' }, 3)
      );
      expect(late.tools[0]).toMatchObject({ status: 'complete', result: 'verified' });
      expect(late.activeTurnStatus).toBe(interrupted.activeTurnStatus);
    }
  );

  it('allows new progress after the owner confirms the interrupted tool is still running', () => {
    const initial = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: 's1' };
    const started = projectOriaCoreEvent(
      initial,
      event('tool.start', { tool_id: 'write', name: 'write_file' })
    );
    const gap = projectOriaCoreEvent(started, event('session.replay_gap', {}, 2));
    expect(gap.tools[0]?.status).toBe('interrupted');
    const resumed = projectOriaCoreEvent(gap, event('session.replay_gap', { running: true }, 3));
    const progress = projectOriaCoreEvent(resumed, event('tool.progress', { tool_id: 'write' }, 4));
    expect(progress.activeTurnStatus).toBe('running');
    expect(progress.tools[0]?.status).toBe('running');
    expect(progress.tools).toHaveLength(1);
  });

  it('projects runtime exit as interrupted and updates native session titles', () => {
    let state = {
      ...emptyOriaCoreChatProjection(readyStatus),
      activeSessionId: 'live-s1',
      activeTurnStatus: 'running' as const,
      sessions: [
        {
          sessionId: 'live-s1',
          storedSessionId: 'stored-s1',
          title: null,
          cwd: '/tmp',
          profile: null,
          updatedAt: null,
          semanticArchive: null,
        },
      ],
    };
    state = projectOriaCoreEvent(state, {
      ...event('session.title', { session_id: 'stored-s1', title: 'Native title' }),
      session_id: 'live-s1',
    });
    expect(state.sessions[0]?.title).toBe('Native title');
    state = projectOriaCoreEvent(state, event('host.runtime-exit', { status: 'interrupted' }, 2));
    expect(state.activeTurnStatus).toBe('interrupted');
    expect(state.status.state).toBe('crashed');
  });

  it('projects reactions only onto the Hermes row named by the session event', () => {
    const state = {
      ...emptyOriaCoreChatProjection(readyStatus),
      activeSessionId: 's1',
      messages: [
        { id: 'react-target', rowId: 42, role: 'assistant' as const, content: 'same text' },
        { id: 'same-content', rowId: 43, role: 'assistant' as const, content: 'same text' },
      ],
    };
    const reaction = event('message.reaction', {
      row_id: 42,
      reactions: [{ emoji: '👍', author: 'agent', at: 1_786_407_600 }],
    });

    expect(projectOriaCoreReaction(state, reaction).messages).toEqual([
      expect.objectContaining({
        id: 'react-target',
        reactions: [{ emoji: '👍', author: 'agent', at: 1_786_407_600 }],
      }),
      expect.objectContaining({ id: 'same-content', rowId: 43 }),
    ]);
    expect(
      projectOriaCoreReaction(
        state,
        event('message.reaction', { row_id: 42, reactions: [{ emoji: 'x' }] })
      )
    ).toBe(state);
    expect(projectOriaCoreReaction(state, { ...reaction, session_id: 's2' })).toBe(state);
  });

  it('renders projected durable reactions without adding reaction controls', () => {
    const markup = renderToStaticMarkup(
      createElement(MessageBubble, {
        language: 'en',
        message: {
          id: 'hermes-row-42',
          role: 'user',
          content: 'done',
          timestamp: new Date('2026-08-11T00:00:00.000Z'),
          oriaCoreRowId: 42,
          reactions: [
            { emoji: '👍', author: 'agent', at: 1_786_407_600 },
            { emoji: '✅', author: 'user', at: 1_786_407_601 },
          ],
        },
      })
    );

    expect(markup).toContain('data-oria-core-message-reactions');
    expect(markup).toContain('👍');
    expect(markup).toContain('✅');
    expect(markup).not.toContain('data-oria-core-add-reaction');
  });
});

describe('Hermes interim sealing and settle/dedup', () => {
  // 对齐 Codex interim-sealing.test.tsx
  // (apps/desktop/src/app/session/hooks/use-message-stream/interim-sealing.test.tsx)。
  const baseState = () => ({
    ...emptyOriaCoreChatProjection(readyStatus),
    activeSessionId: 's1',
  });

  const assistants = (state: ReturnType<typeof baseState>) =>
    state.messages.filter((m) => m.role === 'assistant');

  it('seals message.interim as its own bubble marked interim', () => {
    let state = baseState();
    state = projectOriaCoreEvent(state, event('message.delta', { text: 'streaming' }));
    state = projectOriaCoreEvent(state, event('message.interim', { text: 'streaming' }, 2));

    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]).toMatchObject({
      role: 'assistant',
      content: 'streaming',
      interim: true,
    });
    expect(state.streamingText).toBe('');
    expect(state.interimBoundaryPending).toBe(true);
    expect(state.activeTurnStatus).toBe('running');
  });

  it('ignores malformed message.interim payload', () => {
    let state = baseState();
    state = projectOriaCoreEvent(state, event('message.interim', { text: '' }));
    expect(state.messages).toHaveLength(0);
    expect(state.interimBoundaryPending).toBe(false);

    state = projectOriaCoreEvent(state, event('message.interim', {}));
    expect(state.messages).toHaveLength(0);
    expect(state.interimBoundaryPending).toBe(false);
  });

  it('settles identical final onto interim instead of duplicating (#63679)', () => {
    let state = baseState();
    state = projectOriaCoreEvent(state, event('message.interim', { text: 'same reply' }, 1));
    state = projectOriaCoreEvent(state, event('message.complete', { text: 'same reply' }, 2));

    expect(assistants(state)).toHaveLength(1);
    expect(assistants(state)[0]?.content).toBe('same reply');
    expect(assistants(state)[0]?.interim).toBe(false);
    expect(state.interimBoundaryPending).toBe(false);
  });

  it('settles prefix-extended final onto interim (final starts with interim)', () => {
    let state = baseState();
    state = projectOriaCoreEvent(state, event('message.interim', { text: 'partial' }, 1));
    state = projectOriaCoreEvent(
      state,
      event('message.complete', { text: 'partial answer continued' }, 2)
    );

    expect(assistants(state)).toHaveLength(1);
    expect(assistants(state)[0]?.content).toBe('partial answer continued');
    expect(assistants(state)[0]?.interim).toBe(false);
  });

  it('settles when final is a prefix of interim (existingText startsWith finalText)', () => {
    let state = baseState();
    state = projectOriaCoreEvent(
      state,
      event('message.interim', { text: 'partial answer continued' }, 1)
    );
    state = projectOriaCoreEvent(state, event('message.complete', { text: 'partial' }, 2));

    expect(assistants(state)).toHaveLength(1);
    expect(assistants(state)[0]?.content).toBe('partial');
    expect(assistants(state)[0]?.interim).toBe(false);
  });

  it('appends a genuinely different final as its own bubble (two real segments)', () => {
    let state = baseState();
    state = projectOriaCoreEvent(
      state,
      event('message.interim', { text: 'let me check the files' }, 1)
    );
    state = projectOriaCoreEvent(state, event('message.complete', { text: 'the answer is 42' }, 2));

    expect(assistants(state)).toHaveLength(2);
    expect(assistants(state)[0]?.content).toBe('let me check the files');
    expect(assistants(state)[0]?.interim).toBe(true);
    expect(assistants(state)[1]?.content).toBe('the answer is 42');
    expect(assistants(state)[1]?.interim).toBeFalsy();
  });

  it('resumes streaming after interim seal (delta accumulates fresh)', () => {
    let state = baseState();
    state = projectOriaCoreEvent(state, event('message.interim', { text: 'first' }, 1));
    state = projectOriaCoreEvent(state, event('message.delta', { text: 'second' }, 2));

    expect(state.streamingText).toBe('second');
    expect(state.interimBoundaryPending).toBe(true);
  });

  it('MessageBubble hides copy/branch buttons on interim bubbles', () => {
    const interimMarkup = renderToStaticMarkup(
      createElement(MessageBubble, {
        language: 'en',
        message: {
          id: 'interim-1',
          role: 'assistant',
          content: 'interim text',
          timestamp: new Date('2026-08-29T00:00:00.000Z'),
          interim: true,
        },
        onBranchToNewChat: () => {},
      })
    );
    const interimButtons = interimMarkup.match(/<button/g) ?? [];
    expect(interimButtons).toHaveLength(0);
    expect(interimMarkup).not.toContain('aria-label="Copy"');

    const finalMarkup = renderToStaticMarkup(
      createElement(MessageBubble, {
        language: 'en',
        message: {
          id: 'final-1',
          role: 'assistant',
          content: 'final text',
          timestamp: new Date('2026-08-29T00:00:00.000Z'),
        },
        onBranchToNewChat: () => {},
      })
    );
    const finalButtons = finalMarkup.match(/<button/g) ?? [];
    expect(finalButtons).toHaveLength(2);
    expect(finalMarkup).toContain('aria-label="Copy"');
  });
});

describe('Hermes regression: no duplicate bubbles across turns', () => {
  const baseState = () => ({
    ...emptyOriaCoreChatProjection(readyStatus),
    activeSessionId: 's1',
  });

  const assistants = (state: ReturnType<typeof baseState>) =>
    state.messages.filter((m) => m.role === 'assistant');

  it('a plain turn (delta + complete, no interim) yields exactly one bubble', () => {
    let state = baseState();
    state = projectOriaCoreEvent(state, event('message.delta', { text: 'hello' }));
    state = projectOriaCoreEvent(state, event('message.delta', { text: ' world' }, 2));
    state = projectOriaCoreEvent(state, event('message.complete', { text: 'hello world' }, 3));

    expect(assistants(state)).toHaveLength(1);
    expect(assistants(state)[0]?.content).toBe('hello world');
    expect(assistants(state)[0]?.interim).toBeFalsy();
  });

  it('two consecutive turns (no interim) produce two distinct bubbles, not settle onto each other', () => {
    let state = baseState();
    // Turn 1
    state = projectOriaCoreEvent(state, event('message.delta', { text: 'reply 1' }));
    state = projectOriaCoreEvent(state, event('message.complete', { text: 'reply 1' }, 2));
    // Turn 2 (new user prompt would reset streamingText in real flow)
    state = projectOriaCoreEvent(state, event('message.delta', { text: 'reply 2' }, 3));
    state = projectOriaCoreEvent(state, event('message.complete', { text: 'reply 2' }, 4));

    expect(assistants(state)).toHaveLength(2);
    expect(assistants(state)[0]?.content).toBe('reply 1');
    expect(assistants(state)[1]?.content).toBe('reply 2');
    // Neither should carry interim — both are finals, both show buttons.
    expect(assistants(state)[0]?.interim).toBeFalsy();
    expect(assistants(state)[1]?.interim).toBeFalsy();
  });

  it('interim sealed then complete with continuation delta settles to one bubble (no dup)', () => {
    let state = baseState();
    state = projectOriaCoreEvent(state, event('message.delta', { text: 'partial' }));
    state = projectOriaCoreEvent(state, event('message.interim', { text: 'partial' }, 2));
    // After interim, streaming resumes fresh.
    state = projectOriaCoreEvent(state, event('message.delta', { text: ' answer' }, 3));
    state = projectOriaCoreEvent(state, event('message.complete', { text: 'partial answer' }, 4));

    expect(assistants(state)).toHaveLength(1);
    expect(assistants(state)[0]?.content).toBe('partial answer');
    expect(assistants(state)[0]?.interim).toBe(false);
  });

  it('multiple interims then a distinct final produce N+1 bubbles, only the last shows buttons', () => {
    let state = baseState();
    state = projectOriaCoreEvent(state, event('message.interim', { text: 'commentary 1' }, 1));
    state = projectOriaCoreEvent(state, event('message.interim', { text: 'commentary 2' }, 2));
    state = projectOriaCoreEvent(state, event('message.complete', { text: 'final answer' }, 3));

    expect(assistants(state)).toHaveLength(3);
    expect(assistants(state)[0]?.interim).toBe(true);
    expect(assistants(state)[1]?.interim).toBe(true);
    expect(assistants(state)[2]?.interim).toBeFalsy();
    expect(assistants(state)[2]?.content).toBe('final answer');
  });

  it('interim then complete with empty payload promotes the interim to final (no dup, no orphan)', () => {
    // Edge case: message.complete carries no text and streamingText was cleared
    // by message.interim. The sealed interim bubble is promoted to final
    // (clears `interim`, keeps content, regains action footer) — no duplicate,
    // no orphaned button-less bubble. 对齐 Codex "don't wipe visible text".
    let state = baseState();
    state = projectOriaCoreEvent(state, event('message.delta', { text: 'sealed text' }));
    state = projectOriaCoreEvent(state, event('message.interim', { text: 'sealed text' }, 2));
    state = projectOriaCoreEvent(state, event('message.complete', {}, 3));

    expect(assistants(state)).toHaveLength(1);
    expect(assistants(state)[0]?.content).toBe('sealed text');
    expect(assistants(state)[0]?.interim).toBe(false);
  });
});

describe('pending prompt buffering (R11-D06 first-send race)', () => {
  const clarify = (requestId: string, question: string, receivedAt = 1) =>
    event('clarify.request', { request_id: requestId, question }, receivedAt);

  it('replays a clarify request that arrived before its session was active', () => {
    // The gateway emits clarify.request in the same tick as the prompt.submit
    // response, BEFORE commitCreatedConversation commits the created session
    // as active. Pre-fix the request was dropped forever — the turn stayed
    // Running/Thinking… with no prompt (the r11 Mac symptom).
    let state = emptyOriaCoreChatProjection(readyStatus); // activeSessionId: null
    state = projectOriaCoreEvent(state, clarify('c1', 'Which environment?'));
    expect(state.pendingPrompt).toBeNull();
    expect(state.pendingPromptBuffer.s1).toMatchObject({ kind: 'clarify', requestId: 'c1' });

    // Activation commit for the created conversation (what
    // commitCreatedConversation does) replays the buffered request.
    state = replayBufferedPendingPrompt({ ...state, activeSessionId: 's1' }, 's1');
    expect(state.pendingPrompt).toMatchObject({
      kind: 'clarify',
      requestId: 'c1',
      sessionId: 's1',
    });
    expect(state.pendingPrompt?.payload).toMatchObject({ question: 'Which environment?' });
    // Consumed once — its lifecycle is owned by pendingPrompt from here.
    expect(state.pendingPromptBuffer).toEqual({});
  });

  it('keeps only the latest buffered request per session', () => {
    let state = emptyOriaCoreChatProjection(readyStatus);
    state = projectOriaCoreEvent(state, clarify('c1', 'first'));
    state = projectOriaCoreEvent(state, clarify('c2', 'second', 2));
    state = replayBufferedPendingPrompt({ ...state, activeSessionId: 's1' }, 's1');
    expect(state.pendingPrompt).toMatchObject({ requestId: 'c2' });
  });

  it('retires a buffered request when its turn completes while inactive', () => {
    let state = emptyOriaCoreChatProjection(readyStatus);
    state = projectOriaCoreEvent(state, clarify('c1', 'Which environment?'));
    state = projectOriaCoreEvent(
      state,
      event('message.complete', { text: 'done', status: 'complete' }, 2)
    );
    expect(state.pendingPromptBuffer).toEqual({});
    state = replayBufferedPendingPrompt({ ...state, activeSessionId: 's1' }, 's1');
    expect(state.pendingPrompt).toBeNull();
  });

  it('clears every buffered request when the runtime exits', () => {
    let state = emptyOriaCoreChatProjection(readyStatus);
    state = projectOriaCoreEvent(state, clarify('c1', 'Which environment?'));
    state = projectOriaCoreEvent(state, event('host.runtime-exit', {}, 2));
    expect(state.pendingPromptBuffer).toEqual({});
    state = replayBufferedPendingPrompt({ ...state, activeSessionId: 's1' }, 's1');
    expect(state.pendingPrompt).toBeNull();
  });

  it('projects directly for the active session and never buffers', () => {
    let state = { ...emptyOriaCoreChatProjection(readyStatus), activeSessionId: 's1' };
    state = projectOriaCoreEvent(state, clarify('c1', 'Which environment?'));
    expect(state.pendingPrompt).toMatchObject({ requestId: 'c1' });
    expect(state.pendingPromptBuffer).toEqual({});
    // The existing contract still holds: a completed turn clears the prompt.
    state = projectOriaCoreEvent(
      state,
      event('message.complete', { text: 'done', status: 'complete' }, 2)
    );
    expect(state.pendingPrompt).toBeNull();
    expect(state.pendingPromptBuffer).toEqual({});
  });
});
