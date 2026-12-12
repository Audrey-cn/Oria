import { describe, expect, it } from 'vitest';
import { startStreamingState } from '../../src/modules/chat-shell/hooks/useStreaming';

function refs() {
  return {
    activeRunIdRef: { current: {} },
    accumulatedTextRef: { current: {} },
  };
}

describe('streaming state', () => {
  it('does not clear text when the same run starts again while streaming', () => {
    const stateRefs = refs();
    stateRefs.activeRunIdRef.current.session = 'run-1';
    stateRefs.accumulatedTextRef.current.session = 'hello';

    const next = startStreamingState({
      ...stateRefs,
      previous: {
        isStreaming: true,
        accumulatedText: 'hello',
        error: null,
      },
      runId: 'run-1',
      sessionId: 'session',
      source: 'fallback',
    });

    expect(next.accumulatedText).toBe('hello');
    expect(stateRefs.accumulatedTextRef.current.session).toBe('hello');
  });

  it('clears stale text for a new run', () => {
    const stateRefs = refs();
    stateRefs.activeRunIdRef.current.session = 'run-1';
    stateRefs.accumulatedTextRef.current.session = 'old text';

    const next = startStreamingState({
      ...stateRefs,
      previous: {
        isStreaming: false,
        accumulatedText: 'old text',
        error: null,
      },
      runId: 'run-2',
      sessionId: 'session',
      source: 'fallback',
    });

    expect(next.accumulatedText).toBe('');
    expect(stateRefs.accumulatedTextRef.current.session).toBe('');
  });
});
