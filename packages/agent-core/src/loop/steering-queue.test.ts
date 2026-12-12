import { describe, it, expect } from 'vitest';
import { SteeringQueue } from './steering-queue';

describe('SteeringQueue', () => {
  it('buffers and drains in arrival order, then clears', () => {
    const q = new SteeringQueue();
    q.push('first');
    q.push('second');
    expect(q.size).toBe(2);
    expect(q.drain()).toEqual(['first', 'second']);
    expect(q.size).toBe(0);
    expect(q.drain()).toEqual([]);
  });

  it('ignores blank input', () => {
    const q = new SteeringQueue();
    q.push('   ');
    q.push('');
    expect(q.size).toBe(0);
  });
});
