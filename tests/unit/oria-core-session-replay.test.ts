import { OriaCoreTransportClosedError } from '../../electron/modules/oria-engine/shutdown-error';
import { describe, expect, it, vi } from 'vitest';
import { createOriaCoreRuntimeService } from '../../electron/modules/oria-engine/service';
import type { OriaCoreGatewayEvent } from '../../electron/modules/oria-engine/protocol';
import type {
  OriaCoreHostEvent,
  OriaCoreSupervisorPort,
} from '../../electron/modules/oria-engine/service-types';
import {
  emptyOriaCoreChatProjection,
  projectOriaCoreEvent,
} from '../../src/modules/oria-shell/model/projectOriaCoreEvent';
import {
  forgetBotRuntimeSession,
  persistDetachedBotRuntimeEvent,
  readBotRuntimePersistence,
} from '../../src/modules/bot-shell/model/botRuntimePersistence';

const status = { state: 'ready' as const, version: 'test', commit: 'test' };
const row = {
  session_id: 'saved',
  stored_session_id: 'saved',
  workspace_kind: 'projectless',
  project_id: null,
  cwd: null,
  profile: 'work',
  info: { cwd: process.cwd(), profile_name: 'work' },
};
const resume = {
  ...row,
  running: true,
  execution_generation: 1,
  authority_epoch: 7,
  replay_epoch: 'stream',
  last_sequence: 3,
};
function frame(seq: number, type = 'message.delta', text = String(seq)): OriaCoreGatewayEvent {
  return {
    type,
    seq,
    payload: { text },
    session_id: 'saved',
    authority_epoch: 7,
    replay_epoch: 'stream',
    execution_generation: 1,
  };
}

function fixture() {
  let listener!: (event: OriaCoreGatewayEvent) => void;
  const statuses: Parameters<OriaCoreSupervisorPort['onStatus']>[0][] = [];
  const events: OriaCoreHostEvent[] = [];
  const live: OriaCoreHostEvent[] = [];
  const wire = { version: 1, fastPing: true, sessionEventsSince: true, receiptScope: 'owner' };
  const since = vi.fn(async (): Promise<unknown> => ({
    events: [frame(3)],
    latest_seq: 3,
    replay_epoch: 'stream',
    snapshot_required: false,
    truncated: false,
  }));
  const attach = vi.fn(async (): Promise<unknown> => resume);
  attach.mockResolvedValueOnce({
    ...resume,
    running: false,
    execution_generation: 0,
    last_sequence: 0,
  });
  const request = vi.fn(async (method: string, _params: Record<string, unknown>) => {
    if (method === 'session.events.since') return since();
    if (method === 'session.resume') return attach();
    if (method === 'session.list') return { sessions: [row] };
    if (method === 'session.interrupt') return { status: 'interrupted' };
    return {};
  });
  const service = createOriaCoreRuntimeService(
    {
      getStatus: () => ({ ...status, wire }),
      request,
      onGatewayEvent(cb) {
        listener = cb;
        return () => {};
      },
      onStatus(cb) {
        statuses.push(cb);
        return () => {};
      },
    } as OriaCoreSupervisorPort,
    undefined,
    undefined,
    undefined,
    {
      resolveAuthorizedSecretsForExecution: () => ({}),
      redactVaultSecrets: (value) => value.replaceAll('sensitive', '[hidden]'),
    }
  );
  const stream = service.subscribeIpcEvents(4, (batch) => events.push(...[batch].flat()));
  service.onEvent((event) => live.push(event));
  const restart = () => {
    for (const cb of statuses) cb({ ...status, state: 'restarting' });
    for (const cb of statuses) cb({ ...status, wire });
    stream.flush();
    events.length = live.length = 0;
  };
  const start = async () => {
    const [session] = await service.listSessions(4, { profile: 'work' });
    await service.activateSession(4, session.sessionId);
    listener(frame(1, 'message.start'));
    listener(frame(2, 'message.delta', 'sensitive-'));
    return session.sessionId;
  };
  return {
    service,
    request,
    events,
    live,
    wire,
    since,
    attach,
    restart,
    start,
    stream,
    send: (event: OriaCoreGatewayEvent) => listener(event),
  };
}

