import { describe, it, expect } from 'vitest';
import { cn } from '../../src/shared/utils/cn';
import { safeStringify } from '../../src/shared/utils/safeStringify';
import { displayText } from '../../src/shared/utils/displayText';
import { shouldSubmitMultilineInput } from '../../src/shared/utils/textareaSubmit';
import type { MultilineSubmitEvent } from '../../src/shared/utils/textareaSubmit';

// ── cn() ──────────────────────────────────────────────────────────────────────

describe('cn()', () => {
  it('joins multiple truthy strings', () => {
    expect(cn('a', 'b', 'c')).toBe('a b c');
  });

  it('filters out false, null, undefined', () => {
    expect(cn('a', false, null, undefined, 'b')).toBe('a b');
  });

  it('returns empty string when all falsy', () => {
    expect(cn(false, null, undefined)).toBe('');
  });

  it('returns single value', () => {
    expect(cn('only')).toBe('only');
  });

  it('returns empty string for no args', () => {
    expect(cn()).toBe('');
  });
});

// ── safeStringify() ────────────────────────────────────────────────────────────

describe('safeStringify()', () => {
  it('stringifies a plain object', () => {
    const result = safeStringify({ a: 1, b: 'hello' });
    expect(result).toBe(JSON.stringify({ a: 1, b: 'hello' }, null, 2));
  });

  it('handles BigInt values', () => {
    const result = safeStringify({ big: BigInt('9007199254740993') });
    expect(result).toContain('"9007199254740993"');
  });

  it('handles function values', () => {
    const namedFn = function foo() {};
    const result = safeStringify({ named: namedFn });
    expect(result).toContain('[Function foo]');
  });

  it('handles circular references', () => {
    const obj: Record<string, unknown> = { a: 1 };
    obj.self = obj;
    const result = safeStringify(obj);
    expect(result).toContain('[Circular]');
    expect(result).toContain('"a"');
  });

  it('handles nested circular references', () => {
    const a: Record<string, unknown> = { name: 'a' };
    const b: Record<string, unknown> = { name: 'b' };
    a.child = b;
    b.parent = a;
    const result = safeStringify(a);
    expect(result).toContain('[Circular]');
    expect(result).toContain('"a"');
    expect(result).toContain('"b"');
  });

  it('returns fallback string on error', () => {
    const evil = new (class {
      toJSON() {
        throw new Error('boom');
      }
    })();
    const result = safeStringify(evil);
    expect(result).toContain('[Unable to render value:');
  });

  it('stringifies primitive values', () => {
    expect(safeStringify('hello')).toBe('"hello"');
    expect(safeStringify(42)).toBe('42');
    expect(safeStringify(true)).toBe('true');
    expect(safeStringify(null)).toBe('null');
  });

  it('stringifies arrays', () => {
    const result = safeStringify([1, 'two', { three: 3 }]);
    expect(result).toContain('"two"');
    expect(result).toContain('"three"');
  });
});

// ── displayText() ──────────────────────────────────────────────────────────────

describe('displayText()', () => {
  it('returns string as-is', () => {
    expect(displayText('hello')).toBe('hello');
  });

  it('returns fallback for undefined', () => {
    expect(displayText(undefined, '—')).toBe('—');
  });

  it('returns fallback for null', () => {
    expect(displayText(null, 'N/A')).toBe('N/A');
  });

  it('returns empty fallback when omitted for null', () => {
    expect(displayText(null)).toBe('');
  });

  it('converts numbers to string', () => {
    expect(displayText(42)).toBe('42');
    expect(displayText(0)).toBe('0');
    expect(displayText(-1.5)).toBe('-1.5');
  });

  it('converts booleans to string', () => {
    expect(displayText(true)).toBe('true');
    expect(displayText(false)).toBe('false');
  });

  it('converts bigint to string', () => {
    expect(displayText(BigInt('123'))).toBe('123');
  });

  it('stringifies objects via safeStringify', () => {
    const result = displayText({ a: 1 });
    expect(result).toContain('"a"');
    expect(result).toContain('1');
  });
});

// ── shouldSubmitMultilineInput() ───────────────────────────────────────────────

describe('shouldSubmitMultilineInput()', () => {
  function event(overrides: Partial<MultilineSubmitEvent> = {}): MultilineSubmitEvent {
    return {
      key: 'Enter',
      shiftKey: false,
      isComposing: false,
      ...overrides,
    };
  }

  it('returns true for plain Enter', () => {
    expect(shouldSubmitMultilineInput(event())).toBe(true);
  });

  it('returns false for non-Enter key', () => {
    expect(shouldSubmitMultilineInput(event({ key: 'Escape' }))).toBe(false);
    expect(shouldSubmitMultilineInput(event({ key: 'Tab' }))).toBe(false);
  });

  it('returns false when Shift+Enter', () => {
    expect(shouldSubmitMultilineInput(event({ shiftKey: true }))).toBe(false);
  });

  it('returns false during composition (isComposing)', () => {
    expect(shouldSubmitMultilineInput(event({ isComposing: true }))).toBe(false);
  });

  it('returns false during composition (nativeEvent.isComposing)', () => {
    expect(shouldSubmitMultilineInput(event({ nativeEvent: { isComposing: true } }))).toBe(false);
  });
});
