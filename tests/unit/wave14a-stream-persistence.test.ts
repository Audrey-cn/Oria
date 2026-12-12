import { afterEach, describe, expect, it } from 'vitest';
import {
  persistDetachedBotRuntimeEvent,
  readBotRuntimePersistence,
  resetBotRuntimePersistence,
} from '../../src/modules/bot-shell/model/botRuntimePersistence';
import { reconcileBotHistory } from '../../src/modules/bot-shell/model/botTimeline';
import type { BotMessage, BotThread } from '../../src/modules/bot-shell/model/types';

const emit = (type: string, payload: Record<string, unknown>) =>
  persistDetachedBotRuntimeEvent({
    type,
    payload,
    session_id: 'stream-session',
    receivedAt: Date.now(),
    ownerId: 1,
  });
const thread = () => readBotRuntimePersistence()['stream-session'].thread;
afterEach(resetBotRuntimePersistence);

describe('detached Bot stream identity', () => {
  it('retains safe rate-limit guidance for detached completions without provider details', () => {
    emit('message.start', { turn_id: 'limited' });
    emit('message.complete', {
      turn_id: 'limited',
      status: 'error',
      error_surface: { code: 'rate_limit', retryable: true },
      text: 'private diagnostics',
    });
    expect(thread().messages.at(-1)?.text).toContain('switch models');
    expect(thread().messages.at(-1)?.text).not.toContain('private');
  });

  it.each([
    'message.complete',
    'turn.failed',
    'turn.error',
    'turn.interrupted',
    'turn.completed',
    'error',
  ])('rejects late frames after %s even when no final text was saved', (end) => {
    emit('message.start', { turn_id: 'closed' });
    emit(end, { turn_id: 'closed', status: 'error' });
    for (const type of [
      'tool.complete',
      'tool.progress',
      'message.start',
      'message.delta',
      'thinking.delta',
    ]) {
      emit(type, { turn_id: 'closed', tool_id: 't', text: 'Wrong' });
    }
    expect(thread().running).toBe(false);
    emit('message.start', { turn_id: 'new' });
    emit('message.delta', { turn_id: 'new', offset: 0, text: 'A' });
    emit('tool.complete', {
      turn_id: 'closed',
      tool_id: 't',
      name: 'write_file',
      args: { path: '/demo/closed.md' },
    });
    emit('message.delta', { turn_id: 'closed', offset: 0, text: 'Wrong' });
    emit('turn.error', { turn_id: 'closed' });
    emit('message.delta', { turn_id: 'new', offset: 1, text: 'B' });
    expect(thread()).toMatchObject({
      draft: 'AB',
      running: true,
      draftTurnId: 'new',
      draftToolSteps: [],
      draftArtifactPaths: [],
    });
  });

  it('prevents a superseded start, an earlier epoch or an unowned completion from displacing a new draft', () => {
    function frame(
      seq: number,
      replay_epoch: number,
      type: string,
      payload: Record<string, unknown>
    ) {
      persistDetachedBotRuntimeEvent({
        session_id: 'stream-session',
        type,
        payload,
        receivedAt: Date.now(),
        ownerId: 1,
        ...{ seq, replay_epoch },
      });
    }
    frame(4, 1, 'message.start', { turn_id: 'old' });
    frame(5, 1, 'tool.start', { turn_id: 'old', tool_id: 'stale' });
    frame(1, 2, 'message.start', { turn_id: 'new' });
    frame(6, 1, 'message.start', { turn_id: 'ancient' });
    frame(2, 2, 'message.start', { turn_id: 'old' });
    frame(3, 2, 'message.delta', { turn_id: 'new', text: 'Current' });
    frame(4, 2, 'message.complete', { turn_id: 'other', text: 'Wrong' });
    expect(thread()).toMatchObject({
      draft: 'Current',
      running: true,
      draftTurnId: 'new',
      activeToolIds: [],
      draftToolSteps: [],
    });
  });

  it('deduplicates replay and overlapping ranges using UTF-16 offsets', () => {
    emit('message.start', { turn_id: 'turn', segment: 0 });
    emit('message.delta', { turn_id: 'turn', segment: 0, offset: 0, text: '😀ab' });
    emit('message.delta', { turn_id: 'turn', segment: 0, offset: 0, text: '😀ab' });
    emit('message.delta', { turn_id: 'turn', segment: 0, offset: 2, text: 'abcd' });
    expect(thread().draft).toBe('😀abcd');
  });

  it('buffers future ranges until the UTF-16 gap is covered', () => {
    emit('message.start', { turn_id: 'turn', segment: 0 });
    emit('message.delta', { turn_id: 'turn', segment: 0, offset: 3, text: 'bcd' });
    expect(thread().draft).toBe('');
    emit('message.delta', { turn_id: 'turn', segment: 0, offset: 0, text: '😀a' });
    expect(thread().draft).toBe('😀abcd');
  });

  it('starts a fresh draft on a different turn and keeps replayed starts intact', () => {
    emit('message.start', { turn_id: 'old', segment: 0 });
    emit('message.delta', { turn_id: 'old', segment: 0, offset: 0, text: 'old' });
    emit('message.start', { turn_id: 'old', segment: 0 });
    expect(thread().draft).toBe('old');
    emit('message.start', { turn_id: 'new', segment: 0 });
    emit('message.delta', { turn_id: 'new', segment: 0, offset: 0, text: 'new' });
    expect(thread().draft).toBe('new');
  });

  it('clears hidden-page reasoning and tool details when the runtime exits', () => {
    emit('message.start', { turn_id: 'turn', segment: 0 });
    emit('thinking.delta', { text: 'Checking settings' });
    emit('tool.start', { tool_id: 'read', name: 'read_file' });
    expect(thread().draftReasoning).toBe('Checking settings');
    expect(thread().draftToolSteps?.[0].status).toBe('running');
    emit('host.runtime-exit', {});
    expect(thread().draftReasoning).toBeUndefined();
    expect(thread().draftToolSteps).toEqual([]);
  });

  it('retains turn process details across assistant segments', () => {
    emit('message.start', { turn_id: 'turn', segment: 0 });
    emit('thinking.delta', { text: 'Read the configuration first.' });
    emit('tool.complete', { tool_id: 'read', name: 'read_file' });
    emit('message.interim', { turn_id: 'turn', segment: 0, text: 'Checking.' });
    emit('message.start', { turn_id: 'turn', segment: 1 });
    emit('message.delta', { turn_id: 'turn', segment: 1, offset: 0, text: 'Result' });
    expect(thread().messages).toMatchObject([
      {
        turnId: 'turn',
        segment: 0,
        text: 'Checking.',
        reasoning: 'Read the configuration first.',
        toolSteps: [{ id: 'read', status: 'complete' }],
      },
    ]);
    expect(thread().draftReasoning).toBe('');
    expect(thread().draftToolSteps).toEqual([]);
    expect(thread().draft).toBe('Result');
  });

  it('does not let a replayed older interim erase the newer segment draft', () => {
    emit('message.start', { turn_id: 'turn', segment: 0 });
    emit('message.interim', { turn_id: 'turn', segment: 0, text: 'Checking.' });
    emit('message.delta', { turn_id: 'turn', segment: 1, offset: 0, text: 'New' });
    emit('message.interim', { turn_id: 'turn', segment: 0, text: 'Checking.' });
    emit('message.delta', { turn_id: 'turn', segment: 1, offset: 3, text: ' result' });
    expect(thread().draft).toBe('New result');
  });

  it('recovers native non-streaming reasoning when a hidden turn completes', () => {
    emit('message.start', { turn_id: 'turn', segment: 0 });
    emit('reasoning.available', { text: 'Check settings.' });
    emit('tool.complete', { tool_id: 'read', name: 'read_file' });
    emit('message.complete', { turn_id: 'turn', segment: 0, message_uid: 'final', text: 'Done' });
    const [answer] = reconcileBotHistory(
      [{ id: 'history:f', messageUid: 'final', role: 'assistant', text: 'Done' }],
      { messages: [], loading: false, loaded: true, revision: 1, error: null, ...thread() },
      []
    );
    expect(answer.reasoning).toBe('Check settings.');
    expect(answer.toolSteps).toMatchObject([{ id: 'read', status: 'complete' }]);
  });
});

