// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useBotHandoffReturns } from '../../src/modules/bot-shell/hooks/useBotHandoffReturns';
import {
  createHandoffEnvelope,
  handoffReturnSubmissionId,
  handoffTaskMetadata,
} from '../../src/shared/lib/botHandoff';

const env = createHandoffEnvelope({
  kind: 'custody',
  handoffId: 'h1',
  from: { profileId: 'chief', sessionId: 's1' },
  returnTo: { profileId: 'chief', sessionId: 's1' },
});
const cards = [
  { id: 'chief', profile: 'chief', kind: 'direct', displayName: 'Chief' },
  { id: 'dev', profile: 'dev', kind: 'direct', displayName: 'Dev' },
] as never;
const task = (over: Record<string, unknown> = {}) =>
  ({
    id: 't1',
    botId: 'dev',
    title: 'Ship',
    status: 'completed',
    metadata: handoffTaskMetadata(env),
    ...over,
  }) as never;
const store = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
  };
};

describe('useBotHandoffReturns', () => {
  it('injects once for a finished task, even across rerenders', async () => {
    const send = vi.fn().mockResolvedValue(true);
    const storage = store();
    const { rerender } = renderHook(
      (p: { tasks: never[] }) =>
        useBotHandoffReturns({ tasks: p.tasks, cards, language: 'zh', send, storage }),
      { initialProps: { tasks: [task()] as never[] } }
    );
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0][0]).toBe('chief');
    expect(send.mock.calls[0][3]).toBe('s1');
    expect(send.mock.calls[0][2]).toBe(handoffReturnSubmissionId('h1'));
    rerender({ tasks: [task({ updatedAt: 2 })] as never[] });
    rerender({ tasks: [task()] as never[] });
    await new Promise((r) => setTimeout(r, 20));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('ignores running tasks and legacy tasks without an envelope', async () => {
    const send = vi.fn().mockResolvedValue(true);
    renderHook(() =>
      useBotHandoffReturns({
        tasks: [
          task({ status: 'running' }),
          task({ id: 't2', metadata: { delegatedFromBotId: 'chief' } }),
        ],
        cards,
        language: 'en',
        send,
        storage: store(),
      })
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(send).not.toHaveBeenCalled();
  });

  it('does not mark returned when the origin refuses, so it can retry', async () => {
    const send = vi.fn().mockResolvedValue(false);
    const storage = store();
    renderHook(() =>
      useBotHandoffReturns({ tasks: [task()], cards, language: 'en', send, storage })
    );
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(storage.getItem('oria.botHandoff.returned.v1')).toBeNull();
  });
});
