import { describe, it, expect } from 'vitest';
import { cn, safeStringify, displayText, shouldSubmitMultilineInput } from '@/shared/utils';
import { generateId, formatTime } from '@/shared/utils';
import { formatRelativeTime } from '@/shared/utils/formatRelativeTime';

// ── Benchmark helpers ─────────────────────────────────────────────────

const SLOW_INTL_BENCHMARK_TIMEOUT_MS = 15_000;
const DEFAULT_BENCHMARK_ITERATIONS = 10_000;
const DEFAULT_BENCHMARK_WARMUP_ITERATIONS = 100;

function bench(name: string, fn: () => void, iterations = DEFAULT_BENCHMARK_ITERATIONS): number {
  // warmup
  for (let i = 0; i < DEFAULT_BENCHMARK_WARMUP_ITERATIONS; i++) fn();

  const start = performance.now();
  for (let i = 0; i < iterations; i++) fn();
  const elapsed = performance.now() - start;

  const opsPerMs = iterations / elapsed;
  const opsPerSec = Math.round(opsPerMs * 1000);
  const nsPerOp = Math.round((elapsed * 1_000_000) / iterations);

  console.log(
    `  ${name.padEnd(40)} ${String(opsPerSec).padStart(12)} ops/s  (${nsPerOp} ns/op, ${iterations.toLocaleString()} iters)`
  );
  return opsPerSec;
}

// ── cn() benchmark ────────────────────────────────────────────────────

describe('benchmark: cn()', () => {
  it('throughput — single string', () => {
    const ops = bench('cn() — single string', () => cn('foo'));
    expect(ops).toBeGreaterThan(0);
  });

  it('throughput — mixed falsy', () => {
    const hidden = false;
    const ops = bench('cn() — mixed falsy', () =>
      cn('base', hidden && 'hidden', 'active', null, undefined, 'mt-4')
    );
    expect(ops).toBeGreaterThan(0);
  });

  it('throughput — all truthy (5 args)', () => {
    const ops = bench('cn() — all truthy (5 args)', () => cn('a', 'b', 'c', 'd', 'e'));
    expect(ops).toBeGreaterThan(0);
  });
});

// ── safeStringify() benchmark ─────────────────────────────────────────

describe('benchmark: safeStringify()', () => {
  it('plain object', () => {
    const obj = { name: 'test', value: 42, nested: { a: 1, b: 2 } };
    const ops = bench('safeStringify — plain object', () => safeStringify(obj));
    expect(ops).toBeGreaterThan(0);
  });

  it('circular reference', () => {
    const a: Record<string, unknown> = { name: 'circular' };
    const b = { parent: a };
    a.child = b;
    const ops = bench('safeStringify — circular', () => safeStringify(a));
    expect(ops).toBeGreaterThan(0);
  });

  it('array of numbers', () => {
    const arr = Array.from({ length: 100 }, (_, i) => i);
    const ops = bench('safeStringify — array(100)', () => safeStringify(arr));
    expect(ops).toBeGreaterThan(0);
  });

  it('bigint value', () => {
    const obj = { big: BigInt(9007199254740991) };
    const ops = bench('safeStringify — with bigint', () => safeStringify(obj));
    expect(ops).toBeGreaterThan(0);
  });

  it('null/undefined', () => {
    const ops = bench('safeStringify — null', () => safeStringify(null));
    expect(ops).toBeGreaterThan(0);
  });
});

// ── displayText() benchmark ───────────────────────────────────────────

describe('benchmark: displayText()', () => {
  it('string input (fast path)', () => {
    const ops = bench('displayText — string', () => displayText('hello world'));
    expect(ops).toBeGreaterThan(0);
  });

  it('number input', () => {
    const ops = bench('displayText — number', () => displayText(42));
    expect(ops).toBeGreaterThan(0);
  });

  it('object input (falls to safeStringify)', () => {
    const obj = { key: 'value', num: 123 };
    const ops = bench('displayText — object', () => displayText(obj));
    expect(ops).toBeGreaterThan(0);
  });

  it('null with fallback', () => {
    const ops = bench('displayText — null + fallback', () => displayText(null, '--'));
    expect(ops).toBeGreaterThan(0);
  });
});

