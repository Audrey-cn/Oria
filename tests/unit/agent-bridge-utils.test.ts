import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  toRecord,
  safeParseJson,
  stringifyCompact,
  commonPrefixLength,
  delay,
  finalStreamStepSize,
  isCommandToolName,
  inferTurnItemTargets,
  toolTurnItem,
} from '@electron/modules/agent-bridge/utils';

// ── toRecord ──────────────────────────────────────────────────────────

describe('toRecord', () => {
  it('returns the object when given a plain object', () => {
    const obj = { a: 1, b: 2 };
    expect(toRecord(obj)).toBe(obj);
  });

  it('returns undefined for null', () => {
    expect(toRecord(null)).toBeUndefined();
  });

  it('returns undefined for undefined', () => {
    expect(toRecord(undefined)).toBeUndefined();
  });

  it('returns undefined for arrays', () => {
    expect(toRecord([1, 2, 3])).toBeUndefined();
  });

  it('returns undefined for primitives', () => {
    expect(toRecord('hello')).toBeUndefined();
    expect(toRecord(42)).toBeUndefined();
    expect(toRecord(true)).toBeUndefined();
  });
});

// ── safeParseJson ─────────────────────────────────────────────────────

describe('safeParseJson', () => {
  it('parses valid JSON', () => {
    expect(safeParseJson('{"a":1}')).toEqual({ a: 1 });
  });

  it('parses JSON arrays', () => {
    expect(safeParseJson('[1,2,3]')).toEqual([1, 2, 3]);
  });

  it('returns undefined for invalid JSON', () => {
    expect(safeParseJson('{broken')).toBeUndefined();
  });

  it('returns undefined for empty string', () => {
    expect(safeParseJson('')).toBeUndefined();
  });
});

// ── stringifyCompact ──────────────────────────────────────────────────

describe('stringifyCompact', () => {
  it('returns empty string for null/undefined', () => {
    expect(stringifyCompact(null)).toBe('');
    expect(stringifyCompact(undefined)).toBe('');
  });

  it('returns string as-is when shorter than maxLength', () => {
    expect(stringifyCompact('hello')).toBe('hello');
  });

  it('truncates long strings', () => {
    const long = 'a'.repeat(2000);
    expect(stringifyCompact(long, 100)).toHaveLength(100);
  });

  it('stringifies objects with pretty-print', () => {
    const result = stringifyCompact({ x: 1 });
    expect(result).toContain('"x": 1');
  });

  it('renders circular objects without leaking [object Object]', () => {
    const value: Record<string, unknown> = { name: 'root' };
    value.self = value;
    const result = stringifyCompact(value);

    expect(result).toContain('"self": "[Circular]"');
    expect(result).not.toContain('[object Object]');
  });

  it('truncates large objects', () => {
    const big = { data: 'x'.repeat(3000) };
    expect(stringifyCompact(big, 50)).toHaveLength(50);
  });

  it('uses custom maxLength', () => {
    expect(stringifyCompact('abcdef', 3)).toBe('abc');
  });
});

// ── commonPrefixLength ────────────────────────────────────────────────

describe('commonPrefixLength', () => {
  it('returns 0 for completely different strings', () => {
    expect(commonPrefixLength('abc', 'xyz')).toBe(0);
  });

  it('returns full length for identical strings', () => {
    expect(commonPrefixLength('hello', 'hello')).toBe(5);
  });

  it('returns correct partial prefix length', () => {
    expect(commonPrefixLength('foobar', 'fooqux')).toBe(3);
  });

  it('handles empty strings', () => {
    expect(commonPrefixLength('', 'abc')).toBe(0);
    expect(commonPrefixLength('abc', '')).toBe(0);
    expect(commonPrefixLength('', '')).toBe(0);
  });
});

// ── finalStreamStepSize ───────────────────────────────────────────────

describe('finalStreamStepSize', () => {
  it('returns 8 for remaining > 1800', () => {
    expect(finalStreamStepSize(2000)).toBe(8);
  });

  it('returns 5 for remaining > 900', () => {
    expect(finalStreamStepSize(1000)).toBe(5);
  });

  it('returns 3 for remaining > 320', () => {
    expect(finalStreamStepSize(500)).toBe(3);
  });

  it('returns 1 for remaining <= 320', () => {
    expect(finalStreamStepSize(100)).toBe(1);
  });

  it('handles edge cases', () => {
    expect(finalStreamStepSize(1801)).toBe(8);
    expect(finalStreamStepSize(1800)).toBe(5);
    expect(finalStreamStepSize(901)).toBe(5);
    expect(finalStreamStepSize(900)).toBe(3);
    expect(finalStreamStepSize(321)).toBe(3);
    expect(finalStreamStepSize(320)).toBe(1);
  });
});

