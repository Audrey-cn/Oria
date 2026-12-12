import { describe, it, expect } from 'vitest';

describe('example test suite', () => {
  it('should pass a basic sanity check', () => {
    expect(1 + 1).toBe(2);
  });

  it('should handle string operations', () => {
    const greeting = 'Hello, Vitest!';
    expect(greeting).toContain('Vitest');
    expect(greeting.startsWith('Hello')).toBe(true);
    expect(greeting.length).toBeGreaterThan(10);
  });

  it('should work with async functions', async () => {
    const asyncFn = async () => 'async result';
    const result = await asyncFn();
    expect(result).toBe('async result');
  });
});
