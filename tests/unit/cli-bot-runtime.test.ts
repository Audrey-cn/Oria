import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cliBotRuntime, resetCliBotRuntime } from '../../src/modules/bot-shell/model/cliBotRuntime';
import type { CliAgentBotApi, CliAgentEvent } from '../../src/types/electron-api-features';

const KEY = 'new-cc-cli-bot-transcripts:v1';
const alpha = 'cli-bot:profile:alpha';
const beta = 'cli-bot:profile:beta';
let listeners: Set<(event: CliAgentEvent) => void>;
let api: CliAgentBotApi;
let sequence: number;
const send = (id = alpha, text = 'First question') =>
  cliBotRuntime.send(id, {
    profile: id === alpha ? 'alpha' : 'beta',
    text,
    backend: { engine: 'codex-cli' },
  });
function emit(type: CliAgentEvent['type'], text?: string, id = alpha, runId?: string) {
  const thread = cliBotRuntime.getThread(id);
  for (const listener of listeners)
    listener({
      runId: runId ?? thread.runId!,
      sessionKey: id,
      engine: 'codex-cli',
      type,
      text,
    });
}
beforeEach(() => {
  localStorage.removeItem(KEY);
  resetCliBotRuntime();
  sequence = 0;
  listeners = new Set();
  api = {
    detect: vi.fn(async () => []),
    run: vi.fn(async () => ({ ok: true, runId: `run-${++sequence}` })),
    cancel: vi.fn(async () => ({ ok: true })),
    onEvent: vi.fn((listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }),
  };
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { cliAgentBot: api } });
});
afterEach(() => {
  resetCliBotRuntime();
  localStorage.removeItem(KEY);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('renderer-owned CLI Bot runtime', () => {
  it('keeps one event subscription for concurrent threads and accepts events without UI listeners', async () => {
    const changed = vi.fn();
    const unsubscribe = cliBotRuntime.subscribe(changed);
    await send();
    await send(beta, 'Other task');
    unsubscribe();
    emit('delta', 'Alpha answer');
    emit('delta', 'Beta answer', beta);
    emit('done');
    expect(cliBotRuntime.getThread(alpha)).toMatchObject({ running: false, stopping: false });
    expect(cliBotRuntime.getThread(alpha).messages.at(-1)?.text).toBe('Alpha answer');
    expect(cliBotRuntime.getThread(beta).messages.at(-1)?.text).toBe('Beta answer');
    expect(cliBotRuntime.getThread(beta).running).toBe(true);
    expect(api.onEvent).toHaveBeenCalledOnce();
    expect(api.cancel).not.toHaveBeenCalled();
  });

  it('restores partial and completed transcripts after renderer restart with no phantom run', async () => {
    await send();
    emit('delta', 'Partially completed');
    resetCliBotRuntime();
    expect(cliBotRuntime.getThread(alpha)).toMatchObject({
      running: false,
      stopping: false,
      runId: null,
    });
    expect(cliBotRuntime.getThread(alpha).messages).toEqual([
      expect.objectContaining({ role: 'user', text: 'First question' }),
      expect.objectContaining({ role: 'assistant', text: 'Partially completed', pending: false }),
    ]);
    await send(alpha, 'Continue');
    expect(vi.mocked(api.run).mock.calls[1][0].prompt).toContain('Partially completed');
  });

  it('replays prior user and assistant turns before the new request', async () => {
    await send();
    emit('delta', 'Previous answer');
    emit('done');
    await send(alpha, 'Continue the previous step');
    const prompt = vi.mocked(api.run).mock.calls[1][0].prompt;
    expect(prompt).toContain('First question');
    expect(prompt).toContain('Previous answer');
    expect(prompt).toMatch(/<conversation-history>[\s\S]*<\/conversation-history>/);
    expect(prompt.endsWith('Continue the previous step')).toBe(true);
    expect(cliBotRuntime.getThread(alpha).messages.at(-1)?.text).toBe('Continue the previous step');
  });

  it('drops the oldest context beyond twelve messages or 24000 characters', async () => {
    for (let i = 0; i < 8; i++) {
      await send(alpha, `question-${i}:` + 'x'.repeat(4000));
      emit('delta', `answer-${i}:` + 'y'.repeat(4000));
      emit('done');
    }
    await send(alpha, 'Next');
    const prompt = vi.mocked(api.run).mock.calls.at(-1)![0].prompt;
    expect(prompt).not.toContain('question-0');
    expect(prompt).not.toContain('question-5');
    expect(prompt).toContain('answer-7');
    expect(prompt.length).toBeLessThan(24500);
  });

  it('caps persisted transcripts by count and UTF-8 bytes per thread', async () => {
    for (let i = 0; i < 105; i++) {
      await send(alpha, `turn-${i}`);
      emit('delta', `answer-${i}`);
      emit('done');
    }
    let stored = JSON.parse(localStorage.getItem(KEY)!)[alpha];
    expect(stored.messages.length).toBe(200);
    expect(JSON.stringify(stored)).not.toContain('turn-0"');
    await send(alpha, 'Large response');
    emit('delta', '汉'.repeat(300_000));
    emit('done');
    stored = JSON.parse(localStorage.getItem(KEY)!)[alpha];
    expect(new TextEncoder().encode(JSON.stringify(stored)).length).toBeLessThanOrEqual(512 * 1024);
    expect(stored.messages.at(-1).text.length).toBeGreaterThan(0);
  });

  it('survives invalid storage and quota errors', async () => {
    localStorage.setItem(KEY, '{broken');
    resetCliBotRuntime();
    expect(cliBotRuntime.getThread(alpha).messages).toEqual([]);
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('Quota exceeded');
    });
    expect(await send()).toBe(true);
    emit('delta', 'Still usable');
    emit('done');
    expect(cliBotRuntime.getThread(alpha).messages.at(-1)?.text).toBe('Still usable');
  });

  it('validates restored messages and clears transient pending flags', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        [alpha]: {
          profile: 'alpha',
          engine: 'codex-cli',
          messages: [
            null,
            { role: 'other', text: 'Invalid' },
            { id: 'reply', role: 'assistant', text: 'Saved', pending: true },
          ],
        },
      })
    );
    resetCliBotRuntime();
    expect(cliBotRuntime.getThread(alpha).messages).toEqual([
      expect.objectContaining({ text: 'Saved', pending: false }),
    ]);
  });

  it('checks a rejected cancel receipt and permits a second stop without unlocking the run', async () => {
    await send();
    vi.mocked(api.cancel).mockResolvedValueOnce({ ok: false });
    expect(await cliBotRuntime.stop(alpha)).toBe(false);
    expect(cliBotRuntime.getThread(alpha)).toMatchObject({ running: true, stopping: false });
    expect(cliBotRuntime.getThread(alpha).error).toMatch(/cancel.*rejected/i);
    expect(await send(alpha, 'Overlap')).toBe(false);
    expect(await cliBotRuntime.stop(alpha)).toBe(true);
    expect(cliBotRuntime.getThread(alpha)).toMatchObject({ running: true, stopping: true });
    emit('done');
    expect(cliBotRuntime.getThread(alpha)).toMatchObject({ running: false, stopping: false });
  });

  it('falls back after five seconds when a cancelled run emits no terminal event', async () => {
    vi.useFakeTimers();
    await send();
    await cliBotRuntime.stop(alpha);
    await vi.advanceTimersByTimeAsync(4999);
    expect(cliBotRuntime.getThread(alpha).running).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(cliBotRuntime.getThread(alpha)).toMatchObject({ running: false, stopping: false });
    expect(cliBotRuntime.getThread(alpha).error).toMatch(/timeout/i);
    expect(cliBotRuntime.getThread(alpha).error).toMatch(/[\u4e00-\u9fff]/);
  });

  it('finishes a stop after the timeout even if its cancellation invoke never resolves', async () => {
    vi.useFakeTimers();
    await send();
    vi.mocked(api.cancel).mockReturnValueOnce(new Promise(() => {}));
    const stopping = cliBotRuntime.stop(alpha);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await Promise.race([stopping, Promise.resolve('still waiting')])).toBe(true);
    expect(cliBotRuntime.getThread(alpha).running).toBe(false);
  });

  it('cancels a late start after the stop timeout without settling a newer run', async () => {
    vi.useFakeTimers();
    let start!: (value: { ok: true; runId: string }) => void;
    vi.mocked(api.run).mockReturnValueOnce(
      new Promise((resolve) => {
        start = resolve;
      })
    );
    const sending = send();
    const stopping = cliBotRuntime.stop(alpha);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await stopping).toBe(true);
    await send(alpha, 'New run');
    start({ ok: true, runId: 'old-run' });
    expect(await sending).toBe(false);
    expect(api.cancel).toHaveBeenCalledWith('old-run');
    expect(cliBotRuntime.getThread(alpha).running).toBe(true);
    expect(cliBotRuntime.getThread(alpha).messages.at(-1)?.text).toBe('New run');
  });

  it('ignores events with a mismatched session or engine even when the run ID matches', async () => {
    await send();
    for (const listener of listeners) {
      listener({ runId: 'run-1', sessionKey: beta, engine: 'codex-cli', type: 'done' });
      listener({ runId: 'run-1', sessionKey: alpha, engine: 'claude-code', type: 'done' });
    }
    expect(cliBotRuntime.getThread(alpha).running).toBe(true);
    emit('done');
    expect(cliBotRuntime.getThread(alpha).running).toBe(false);
  });

  it('retains a profile when cancellation fails and clears it only after a successful stop', async () => {
    await send();
    await send(beta, 'Keep this');
    vi.mocked(api.cancel).mockResolvedValueOnce({ ok: false });
    expect(await cliBotRuntime.removeProfile('alpha')).toBe(false);
    expect(cliBotRuntime.getThread(alpha).messages).toHaveLength(1);
    const deleting = cliBotRuntime.removeProfile('alpha');
    await Promise.resolve();
    emit('done');
    expect(await deleting).toBe(true);
    expect(cliBotRuntime.getThread(alpha).messages).toEqual([]);
    expect(cliBotRuntime.getThread(beta).running).toBe(true);
    expect(JSON.parse(localStorage.getItem(KEY)!)[alpha]).toBeUndefined();
  });

  it('clears idle history without disturbing other threads', async () => {
    await send();
    emit('done');
    await send(beta, 'Keep this');
    cliBotRuntime.clear(alpha);
    expect(cliBotRuntime.getThread(alpha).messages).toEqual([]);
    expect(cliBotRuntime.getThread(beta).running).toBe(true);
  });
});
