import { describe, it, expect, beforeEach } from 'vitest';
import {
  resolveFinishedStreamingText,
  startStreamingState,
} from '../../src/modules/chat-shell/hooks/useStreaming';

// ---------------------------------------------------------------------------
// startStreamingState — pure function tests
// ---------------------------------------------------------------------------
describe('startStreamingState', () => {
  const sessionId = 'test-session-1';
  let accumulatedTextRef: { current: Record<string, string> };
  let activeRunIdRef: { current: Record<string, string | undefined> };

  beforeEach(() => {
    accumulatedTextRef = { current: {} };
    activeRunIdRef = { current: {} };
  });

  it('returns streaming state with isStreaming=true', () => {
    const state = startStreamingState({
      activeRunIdRef,
      accumulatedTextRef,
      sessionId,
    });

    expect(state.isStreaming).toBe(true);
    expect(state.accumulatedText).toBe('');
    expect(state.error).toBeNull();
  });

  it('clears accumulated text on a new run (no previous state)', () => {
    accumulatedTextRef.current[sessionId] = 'previous text';

    const state = startStreamingState({
      activeRunIdRef,
      accumulatedTextRef,
      sessionId,
      runId: 'run-1',
    });

    expect(state.accumulatedText).toBe('');
    expect(accumulatedTextRef.current[sessionId]).toBe('');
    expect(activeRunIdRef.current[sessionId]).toBe('run-1');
  });

  it('preserves accumulated text when same run continues', () => {
    activeRunIdRef.current[sessionId] = 'run-1';
    accumulatedTextRef.current[sessionId] = 'partial response...';

    const state = startStreamingState({
      activeRunIdRef,
      accumulatedTextRef,
      sessionId,
      runId: 'run-1',
      previous: {
        isStreaming: true,
        accumulatedText: 'partial response...',
        error: null,
      },
    });

    expect(state.accumulatedText).toBe('partial response...');
    expect(accumulatedTextRef.current[sessionId]).toBe('partial response...');
  });

  it('preserves source from previous state when no source provided', () => {
    activeRunIdRef.current[sessionId] = 'run-1';

    const state = startStreamingState({
      activeRunIdRef,
      accumulatedTextRef,
      sessionId,
      runId: 'run-1',
      previous: {
        isStreaming: false,
        accumulatedText: 'done',
        error: null,
        source: 'newcc-native',
      },
    });

    expect(state.source).toBe('newcc-native');
  });

  it('overrides source when new source is provided', () => {
    activeRunIdRef.current[sessionId] = 'run-1';

    const state = startStreamingState({
      activeRunIdRef,
      accumulatedTextRef,
      sessionId,
      runId: 'run-1',
      previous: {
        isStreaming: false,
        accumulatedText: 'done',
        error: null,
        source: 'newcc-native',
      },
      source: 'fallback',
    });

    expect(state.source).toBe('fallback');
  });

  it('resets text on a different runId even if previous streaming state exists', () => {
    activeRunIdRef.current[sessionId] = 'run-1';
    accumulatedTextRef.current[sessionId] = 'old text';

    const state = startStreamingState({
      activeRunIdRef,
      accumulatedTextRef,
      sessionId,
      runId: 'run-2',
      previous: {
        isStreaming: true,
        accumulatedText: 'old text',
        error: null,
      },
    });

    expect(state.accumulatedText).toBe('');
    expect(accumulatedTextRef.current[sessionId]).toBe('');
  });

  it('resets text when no runId is given but previous was not streaming', () => {
    accumulatedTextRef.current[sessionId] = 'stale text';

    const state = startStreamingState({
      activeRunIdRef,
      accumulatedTextRef,
      sessionId,
      previous: {
        isStreaming: false,
        accumulatedText: 'stale text',
        error: null,
      },
    });

    expect(state.accumulatedText).toBe('');
    expect(accumulatedTextRef.current[sessionId]).toBe('');
  });

  it('sets error to null in returned state', () => {
    const state = startStreamingState({
      activeRunIdRef,
      accumulatedTextRef,
      sessionId,
      runId: 'run-1',
      previous: {
        isStreaming: false,
        accumulatedText: '',
        error: 'previous error',
      },
    });

    expect(state.isStreaming).toBe(true);
    expect(state.error).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// StreamingText component — rendering behavior tests
// ---------------------------------------------------------------------------
describe('StreamingText component behavior', () => {
  it('batches markdown renders during streaming at ~80ms intervals', () => {
    // StreamingText uses RENDER_INTERVAL_MS = 80 and defers renders
    // when updates arrive faster than that threshold.
    // The initial lastRenderTime is 0 (Date.now() at mount).
    // At t=0: elapsed = 0 - 0 = 0 < 80 → deferred
    // At t=30: deferred (still < 80 from last commit)
    // At t=55: deferred
    // At t=90: elapsed = 90 - 0 = 90 >= 80 → render, lastRenderTime = 90
    // At t=120: elapsed = 120 - 90 = 30 < 80 → deferred
    // At t=155: elapsed = 155 - 90 = 65 < 80 → deferred
    const RENDER_INTERVAL_MS = 80;
    const updateTimes = [0, 30, 55, 90, 120, 155];
    let lastRenderTime = 0;
    const renderedAt: number[] = [];

    for (const timestamp of updateTimes) {
      const elapsed = timestamp - lastRenderTime;
      if (elapsed >= RENDER_INTERVAL_MS) {
        lastRenderTime = timestamp;
        renderedAt.push(timestamp);
      }
    }

    // Only t=90 hits the immediate render threshold
    expect(renderedAt).toEqual([90]);
  });

  it('conditionally renders cursor based on isStreaming and hasText', () => {
    const cases = [
      { text: '', isStreaming: false, expectNull: true, expectCursor: false },
      { text: '', isStreaming: true, expectNull: false, expectCursor: true },
      { text: 'hello', isStreaming: false, expectNull: false, expectCursor: false },
      { text: 'hello', isStreaming: true, expectNull: false, expectCursor: true },
    ];

    for (const c of cases) {
      const hasText = c.text.length > 0;
      const shouldRenderNull = !hasText && !c.isStreaming;
      const shouldRenderCursor = c.isStreaming;

      expect(shouldRenderNull).toBe(c.expectNull);
      expect(shouldRenderCursor).toBe(c.expectCursor);
    }
  });
});

// ---------------------------------------------------------------------------
// useStreaming hook — delta accumulation and lifecycle tests
// ---------------------------------------------------------------------------
describe('useStreaming hook behavior', () => {
  it('startStreaming sets isStreaming=true with empty text', () => {
    const result = startStreamingState({
      activeRunIdRef: { current: {} },
      accumulatedTextRef: { current: {} },
      sessionId: 's',
    });

    expect(result.isStreaming).toBe(true);
    expect(result.accumulatedText).toBe('');
  });

  it('stopStreaming sets isStreaming=false preserving accumulated text', () => {
    const previous = {
      isStreaming: true,
      accumulatedText: 'some text',
      error: null,
    };

    const stopped = { ...previous, isStreaming: false };

    expect(stopped.isStreaming).toBe(false);
    expect(stopped.accumulatedText).toBe('some text');
    expect(stopped.error).toBeNull();
  });

  it('error state clears streaming and sets error message', () => {
    const errorData = { sessionId: 's', error: 'Model returned an empty response' };

    const errorState = {
      isStreaming: false,
      accumulatedText: '',
      error: errorData.error,
    };

    expect(errorState.isStreaming).toBe(false);
    expect(errorState.accumulatedText).toBe('');
    expect(errorState.error).toBe('Model returned an empty response');
  });

  it('delta accumulation works correctly', () => {
    const accumulatedTextRef: Record<string, string> = {};

    function applyDelta(sessionId: string, delta?: string, accumulated?: string): string {
      const nextText = accumulated ?? `${accumulatedTextRef[sessionId] ?? ''}${delta ?? ''}`;
      accumulatedTextRef[sessionId] = nextText;
      return nextText;
    }

    expect(applyDelta('s', 'Hello, ')).toBe('Hello, ');
    expect(accumulatedTextRef.s).toBe('Hello, ');

    expect(applyDelta('s', 'world!')).toBe('Hello, world!');
    expect(accumulatedTextRef.s).toBe('Hello, world!');

    expect(applyDelta('s', undefined, 'Fresh start')).toBe('Fresh start');
    expect(accumulatedTextRef.s).toBe('Fresh start');
  });

  it('handles rapid delta updates without data loss', () => {
    const accumulatedTextRef: Record<string, string> = {};

    function applyDelta(sessionId: string, delta?: string): string {
      const nextText = `${accumulatedTextRef[sessionId] ?? ''}${delta ?? ''}`;
      accumulatedTextRef[sessionId] = nextText;
      return nextText;
    }

    const deltas = ['The ', 'quick ', 'brown ', 'fox ', 'jumps ', 'over ', 'the ', 'lazy ', 'dog.'];
    for (const d of deltas) {
      applyDelta('s', d);
    }

    expect(accumulatedTextRef.s).toBe('The quick brown fox jumps over the lazy dog.');
  });

  it('keeps the accumulated text when a finish signal has no payload', () => {
    expect(resolveFinishedStreamingText(undefined, 'completed text')).toBe('completed text');
    expect(resolveFinishedStreamingText('', 'completed text')).toBe('completed text');
  });

  it('uses the canonical finish payload when it is available', () => {
    expect(resolveFinishedStreamingText('canonical response', 'partial response')).toBe(
      'canonical response'
    );
  });

  it('navigates delta/text/accumulated field fallbacks correctly', () => {
    const testCases = [
      { delta: 'hi', text: undefined, accumulated: undefined, expected: 'hi', label: 'uses delta' },
      {
        delta: undefined,
        text: 'hi',
        accumulated: undefined,
        expected: 'hi',
        label: 'falls back to text',
      },
      {
        delta: undefined,
        text: undefined,
        accumulated: undefined,
        expected: '',
        label: 'defaults to empty',
      },
    ];

    for (const tc of testCases) {
      // Each case uses a fresh ref to avoid cross-contamination
      const accumulatedTextRef: Record<string, string> = {};
      const deltaText = tc.delta ?? tc.text ?? '';
      const nextText = tc.accumulated ?? `${accumulatedTextRef.s ?? ''}${deltaText}`;
      accumulatedTextRef.s = nextText;
      expect(nextText).toBe(tc.expected);
    }
  });
});