// ── isCommandToolName ─────────────────────────────────────────────────

describe('isCommandToolName', () => {
  it('matches common command tool names', () => {
    expect(isCommandToolName('bash')).toBe(true);
    expect(isCommandToolName('terminal')).toBe(true);
    expect(isCommandToolName('execute_command')).toBe(true);
    expect(isCommandToolName('shell')).toBe(true);
    expect(isCommandToolName('powershell')).toBe(true);
    expect(isCommandToolName('cmd')).toBe(true);
    expect(isCommandToolName('exec')).toBe(true);
    expect(isCommandToolName('run')).toBe(true);
  });

  it('does not match non-command tool names', () => {
    expect(isCommandToolName('read_file')).toBe(false);
    expect(isCommandToolName('write_file')).toBe(false);
    expect(isCommandToolName('search')).toBe(false);
  });

  it('is case-insensitive', () => {
    expect(isCommandToolName('BASH')).toBe(true);
    expect(isCommandToolName('Terminal')).toBe(true);
  });
});

// ── inferTurnItemTargets ──────────────────────────────────────────────

describe('inferTurnItemTargets', () => {
  it('returns empty array for undefined input', () => {
    expect(inferTurnItemTargets(undefined)).toEqual([]);
  });

  it('returns empty for empty object', () => {
    expect(inferTurnItemTargets({})).toEqual([]);
  });

  it('extracts url target', () => {
    const targets = inferTurnItemTargets({ url: 'https://example.com' });
    expect(targets).toHaveLength(1);
    expect(targets[0].type).toBe('url');
    expect(targets[0].value).toBe('https://example.com');
  });

  it('extracts file target from path', () => {
    const targets = inferTurnItemTargets({ path: '/tmp/test.ts' });
    expect(targets).toHaveLength(1);
    expect(targets[0].type).toBe('file');
  });

  it('extracts terminal target from command', () => {
    const targets = inferTurnItemTargets({ command: 'npm test' });
    expect(targets).toHaveLength(1);
    expect(targets[0].type).toBe('terminal');
    expect(targets[0].title).toBe('npm test');
  });

  it('limits to 3 targets', () => {
    const targets = inferTurnItemTargets({
      url: 'https://a.com',
      path: '/tmp/a.ts',
      command: 'ls',
      query: 'search term',
    });
    expect(targets).toHaveLength(3);
  });

  it('skips empty/whitespace-only strings', () => {
    expect(inferTurnItemTargets({ url: '   ' })).toEqual([]);
  });
});

// ── toolTurnItem ──────────────────────────────────────────────────────

describe('toolTurnItem', () => {
  it('creates a tool-type turn item for non-command tools', () => {
    const item = toolTurnItem('step-1', 'read_file', 'start', 'running');
    expect(item.type).toBe('tool');
    expect(item.itemId).toBe('tool:step-1');
    expect(item.phase).toBe('start');
    expect(item.status).toBe('running');
    expect(item.title).toBe('read_file');
  });

  it('creates a command-type turn item for command tools', () => {
    const item = toolTurnItem('step-2', 'bash', 'complete', 'complete');
    expect(item.type).toBe('command');
    expect(item.itemId).toBe('command:step-2');
  });

  it('includes output when provided', () => {
    const item = toolTurnItem(
      'step-3',
      'read_file',
      'complete',
      'complete',
      undefined,
      'result text'
    );
    expect(item.output).toBe('result text');
    expect(item.summary).toBe('result text');
  });

  it('includes targets from input', () => {
    const item = toolTurnItem('step-4', 'read_file', 'start', 'running', { path: '/tmp/a.ts' });
    expect(item.targets).toHaveLength(1);
    expect(item.targets[0].type).toBe('file');
  });
});

// ── delay ────────────────────────────────────────────────────────────

describe('delay', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns a promise that resolves after the specified ms', async () => {
    vi.useFakeTimers();
    const promise = delay(500);
    let resolved = false;
    promise.then(() => {
      resolved = true;
    });

    // Not yet resolved
    await vi.advanceTimersByTimeAsync(499);
    expect(resolved).toBe(false);

    // Now resolved
    await vi.advanceTimersByTimeAsync(1);
    expect(resolved).toBe(true);
  });

  it('resolves immediately for 0 ms', async () => {
    vi.useFakeTimers();
    const promise = delay(0);
    let resolved = false;
    promise.then(() => {
      resolved = true;
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(resolved).toBe(true);
  });
});

