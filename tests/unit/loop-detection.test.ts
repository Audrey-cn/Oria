import { describe, it, expect } from 'vitest';
import {
  toolCallSignature,
  checkRepeatedToolCall,
  createInitialLoopDetectionState,
  LOOP_DETECTION_SOFT_THRESHOLD,
  LOOP_DETECTION_HARD_THRESHOLD,
  IGNORED_PARAMS,
} from '@electron/modules/agent-bridge/loop-detection';

describe('createInitialLoopDetectionState', () => {
  it('returns correct defaults', () => {
    const state = createInitialLoopDetectionState();
    expect(state.lastToolName).toBeNull();
    expect(state.lastToolParams).toBeNull();
    expect(state.consecutiveIdenticalToolCount).toBe(0);
  });

  it('returns a new object each time', () => {
    const a = createInitialLoopDetectionState();
    const b = createInitialLoopDetectionState();
    expect(a).not.toBe(b);
    expect(a).toEqual(b);
  });
});

describe('toolCallSignature', () => {
  it('returns "{}" for undefined params', () => {
    expect(toolCallSignature(undefined)).toBe('{}');
  });

  it('returns "{}" for null params', () => {
    expect(toolCallSignature(null as unknown as undefined)).toBe('{}');
  });

  it('returns sorted JSON for params', () => {
    const sig = toolCallSignature({ z: '1', a: '2', m: '3' });
    expect(sig).toBe('{"a":"2","m":"3","z":"1"}');
  });

  it('ignores the task_progress key', () => {
    const withProgress = toolCallSignature({ path: '/foo', task_progress: '50%' });
    const withoutProgress = toolCallSignature({ path: '/foo' });
    expect(withProgress).toBe(withoutProgress);
  });

  it('task_progress values are ignored regardless of content', () => {
    const sig1 = toolCallSignature({ path: '/foo', task_progress: 'step1' });
    const sig2 = toolCallSignature({ path: '/foo', task_progress: 'step2' });
    expect(sig1).toBe(sig2);
  });

  it('different params produce different signatures', () => {
    const sig1 = toolCallSignature({ path: '/foo' });
    const sig2 = toolCallSignature({ path: '/bar' });
    expect(sig1).not.toBe(sig2);
  });

  it('produces consistent signatures for the same input', () => {
    const params = { a: '1', b: '2' };
    expect(toolCallSignature(params)).toBe(toolCallSignature(params));
  });
});

describe('checkRepeatedToolCall', () => {
  it('first call: count=1, no warning, no escalation', () => {
    const state = createInitialLoopDetectionState();
    const result = checkRepeatedToolCall(state, 'read_file', '{}');
    expect(result.softWarning).toBe(false);
    expect(result.hardEscalation).toBe(false);
    expect(state.consecutiveIdenticalToolCount).toBe(1);
    expect(state.lastToolName).toBe('read_file');
    expect(state.lastToolParams).toBe('{}');
  });

  it('3 identical calls: softWarning=true, hardEscalation=false', () => {
    const state = createInitialLoopDetectionState();
    const sig = toolCallSignature({ path: '/same' });
    // Call 1 → count=1
    checkRepeatedToolCall(state, 'read_file', sig);
    // Call 2 → count=2
    checkRepeatedToolCall(state, 'read_file', sig);
    // Call 3 → count=3 (soft threshold)
    const result = checkRepeatedToolCall(state, 'read_file', sig);
    expect(result.softWarning).toBe(true);
    expect(result.hardEscalation).toBe(false);
    expect(state.consecutiveIdenticalToolCount).toBe(3);
  });

  it('softWarning is false at count=4 (only triggers at exactly 3)', () => {
    const state = createInitialLoopDetectionState();
    const sig = toolCallSignature({ path: '/same' });
    for (let i = 0; i < 3; i++) checkRepeatedToolCall(state, 'read_file', sig);
    // 4th call
    const result = checkRepeatedToolCall(state, 'read_file', sig);
    expect(result.softWarning).toBe(false);
    expect(result.hardEscalation).toBe(false);
  });

  it('5 identical calls: hardEscalation=true, softWarning=false', () => {
    const state = createInitialLoopDetectionState();
    const sig = toolCallSignature({ path: '/same' });
    for (let i = 0; i < 4; i++) checkRepeatedToolCall(state, 'read_file', sig);
    // 5th call → hard threshold
    const result = checkRepeatedToolCall(state, 'read_file', sig);
    expect(result.softWarning).toBe(false);
    expect(result.hardEscalation).toBe(true);
    expect(state.consecutiveIdenticalToolCount).toBe(5);
  });

  it('hardEscalation is false at count=6 (only triggers at exactly 5)', () => {
    const state = createInitialLoopDetectionState();
    const sig = toolCallSignature({ path: '/same' });
    for (let i = 0; i < 5; i++) checkRepeatedToolCall(state, 'read_file', sig);
    // 6th call
    const result = checkRepeatedToolCall(state, 'read_file', sig);
    expect(result.softWarning).toBe(false);
    expect(result.hardEscalation).toBe(false);
  });

  it('different tool name resets count', () => {
    const state = createInitialLoopDetectionState();
    const sig = '{}';
    checkRepeatedToolCall(state, 'read_file', sig);
    checkRepeatedToolCall(state, 'read_file', sig);
    // Different tool → reset
    const result = checkRepeatedToolCall(state, 'write_file', sig);
    expect(result.softWarning).toBe(false);
    expect(result.hardEscalation).toBe(false);
    expect(state.consecutiveIdenticalToolCount).toBe(1);
  });

  it('same tool but different params resets count', () => {
    const state = createInitialLoopDetectionState();
    const sig1 = toolCallSignature({ path: '/a' });
    const sig2 = toolCallSignature({ path: '/b' });
    checkRepeatedToolCall(state, 'read_file', sig1);
    checkRepeatedToolCall(state, 'read_file', sig1);
    // Same tool, different params → reset
    const result = checkRepeatedToolCall(state, 'read_file', sig2);
    expect(result.softWarning).toBe(false);
    expect(result.hardEscalation).toBe(false);
    expect(state.consecutiveIdenticalToolCount).toBe(1);
  });

  it('constants are correct', () => {
    expect(LOOP_DETECTION_SOFT_THRESHOLD).toBe(3);
    expect(LOOP_DETECTION_HARD_THRESHOLD).toBe(5);
  });

  it('IGNORED_PARAMS contains task_progress', () => {
    expect(IGNORED_PARAMS.has('task_progress')).toBe(true);
  });
});
