import { describe, it, expect } from 'vitest';
import { ToolStormBreaker } from './tool-storm-breaker';

describe('ToolStormBreaker', () => {
  it('trips once an identical call repeats past the threshold', () => {
    const breaker = new ToolStormBreaker({ windowSize: 10, repeatThreshold: 3 });
    expect(breaker.inspect('read', { path: 'a' }).tripped).toBe(false);
    expect(breaker.inspect('read', { path: 'a' }).tripped).toBe(false);
    const third = breaker.inspect('read', { path: 'a' });
    expect(third.tripped).toBe(true);
    expect(third.count).toBe(3);
    expect(breaker.tripCount).toBe(1);
  });

  it('treats key order as identical (canonical signature)', () => {
    const breaker = new ToolStormBreaker({ repeatThreshold: 2 });
    breaker.inspect('t', { a: 1, b: 2 });
    expect(breaker.inspect('t', { b: 2, a: 1 }).tripped).toBe(true);
  });

  it('does not trip on distinct calls', () => {
    const breaker = new ToolStormBreaker({ repeatThreshold: 2 });
    expect(breaker.inspect('read', { path: 'a' }).tripped).toBe(false);
    expect(breaker.inspect('read', { path: 'b' }).tripped).toBe(false);
    expect(breaker.inspect('write', { path: 'a' }).tripped).toBe(false);
    expect(breaker.tripCount).toBe(0);
  });
});