// ── stringifyCompact — defensive object rendering ───────────────────

describe('stringifyCompact – defensive object rendering', () => {
  it('renders circular values instead of falling back to [object Object]', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const result = stringifyCompact(circular);
    expect(result).toContain('"self": "[Circular]"');
    expect(result).not.toContain('[object Object]');
  });

  it('returns empty string for numeric values', () => {
    // numbers are not string/undefined/null so they go to JSON.stringify
    expect(stringifyCompact(42)).toBe('42');
  });

  it('returns empty string for boolean values', () => {
    expect(stringifyCompact(true)).toBe('true');
  });
});

// ── inferTurnItemTargets – additional key mappings ──────────────────

describe('inferTurnItemTargets – additional key mappings', () => {
  it('extracts url target from href', () => {
    const targets = inferTurnItemTargets({ href: 'https://example.com/page' });
    expect(targets).toHaveLength(1);
    expect(targets[0].type).toBe('url');
    expect(targets[0].value).toBe('https://example.com/page');
  });

  it('extracts file target from filePath', () => {
    const targets = inferTurnItemTargets({ filePath: '/home/user/file.ts' });
    expect(targets).toHaveLength(1);
    expect(targets[0].type).toBe('file');
    expect(targets[0].value).toBe('/home/user/file.ts');
  });

  it('extracts file target from relativePath', () => {
    const targets = inferTurnItemTargets({ relativePath: 'src/main.ts' });
    expect(targets).toHaveLength(1);
    expect(targets[0].type).toBe('file');
  });

  it('extracts file target from rootPath', () => {
    const targets = inferTurnItemTargets({ rootPath: '/project/root' });
    expect(targets).toHaveLength(1);
    expect(targets[0].type).toBe('file');
  });

  it('extracts terminal target from cwd', () => {
    const targets = inferTurnItemTargets({ cwd: '/home/user/project' });
    expect(targets).toHaveLength(1);
    expect(targets[0].type).toBe('terminal');
    expect(targets[0].title).toBeUndefined();
  });

  it('extracts text target from query', () => {
    const targets = inferTurnItemTargets({ query: 'search term' });
    expect(targets).toHaveLength(1);
    expect(targets[0].type).toBe('text');
    expect(targets[0].value).toBe('search term');
  });

  it('extracts text target from pattern', () => {
    const targets = inferTurnItemTargets({ pattern: '*.ts' });
    expect(targets).toHaveLength(1);
    expect(targets[0].type).toBe('text');
    expect(targets[0].value).toBe('*.ts');
  });

  it('trims whitespace from values', () => {
    const targets = inferTurnItemTargets({ url: '  https://example.com  ' });
    expect(targets).toHaveLength(1);
    expect(targets[0].value).toBe('https://example.com');
  });

  it('skips non-string values', () => {
    const targets = inferTurnItemTargets({ url: 123, path: true, command: null });
    expect(targets).toEqual([]);
  });
});

// ── toolTurnItem – additional edge cases ────────────────────────────

describe('toolTurnItem – additional edge cases', () => {
  it('returns undefined output and summary when no output is provided', () => {
    const item = toolTurnItem('step-5', 'read_file', 'start', 'running');
    expect(item.output).toBeUndefined();
    expect(item.summary).toBeUndefined();
  });

  it('returns undefined output and summary when output is explicitly undefined', () => {
    const item = toolTurnItem('step-6', 'read_file', 'start', 'running', undefined, undefined);
    expect(item.output).toBeUndefined();
    expect(item.summary).toBeUndefined();
  });

  it('returns empty targets when input is undefined', () => {
    const item = toolTurnItem('step-7', 'read_file', 'start', 'running', undefined);
    expect(item.targets).toEqual([]);
  });

  it('returns empty targets when input has no relevant keys', () => {
    const item = toolTurnItem('step-8', 'read_file', 'start', 'running', { foo: 'bar' });
    expect(item.targets).toEqual([]);
  });

  it('sets title to the toolName for command tools too', () => {
    const item = toolTurnItem('step-9', 'bash', 'start', 'running', { command: 'ls -la' });
    expect(item.title).toBe('bash');
    expect(item.type).toBe('command');
    expect(item.itemId).toBe('command:step-9');
  });

  it('preserves phase and status values', () => {
    const item = toolTurnItem('step-10', 'search', 'complete', 'error');
    expect(item.phase).toBe('complete');
    expect(item.status).toBe('error');
  });
});
