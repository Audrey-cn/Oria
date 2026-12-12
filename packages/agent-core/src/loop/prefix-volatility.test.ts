import { describe, it, expect } from 'vitest';
import { detectVolatileTokens, detectPrefixVolatility } from './prefix-volatility';
import type { CoreToolSpec } from '../ports/model-client';

describe('prefix-volatility', () => {
  it('flags a UUID', () => {
    const f = detectVolatileTokens('session 550e8400-e29b-41d4-a716-446655440000 active');
    expect(f).toHaveLength(1);
    expect(f[0].kind).toBe('uuid');
  });

  it('flags an ISO timestamp without double-counting the inner date', () => {
    const f = detectVolatileTokens('Now: 2026-06-24T14:15:30Z.');
    // The full instant should win over the bare iso-date inside it.
    expect(f).toHaveLength(1);
    expect(f[0].kind).toBe('timestamp');
  });

  it('flags a bare ISO date', () => {
    const f = detectVolatileTokens('Today is 2026-06-24, good morning.');
    expect(f.map((x) => x.kind)).toContain('iso-date');
  });

  it('flags a JWT', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.SflKxwRJSMeKKF2QT4';
    const f = detectVolatileTokens(`token=${jwt}`);
    expect(f.some((x) => x.kind === 'jwt')).toBe(true);
    // The JWT should not also be reported as three separate hashes.
    expect(f.filter((x) => x.kind === 'hash')).toHaveLength(0);
  });

  it('flags unix epoch seconds and millis', () => {
    expect(detectVolatileTokens('ts=1719237330').some((x) => x.kind === 'unix-time')).toBe(true);
    expect(detectVolatileTokens('ms=1719237330123').some((x) => x.kind === 'unix-time')).toBe(true);
  });

  it('flags a long content hash / git SHA', () => {
    const sha = 'a'.repeat(40);
    expect(detectVolatileTokens(`commit ${sha}`).some((x) => x.kind === 'hash')).toBe(true);
  });

  it('returns nothing for a clean, stable prompt', () => {
    expect(detectVolatileTokens('You are a helpful coding assistant. Be concise.')).toHaveLength(0);
  });

  it('detectPrefixVolatility reports stable vs volatile prefixes with a digest', () => {
    const tools: CoreToolSpec[] = [
      { name: 'read', description: 'read a file', inputSchema: { type: 'object' } },
    ];
    const clean = detectPrefixVolatility('You are a careful assistant.', tools);
    expect(clean.volatile).toBe(false);
    expect(clean.findings).toHaveLength(0);
    expect(clean.digest).toMatch(/^[0-9a-f]{8}$/);

    const volatile = detectPrefixVolatility(
      'Current time is 2026-06-24T09:00:00Z. Session 550e8400-e29b-41d4-a716-446655440000.',
      tools
    );
    expect(volatile.volatile).toBe(true);
    expect(volatile.findings.map((f) => f.kind)).toEqual(
      expect.arrayContaining(['timestamp', 'uuid'])
    );
  });

  it('also scans volatile content embedded in tool specs', () => {
    const tools: CoreToolSpec[] = [
      {
        name: 'fetch',
        description: 'fetch build 2026-06-24T00:00:00Z',
        inputSchema: { type: 'object' },
      },
    ];
    const report = detectPrefixVolatility('You are helpful.', tools);
    expect(report.volatile).toBe(true);
  });
});