// ── formatRelativeTime() benchmark ────────────────────────────────────

describe('benchmark: formatRelativeTime()', () => {
  it('just now (within 1 min)', () => {
    const ops = bench('formatRelativeTime — just now', () =>
      formatRelativeTime(Date.now() - 10_000)
    );
    expect(ops).toBeGreaterThan(0);
  });

  it('minutes ago', () => {
    const ops = bench('formatRelativeTime — 5 min ago', () =>
      formatRelativeTime(Date.now() - 5 * 60 * 1000)
    );
    expect(ops).toBeGreaterThan(0);
  });

  it('hours ago', () => {
    const ops = bench('formatRelativeTime — 2 hours ago', () =>
      formatRelativeTime(Date.now() - 2 * 60 * 60 * 1000)
    );
    expect(ops).toBeGreaterThan(0);
  });

  it('days ago (zh locale)', () => {
    const ops = bench('formatRelativeTime — zh locale', () =>
      formatRelativeTime(Date.now() - 3 * 24 * 60 * 60 * 1000, 'zh-CN')
    );
    expect(ops).toBeGreaterThan(0);
  });
});

// ── generateId() benchmark ────────────────────────────────────────────

describe('benchmark: generateId()', () => {
  it('throughput', () => {
    const ops = bench('generateId()', () => generateId());
    expect(ops).toBeGreaterThan(0);
  });

  it('collision rate', () => {
    const count = 100_000;
    const set = new Set<string>();
    for (let i = 0; i < count; i++) set.add(generateId());
    const ratio = set.size / count;
    console.log(`  generateId() collision check: ${set.size}/${count} unique (ratio: ${ratio})`);
    expect(ratio).toBeGreaterThan(0.999);
  });
});

// ── shouldSubmitMultilineInput() benchmark ────────────────────────────

describe('benchmark: shouldSubmitMultilineInput()', () => {
  const enterEvent = { key: 'Enter', shiftKey: false };
  const shiftEnterEvent = { key: 'Enter', shiftKey: true };
  const otherKeyEvent = { key: 'Escape', shiftKey: false };
  const composingEvent = { key: 'Enter', shiftKey: false, isComposing: true };

  it('Enter key (submit)', () => {
    const ops = bench('shouldSubmit — Enter', () => shouldSubmitMultilineInput(enterEvent));
    expect(ops).toBeGreaterThan(0);
  });

  it('Shift+Enter (no submit)', () => {
    const ops = bench('shouldSubmit — Shift+Enter', () =>
      shouldSubmitMultilineInput(shiftEnterEvent)
    );
    expect(ops).toBeGreaterThan(0);
  });

  it('composing Enter (no submit)', () => {
    const ops = bench('shouldSubmit — composing', () => shouldSubmitMultilineInput(composingEvent));
    expect(ops).toBeGreaterThan(0);
  });

  it('non-Enter key (no submit)', () => {
    const ops = bench('shouldSubmit — other key', () => shouldSubmitMultilineInput(otherKeyEvent));
    expect(ops).toBeGreaterThan(0);
  });
});

// ── formatTime benchmark ───────────────────────────────────────────────

describe('benchmark: formatTime', () => {
  const now = new Date('2025-06-01T12:30:00');

  it(
    'formatTime',
    () => {
      const ops = bench('formatTime()', () => formatTime(now));
      expect(ops).toBeGreaterThan(0);
    },
    SLOW_INTL_BENCHMARK_TIMEOUT_MS
  );

  it('formatTime — invalid date', () => {
    const ops = bench('formatTime — NaN date', () => formatTime('invalid'));
    expect(ops).toBeGreaterThan(0);
  });
});

// ── Composite / real-world workload ───────────────────────────────────

describe('benchmark: composite real-world workload', () => {
  it('generate, stringify, display, and format a simulated message object', () => {
    const ops = bench(
      'composite — message pipeline',
      () => {
        const id = generateId();
        const msg = { id, text: `Message ${id}`, ts: Date.now() - 60_000 };
        const json = safeStringify(msg);
        const display = displayText(json);
        const time = formatRelativeTime(msg.ts);
        return `${display} @ ${time}`;
      },
      10_000
    );
    expect(ops).toBeGreaterThan(0);
  });
});
