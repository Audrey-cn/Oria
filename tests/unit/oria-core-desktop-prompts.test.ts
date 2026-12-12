import { describe, expect, it, vi } from 'vitest';

import { OriaCoreDesktopPrompts } from '../../electron/modules/oria-engine/desktop-prompts';

describe('standard Gateway desktop prompts', () => {
  it('keeps replayed answers, sequences remaining questions and scopes replies to the original session', async () => {
    const id = 'srq-0123456789ab';
    const emit = vi.fn();
    const respond = vi.fn(() => true);
    const lock = vi
      .fn()
      .mockResolvedValueOnce({ status: 'ok', remaining: ['c'] })
      .mockResolvedValueOnce({ status: 'ok', remaining: [] });
    const prompts = new OriaCoreDesktopPrompts(emit, lock);
    expect(
      prompts.accept('desktop-session', {
        id,
        method: 'clarify',
        params: {
          session_id: 'gateway-session',
          questions: [
            { qid: 'a', question: 'Already answered?' },
            { qid: 'b', question: 'Second question?' },
            { qid: 'c', question: 'Third question?' },
          ],
          answers: { a: 'saved' },
        },
        respond,
      })
    ).toBe(true);
    expect(emit.mock.calls[0][1].payload).toMatchObject({
      question: 'Second question?',
      request_id: `${id}:0`,
    });
    const answer = {
      kind: 'clarify',
      sessionId: 'desktop-session',
      requestId: `${id}:0`,
      answer: 'new',
    } as const;
    await expect(prompts.respond({ ...answer, sessionId: 'other' })).rejects.toThrow();
    await prompts.respond(answer);
    expect(respond).not.toHaveBeenCalled();
    await expect(prompts.respond(answer)).rejects.toThrow();
    await prompts.respond({ ...answer, requestId: `${id}:1`, answer: '' });
    expect(lock.mock.calls).toEqual([
      ['desktop-session', id, 'b', 'new'],
      ['desktop-session', id, 'c', null],
    ]);
    expect(emit.mock.lastCall?.[1]).toMatchObject({
      type: 'host.prompt.withdrawn',
      payload: { request_id: `${id}:1` },
    });
  });

  it('projects only display fields and rejects a reply after session-scoped withdrawal', async () => {
    const id = 'srq-0123456789ab';
    const emit = vi.fn();
    const respond = vi.fn(() => true);
    const prompts = new OriaCoreDesktopPrompts(emit, vi.fn());
    prompts.accept('session', {
      id,
      method: 'secret',
      params: {
        session_id: 'live',
        prompt: 'Token?',
        env_var: 'TOKEN',
        metadata: { private: true },
      },
      respond,
    });
    expect(emit.mock.calls[0][1].payload).toEqual({
      request_id: id,
      prompt: 'Token?',
      env_var: 'TOKEN',
    });
    prompts.withdraw(id, 'other');
    expect(emit).toHaveBeenCalledTimes(1);
    prompts.withdraw(id, 'session');
    await expect(
      prompts.respond({ kind: 'secret', sessionId: 'session', requestId: id, value: 'late' })
    ).rejects.toThrow();
    expect(respond).not.toHaveBeenCalled();
  });

  it.each(['sudo', 'secret'] as const)('keeps %s responses off the event stream', async (kind) => {
    const id = 'srq-0123456789ab';
    const emit = vi.fn();
    const respond = vi.fn(() => true);
    const prompts = new OriaCoreDesktopPrompts(emit, vi.fn());
    prompts.accept('session', {
      id,
      method: kind,
      params: { session_id: 'live', command: 'sudo true', prompt: 'Token?', env_var: 'TOKEN' },
      respond,
    });
    const input = { sessionId: 'session', requestId: id };
    const value = 'test-masked-value';
    await prompts.respond(
      kind === 'sudo' ? { ...input, kind, password: value } : { ...input, kind, value }
    );
    expect(respond).toHaveBeenCalledExactlyOnceWith({ value });
    expect(JSON.stringify(emit.mock.calls)).not.toContain(value);
  });
});
