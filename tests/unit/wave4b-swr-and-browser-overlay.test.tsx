import { describe, it, expect, beforeEach } from 'vitest';
import { getSwrSnapshot, setSwrSnapshot, invalidateSwrPrefix } from '../../src/shared/lib/swrCache';

beforeEach(() => {
  localStorage.clear();
  invalidateSwrPrefix('');
});

describe('swrCache', () => {
  it('returns undefined for a missing key', () => {
    expect(getSwrSnapshot('nope')).toBeUndefined();
  });

  it('returns set value', () => {
    setSwrSnapshot('test:key', { x: 1 });
    expect(getSwrSnapshot<{ x: number }>('test:key')).toEqual({ x: 1 });
  });

  it('invalidateSwrPrefix clears matching keys', () => {
    setSwrSnapshot('mcp:a', 1);
    setSwrSnapshot('mcp:b', 2);
    setSwrSnapshot('memory:c', 3);
    invalidateSwrPrefix('mcp:');
    expect(getSwrSnapshot('mcp:a')).toBeUndefined();
    expect(getSwrSnapshot('mcp:b')).toBeUndefined();
    expect(getSwrSnapshot('memory:c')).toBe(3);
  });

  it('persists to and reads from localStorage', () => {
    setSwrSnapshot('persist:test', 42);
    const raw = localStorage.getItem('swr:persist:test');
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw!).value).toBe(42);
  });
});
