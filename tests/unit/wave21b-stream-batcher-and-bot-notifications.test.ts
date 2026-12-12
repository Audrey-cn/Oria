import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBotStreamBatcher } from '../../src/modules/bot-shell/hooks/useBotStreamBatcher';
import { notifyBotEventWhenUnfocused } from '../../src/modules/bot-shell/hooks/useBotDesktopNotifications';

describe('Wave 21B: Stream Frame Batcher & Bot Desktop Notifications', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('coalesces high-frequency stream deltas and flushes immediately on control events', () => {
    const flushed: string[][] = [];
    const batcher = createBotStreamBatcher<string>((items) => flushed.push(items), {
      fallbackMs: 250,
    });

    batcher.enqueue('a');
    batcher.enqueue('b');
    batcher.enqueue('c');
    expect(batcher.pendingCount()).toBe(3);

    batcher.flushNow();
    expect(flushed).toEqual([['a', 'b', 'c']]);
    expect(batcher.pendingCount()).toBe(0);

    batcher.enqueue('d');
    vi.advanceTimersByTime(260);
    expect(flushed).toEqual([['a', 'b', 'c'], ['d']]);
    batcher.dispose();
  });

  it('sends desktop notifications only when window is unfocused and skips when focused', () => {
    const show = vi.fn(async () => ({ success: true }));

    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    expect(
      notifyBotEventWhenUnfocused(
        { kind: 'task-complete', botName: 'Oria', body: 'Report ready', sessionId: 's1' },
        'zh',
        { show }
      )
    ).toBe(false);
    expect(show).not.toHaveBeenCalled();

    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    expect(
      notifyBotEventWhenUnfocused(
        { kind: 'approval-request', botName: 'Oria', body: 'Need approval', sessionId: 's1' },
        'zh',
        { show }
      )
    ).toBe(true);
    expect(show).toHaveBeenCalledWith({
      title: 'Oria 需要你的授权',
      body: 'Need approval',
      type: 'approval-request',
      sessionId: 's1',
    });
  });
});