describe('history snapshot reconciliation', () => {
  const settled = (messages: BotMessage[]): BotThread => ({
    messages,
    draft: '',
    running: false,
    loading: false,
    loaded: true,
    revision: 1,
    error: null,
  });

  it.each([
    '\n\n[Image attached at: /cache/images/oria-1.png]\n[screenshot]',
    '\n\nUser-provided attachment contents:\nFile "report.md":\nPrivate content',
  ])('acknowledges a raced optimistic user by matching its visible prompt', (attachment) => {
    const live = settled([{ id: 'local:1', role: 'user', text: 'Review this', pending: true }]);
    const durable: BotMessage[] = [
      { id: 'history:1', role: 'user', text: `Review this${attachment}` },
    ];
    expect(reconcileBotHistory(durable, { ...live, running: true }, [])).toEqual([
      expect.objectContaining(durable[0]),
    ]);
  });

  it('never exposes a raced interim after a durable final, even before a second history read', () => {
    const live = settled([
      { id: 'event:i', role: 'assistant', text: 'I', turnId: 'turn', segment: 0 },
      { id: 'event:f', role: 'assistant', text: 'F', turnId: 'turn', segment: 1 },
    ]);
    expect(
      reconcileBotHistory(
        [
          { id: 'history:u', role: 'user', text: 'U' },
          { id: 'history:f', role: 'assistant', text: 'F' },
        ],
        live,
        []
      ).map((message) => message.text)
    ).toEqual(['U', 'F']);
  });

  it('keeps process details from every absorbed live message when the durable answer settles', () => {
    const live = settled([
      {
        id: 'event:i',
        messageUid: 'i',
        role: 'assistant',
        text: 'I',
        reasoning: 'Plan',
        toolSteps: [{ id: 'read', name: 'read_file', status: 'complete' }],
      },
      {
        id: 'event:f',
        messageUid: 'f',
        role: 'assistant',
        text: 'F',
        reasoning: 'Verify',
        toolSteps: [{ id: 'write', name: 'write_file', status: 'complete' }],
      },
    ]);
    const [answer] = reconcileBotHistory(
      [
        {
          id: 'history:f',
          messageUid: 'f',
          absorbedMessageUids: ['i'],
          role: 'assistant',
          text: 'Final',
        },
      ],
      live,
      live.messages
    );
    expect(answer.reasoning).toBe('Plan\n\nVerify');
    expect(answer.toolSteps?.map((tool) => tool.id)).toEqual(['read', 'write']);
  });
});