describe('canonical desktop session replay', () => {
  it('keeps wire offsets separate from redacted UTF-16 display offsets across two reconnects', async () => {
    const f = fixture();
    const id = await f.start();
    const delta = (seq: number, offset: number, text: string) => ({
      ...frame(seq),
      payload: { text, offset, turn_id: 'turn', segment: 0 },
    });
    const replay = (event: OriaCoreGatewayEvent) => ({
      events: [event],
      latest_seq: event.seq,
      replay_epoch: 'stream',
      truncated: false,
      snapshot_required: false,
    });
    f.restart();
    f.since.mockResolvedValueOnce(replay(delta(3, 10, '😀')));
    await f.service.activateSession(4, id);
    f.send(delta(4, 12, '!'));
    f.stream.flush();
    expect(f.events.map((event) => event.payload)).toMatchObject([
      { text: '[hidden]-😀', offset: 0, recovered_prefix: true },
      { text: '!', offset: 11 },
    ]);
    f.restart();
    f.since.mockResolvedValueOnce(replay(delta(5, 13, '?')));
    f.attach.mockResolvedValueOnce({ ...resume, last_sequence: 5 });
    await f.service.activateSession(4, id);
    f.stream.flush();
    expect(f.events.map((event) => event.payload)).toMatchObject([
      { text: '[hidden]-😀!?', offset: 0, recovered_prefix: true },
    ]);
  });

  it('rejects a wire overlap even when its offset equals the masked display length', async () => {
    const f = fixture();
    const id = await f.start();
    f.restart();
    f.since.mockResolvedValueOnce({
      events: [{ ...frame(3), payload: { text: 'overlap', offset: 9 } }],
      latest_seq: 3,
      replay_epoch: 'stream',
      truncated: false,
      snapshot_required: false,
    });
    await f.service.activateSession(4, id);
    f.send(frame(4));
    f.stream.flush();
    expect(f.events).toHaveLength(0);
  });

  it('preserves a contiguous draft across a null tool boundary', async () => {
    const f = fixture();
    const id = await f.start();
    f.send(frame(3, 'message.interim'));
    f.send({ ...frame(4), payload: { text: 'a', offset: 0 } });
    f.send({ ...frame(5), payload: { text: null } });
    f.restart();
    f.since.mockResolvedValueOnce({
      events: [{ ...frame(6), payload: { text: 'b', offset: 1 } }],
      latest_seq: 6,
      replay_epoch: 'stream',
      truncated: false,
      snapshot_required: false,
    });
    f.attach.mockResolvedValueOnce({ ...resume, last_sequence: 6 });
    await f.service.activateSession(4, id);
    f.stream.flush();
    expect(f.events.map((event) => event.payload)).toMatchObject([
      { text: 'ab', recovered_prefix: true },
    ]);
  });

  it('does not let a pending Profile swallow the bound stream of a different Profile with the same stored id', async () => {
    const f = fixture();
    const id = await f.start();
    f.stream.flush();
    f.events.length = 0;
    f.request.mockResolvedValueOnce({ sessions: [{ ...row, profile: 'other' }] });
    const [other] = await f.service.listSessions(5, { profile: 'other' });
    expect(other.sessionId).not.toBe(id);
    f.attach.mockImplementationOnce(async () => {
      f.send(frame(3, 'message.complete', 'done'));
      throw new Error('other unavailable');
    });
    await expect(f.service.activateSession(5, other.sessionId)).rejects.toThrow(
      'other unavailable'
    );
    expect(f.events).toMatchObject([{ type: 'message.complete', session_id: id, ownerId: 4 }]);
    expect(() => f.service.getOwnedSessionCwd(5, id)).toThrow(/does not own/);
  });

  it('sends only the verified gap snapshot to the surviving viewer when the first one leaves during recovery', async () => {
    const f = fixture();
    const id = await f.start();
    await f.service.activateSession(5, id);
    const events: OriaCoreHostEvent[] = [];
    const stream = f.service.subscribeIpcEvents(5, (batch) => events.push(...[batch].flat()));
    const gate = Promise.withResolvers<unknown>();
    f.since.mockReturnValueOnce(gate.promise);
    f.send({ type: 'session.replay_gap', session_id: 'saved', payload: { latest_seq: 3 } });
    await f.service.releaseOwner(4);
    gate.resolve({
      events: [frame(3)],
      latest_seq: 3,
      replay_epoch: 'stream',
      truncated: false,
      snapshot_required: false,
    });
    await vi.waitFor(() => expect(events.length).toBeGreaterThan(0));
    stream.flush();
    expect(events.map(({ type, payload }) => ({ type, payload }))).toMatchObject([
      { type: 'session.replay_gap', payload: { running: true } },
      { type: 'message.delta', payload: { text: '[hidden]-3', recovered_prefix: true } },
    ]);
    expect(() => f.service.getOwnedSessionCwd(4, id)).toThrow(/does not own/);
    stream.dispose();
  });

  it('keeps a completed generation closed to delayed deltas after a durable or live completion', async () => {
    const f = fixture();
    const id = await f.start();
    f.restart();
    f.attach.mockResolvedValueOnce({ ...resume, running: false });
    await f.service.activateSession(4, id);
    f.send(frame(4, 'message.delta', 'old tail'));
    f.send({ ...frame(5, 'message.start'), execution_generation: 2 });
    f.send({ ...frame(6, 'message.delta', 'fresh'), execution_generation: 2 });
    f.send({ ...frame(7, 'message.complete', 'done'), execution_generation: 2 });
    f.send({ ...frame(8, 'message.delta', 'late tail'), execution_generation: 2 });
    f.stream.flush();
    expect(f.events.map((event) => event.payload)).toEqual([
      { text: '5' },
      { text: 'fresh' },
      { text: 'done' },
    ]);
  });

  it('joins replay and the sorted attach window once, scoped to the real durable Profile and IPC display', async () => {
    const f = fixture();
    const id = await f.start();
    f.restart();
    f.since.mockResolvedValueOnce({
      events: [frame(4, 'tool.complete'), frame(3), frame(5, 'approval.request')],
      latest_seq: 5,
      replay_epoch: 'stream',
      truncated: false,
      snapshot_required: false,
    });
    f.attach.mockImplementationOnce(async () => {
      f.send(frame(7));
      f.send(frame(6));
      f.send(frame(6));
      f.send(frame(8));
      expect(f.events).toHaveLength(0);
      return { ...resume, last_sequence: 7 };
    });
    await expect(f.service.activateSession(4, id)).resolves.toEqual({ running: true });
    f.send(frame(8));
    f.send(frame(9));
    f.stream.flush();
    expect(f.request).toHaveBeenCalledWith('session.events.since', {
      session_id: 'saved',
      profile: 'work',
      last_sequence: 2,
      replay_epoch: 'stream',
    });
    expect(f.request.mock.calls.slice(-2).map(([name]) => name)).toEqual([
      'session.events.since',
      'session.resume',
    ]);
    expect(f.events.map(({ payload }) => payload)).toEqual([
      { text: '[hidden]-367', offset: 0, recovered_prefix: true },
      { text: '8' },
      { text: '9' },
    ]);
    expect(f.events.every((event) => event.session_id === id)).toBe(true);
    expect(f.live.map(({ payload }) => payload)).toEqual([{ text: '8' }, { text: '9' }]);
    f.restart();
    await f.service.activateSession(4, id);
    expect(f.request.mock.calls.at(-2)?.[1]).toMatchObject({ last_sequence: 9 });
  });

  it.each([
    'truncated',
    'authority',
    'epoch',
    'gap',
    'owner',
    'generation',
    'query failure',
    'conflicting duplicate',
  ] as const)(
    'uses the run snapshot and history instead of painting a partial reply on %s',
    async (fault) => {
      const f = fixture();
      const id = await f.start();
      f.restart();
      if (fault === 'owner') f.wire.receiptScope = 'new owner';
      if (fault === 'query failure') f.since.mockRejectedValueOnce(new Error('gone'));
      if (fault === 'conflicting duplicate')
        f.since.mockResolvedValueOnce({
          events: [frame(3), frame(3, 'message.delta', 'foreign')],
          latest_seq: 3,
          replay_epoch: 'stream',
          truncated: false,
          snapshot_required: false,
        });
      if (fault === 'truncated')
        f.since.mockResolvedValueOnce({
          events: [frame(3)],
          latest_seq: 3,
          replay_epoch: 'stream',
          truncated: true,
          snapshot_required: true,
        });
      const snapshot = {
        ...resume,
        authority_epoch: fault === 'authority' ? 8 : 7,
        replay_epoch: fault === 'epoch' ? 'another' : 'stream',
        last_sequence: fault === 'gap' ? 4 : 3,
        execution_generation: fault === 'generation' ? 2 : 1,
      };
      f.attach.mockResolvedValueOnce(snapshot);
      await f.service.activateSession(4, id);
      if (fault === 'owner') expect(f.since).not.toHaveBeenCalled();
      f.send({
        ...frame(snapshot.last_sequence + 1),
        authority_epoch: snapshot.authority_epoch,
        replay_epoch: snapshot.replay_epoch,
        execution_generation: snapshot.execution_generation,
      });
      f.stream.flush();
      expect(f.events).toHaveLength(0);
      await f.service.interrupt(4, id);
      expect(f.request).toHaveBeenLastCalledWith(
        'session.interrupt',
        expect.objectContaining({
          session_id: 'saved',
          profile: 'work',
          execution_generation: snapshot.execution_generation,
        })
      );
    }
  );

  it('never exposes events or grants Stop when the returned Profile does not own the request', async () => {
    const f = fixture();
    const id = await f.start();
    f.restart();
    f.attach.mockImplementationOnce(async () => {
      f.send(frame(4, 'message.complete', 'another profile'));
      return { ...resume, info: { cwd: process.cwd(), profile_name: 'another' } };
    });
    await expect(f.service.activateSession(4, id)).rejects.toThrow(/durable owner/);
    await expect(f.service.interrupt(4, id)).rejects.toThrow(/does not own/);
    expect(f.events).toHaveLength(0);
    expect(f.live).toHaveLength(0);
  });

  it('uses the active approvals snapshot after reattaching and never responds to a replayed challenge', async () => {
    const f = fixture();
    const id = await f.start();
    f.restart();
    f.attach.mockImplementationOnce(async () => {
      f.send({
        ...frame(4, 'approval.request'),
        payload: { prompt_id: 'ask', execution_generation: 1 },
      });
      return {
        ...resume,
        last_sequence: 4,
        prompts: [{ kind: 'approval', prompt_id: 'ask', execution_generation: 1 }],
      };
    });
    await f.service.activateSession(4, id);
    expect(f.events.map((event) => event.type)).toEqual(['approval.snapshot.changed']);
    expect(f.request.mock.calls.some(([name]) => name.endsWith('.respond'))).toBe(false);
    expect(f.live).toHaveLength(0);
    f.stream.dispose();
  });

  it('does not infer an active streaming prefix on a cold attach and resumes at the next start', async () => {
    const f = fixture();
    f.attach.mockReset().mockResolvedValue(resume);
    const [session] = await f.service.listSessions(4, { profile: 'work' });
    await f.service.activateSession(4, session.sessionId);
    f.send(frame(4, 'message.delta', 'unanchored'));
    f.send(frame(5, 'message.complete', 'entire answer'));
    f.send({ ...frame(6, 'message.start'), execution_generation: 2 });
    f.send({ ...frame(7, 'message.delta', 'next'), execution_generation: 2 });
    f.stream.flush();
    expect(f.events.map((event) => event.payload)).toEqual([
      { text: 'entire answer' },
      { text: '6' },
      { text: 'next' },
    ]);
    expect(f.since).not.toHaveBeenCalled();
  });

  it('does not send replay RPCs to a peer that did not advertise the feature', async () => {
    const f = fixture();
    f.wire.sessionEventsSince = false;
    const id = await f.start();
    f.restart();
    await f.service.activateSession(4, id);
    f.send({ type: 'message.delta', session_id: 'saved', payload: { text: 'legacy' } });
    f.stream.flush();
    expect(f.events.map((event) => event.payload)).toEqual([{ text: 'legacy' }]);
    expect(f.since).not.toHaveBeenCalled();
  });

  it('does not grant the joining window any authority until warm activation succeeds', async () => {
    const f = fixture();
    const id = await f.start();
    const gate = Promise.withResolvers<unknown>();
    f.request.mockReturnValueOnce(gate.promise);
    const activating = f.service.activateSession(5, id);
    await expect(f.service.interrupt(5, id)).rejects.toThrow(/does not own/);
    f.restart();
    gate.resolve({});
    await expect(activating).rejects.toThrow(/session changed/);
    await expect(f.service.interrupt(5, id)).rejects.toThrow(/does not own/);
  });

  it('drains a real completion newer than the snapshot once and never reopens its approval', async () => {
    const f = fixture();
    const id = await f.start();
    f.restart();
    f.attach.mockImplementationOnce(async () => {
      f.send(frame(4, 'message.complete', 'done'));
      return {
        ...resume,
        prompts: [{ kind: 'clarify', execution_generation: 0, prompt_id: 'old', question: 'Old?' }],
      };
    });
    await expect(f.service.activateSession(4, id)).resolves.toEqual({ running: false });
    f.send(frame(4, 'message.complete', 'done'));
    expect(f.events.map(({ type }) => type)).toEqual([
      'approval.snapshot.changed',
      'message.delta',
      'message.complete',
    ]);
    expect(f.live.map(({ type }) => type)).toEqual(['message.complete']);
  });

  it('does not resume on a closed socket when replay fails before the disconnect notification', async () => {
    const f = fixture();
    const id = await f.start();
    f.restart();
    const error = new OriaCoreTransportClosedError('Gateway socket is closed');
    f.since.mockRejectedValueOnce(error);
    await expect(f.service.activateSession(4, id)).rejects.toBe(error);
    expect(f.attach).toHaveBeenCalledTimes(1);
    expect(f.events).toHaveLength(0);
    f.restart();
    await expect(f.service.activateSession(4, id)).resolves.toEqual({ running: true });
    expect(f.attach).toHaveBeenCalledTimes(2);
  });

  it('discards a second disconnect during the read, without binding the new socket or leaking the draft', async () => {
    const f = fixture();
    const id = await f.start();
    f.restart();
    const gate = Promise.withResolvers<unknown>();
    f.since.mockReturnValueOnce(gate.promise);
    const old = f.service.activateSession(4, id);
    f.send(frame(3));
    f.restart();
    gate.resolve({});
    await expect(old).rejects.toThrow(/connection changed/);
    expect(f.attach).toHaveBeenCalledTimes(1);
    expect(f.events).toHaveLength(0);
    expect(() => f.service.getOwnedSessionCwd(4, id)).toThrow(/does not own/);
  });

  it('keeps a newer attach buffer intact when an old resume settles on the replacement socket', async () => {
    const f = fixture();
    const id = await f.start();
    const stale = Promise.withResolvers<unknown>();
    const current = Promise.withResolvers<unknown>();
    f.restart();
    f.attach.mockReturnValueOnce(stale.promise).mockReturnValueOnce(current.promise);
    const first = f.service.activateSession(4, id);
    await vi.waitFor(() => expect(f.attach).toHaveBeenCalledTimes(2));
    f.restart();
    const second = f.service.activateSession(4, id);
    await vi.waitFor(() => expect(f.attach).toHaveBeenCalledTimes(3));
    f.send(frame(4));
    stale.resolve({ ...resume, running: false, last_sequence: 7 });
    await expect(first).rejects.toThrow(/connection changed/);
    f.send(frame(5));
    current.resolve({ ...resume, last_sequence: 4 });
    await expect(second).resolves.toEqual({ running: true });
    f.send(frame(5));
    f.stream.flush();
    expect(f.events.map((event) => event.payload)).toEqual([
      { text: '[hidden]-34', offset: 0, recovered_prefix: true },
      { text: '5' },
    ]);
  });

  it('does not bind or publish a replay for a released window', async () => {
    const f = fixture();
    const id = await f.start();
    f.restart();
    const gate = Promise.withResolvers<unknown>();
    f.since.mockReturnValueOnce(gate.promise);
    const old = f.service.activateSession(4, id);
    await f.service.releaseOwner(4);
    gate.resolve({});
    await expect(old).rejects.toThrow(/released/);
    expect(f.events).toHaveLength(0);
    expect(f.attach).toHaveBeenCalledTimes(1);
  });

  it('reattaches after fanout overflow on an otherwise healthy socket', async () => {
    const f = fixture();
    await f.start();
    f.stream.flush();
    f.events.length = 0;
    f.send({ type: 'session.replay_gap', session_id: 'saved', payload: { latest_seq: 3 } });
    await vi.waitFor(() => expect(f.events[0]?.type).toBe('session.replay_gap'));
    f.stream.flush();
    expect(f.attach).toHaveBeenCalledTimes(2);
    expect(f.events[1]?.payload).toMatchObject({ text: '[hidden]-3', recovered_prefix: true });
  });

  it('recovers from the last verified prefix if fanout overflows during the replacement attach', async () => {
    const f = fixture();
    const id = await f.start();
    f.restart();
    f.attach.mockImplementationOnce(async () => {
      f.send({ type: 'session.replay_gap', session_id: 'saved', payload: { latest_seq: 4 } });
      return resume;
    });
    f.since.mockResolvedValueOnce({
      events: [frame(3)],
      latest_seq: 3,
      replay_epoch: 'stream',
      truncated: false,
      snapshot_required: false,
    });
    f.since.mockImplementationOnce(async () => {
      const after = Number(f.request.mock.calls.at(-1)?.[1].last_sequence);
      return {
        events: [frame(3), frame(4)].filter((event) => Number(event.seq) > after),
        latest_seq: 4,
        replay_epoch: 'stream',
        truncated: false,
        snapshot_required: false,
      };
    });
    f.attach.mockResolvedValueOnce({ ...resume, last_sequence: 4 });
    await f.service.activateSession(4, id);
    await vi.waitFor(() => expect(f.events[0]?.type).toBe('session.replay_gap'));
    f.stream.flush();
    expect(f.events.map(({ type, payload }) => ({ type, payload }))).toMatchObject([
      { type: 'session.replay_gap', payload: { running: true } },
      { type: 'message.delta', payload: { text: '[hidden]-34', recovered_prefix: true } },
    ]);
  });

  it('uses durable history for a completion between since and attach without replaying execution callbacks', async () => {
    const f = fixture();
    const id = await f.start();
    f.restart();
    f.attach.mockImplementationOnce(async () => {
      f.send(frame(4, 'message.complete', 'done'));
      return { ...resume, running: false, last_sequence: 4 };
    });
    await expect(f.service.activateSession(4, id)).resolves.toEqual({ running: false });
    f.send(frame(4, 'message.complete', 'done'));
    expect(f.events).toHaveLength(0);
    expect(f.live).toHaveLength(0);
  });
});

it('replaces an interrupted Bot draft and a Workbench prefix instead of appending a second copy', () => {
  const id = 'replay-renderer-test';
  const base = { ownerId: 4, receivedAt: Date.now(), session_id: id };
  const delta = { ...base, type: 'message.delta', payload: { text: 'before' } };
  const restored = {
    ...base,
    type: 'message.delta',
    payload: { text: 'before after', recovered_prefix: true, offset: 0 },
  };
  const initial = { ...emptyOriaCoreChatProjection(status), activeSessionId: id };
  const draft = projectOriaCoreEvent(initial, delta);
  expect(projectOriaCoreEvent(draft, restored).streamingText).toBe('before after');
  persistDetachedBotRuntimeEvent(delta);
  persistDetachedBotRuntimeEvent({ ...base, type: 'host.runtime-exit', payload: {} });
  persistDetachedBotRuntimeEvent(restored);
  expect(readBotRuntimePersistence()[id].thread).toMatchObject({
    draft: 'before after',
    running: true,
    messages: [],
  });
  forgetBotRuntimeSession(id);
});
