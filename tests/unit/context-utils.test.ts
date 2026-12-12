import { describe, it, expect } from 'vitest';
import {
  estimateContextTokens,
  trimToEstimatedTokens,
  createContextItem,
  isSameCurrentUserMessage,
  safeResolveInside,
  buildBudget,
  summarizeBudget,
  isLockedContextItem,
  applyContextControls,
  toOneLine,
  uniqueValues,
  extractInterestingLines,
  extractFileRefs,
  extractExplicitFileRefsFromText,
  uniqueFilePaths,
  resolveContextFilePath,
  extractQuotedSearchPatterns,
  stableSummaryId,
  formatJsonList,
  stringifyToolPayload,
  pickToolTarget,
  extractImportantToolLines,
  buildToolDigestContent,
  stableToolDigestId,
  buildExtractiveSummary,
  countJsonList,
  parseJsonList,
  contextSummaryToCompactionResult,
} from '@electron/modules/context-engine/context-utils';
import type {
  ContextItem,
  ContextItemKind,
  ContextProject,
  RecordToolDigestRequest,
} from '@electron/modules/context-engine/types';
import type { ContextSummaryDB } from '@electron/services/database';
// ─── estimateContextTokens ───────────────────────────────────────────────────

describe('estimateContextTokens', () => {
  it('returns 0 for empty string', () => {
    expect(estimateContextTokens('')).toBe(0);
  });

  it('returns 0 for whitespace-only string', () => {
    expect(estimateContextTokens('   ')).toBe(0);
    expect(estimateContextTokens('\n\n\n')).toBe(0);
  });

  it('returns at least 1 for non-empty string', () => {
    expect(estimateContextTokens('hello')).toBeGreaterThanOrEqual(1);
  });

  it('returns more tokens for longer text', () => {
    const short = estimateContextTokens('Hello world');
    const long = estimateContextTokens(
      'Hello world, this is a much longer text that should have more tokens allocated.'
    );
    expect(long).toBeGreaterThan(short);
  });

  it('normalizes CRLF before counting', () => {
    const withCRLF = estimateContextTokens('hello\r\nworld');
    const withLF = estimateContextTokens('hello\nworld');
    expect(withCRLF).toBe(withLF);
  });
});

// ─── trimToEstimatedTokens ───────────────────────────────────────────────────

describe('trimToEstimatedTokens', () => {
  it('returns empty for empty input', () => {
    const result = trimToEstimatedTokens('', 1000);
    expect(result.content).toBe('');
    expect(result.truncated).toBe(false);
  });

  it('does not trim short content', () => {
    const result = trimToEstimatedTokens('Hello world', 1000);
    expect(result.truncated).toBe(false);
    expect(result.content).toBeTruthy();
  });

  it('trims long content', () => {
    const longText = 'word '.repeat(5000);
    const result = trimToEstimatedTokens(longText, 50);
    expect(result.truncated).toBe(true);
    expect(result.content.length).toBeLessThan(longText.length);
  }, 15000);

  it('appends truncation message when truncated', () => {
    const longText = 'word '.repeat(3000);
    const result = trimToEstimatedTokens(longText, 50);
    expect(result.truncated).toBe(true);
    expect(result.content).toContain('[Context item truncated to fit budget.]');
  });
});

// ─── createContextItem ───────────────────────────────────────────────────────

describe('createContextItem', () => {
  const base = {
    id: 'item-1',
    kind: 'history' as ContextItemKind,
    title: 'Test',
    content: 'Hello world, this is test content.',
    priority: 50,
    maxTokens: 2000,
  };

  it('creates a valid context item', () => {
    const item = createContextItem(base);
    expect(item).toBeDefined();
    expect(item!.id).toBe('item-1');
    expect(item!.kind).toBe('history');
    expect(item!.title).toBe('Test');
    expect(item!.priority).toBe(50);
    expect(item!.estimatedTokens).toBeGreaterThanOrEqual(1);
    expect(item!.truncated).toBe(false);
  });

  it('returns undefined for empty content', () => {
    const item = createContextItem({ ...base, content: '' });
    expect(item).toBeUndefined();
  });

  it('returns undefined for whitespace-only content', () => {
    const item = createContextItem({ ...base, content: '   \n\n  ' });
    expect(item).toBeUndefined();
  });

  it('preserves source and target', () => {
    const item = createContextItem({
      ...base,
      source: 'test.ts',
      target: { type: 'file', path: '/test.ts' },
    });
    expect(item!.source).toBe('test.ts');
    expect(item!.target).toEqual({ type: 'file', path: '/test.ts' });
  });

  it('truncates when content exceeds maxTokens', () => {
    const item = createContextItem({
      ...base,
      content: 'word '.repeat(5000),
      maxTokens: 50,
    });
    expect(item).toBeDefined();
    expect(item!.truncated).toBe(true);
  });
});

// ─── isSameCurrentUserMessage ────────────────────────────────────────────────

describe('isSameCurrentUserMessage', () => {
  it('returns true for matching user message', () => {
    const result = isSameCurrentUserMessage(
      { role: 'user', content: 'Hello world' },
      'Hello world'
    );
    expect(result).toBe(true);
  });

  it('returns false for assistant message', () => {
    const result = isSameCurrentUserMessage(
      { role: 'assistant', content: 'Hello world' },
      'Hello world'
    );
    expect(result).toBe(false);
  });

  it('normalizes whitespace before comparing', () => {
    const result = isSameCurrentUserMessage(
      { role: 'user', content: 'Hello\r\n\r\n\r\nworld' },
      'Hello\n\nworld'
    );
    expect(result).toBe(true);
  });

  it('returns false for different content', () => {
    const result = isSameCurrentUserMessage(
      { role: 'user', content: 'Hello world' },
      'Goodbye world'
    );
    expect(result).toBe(false);
  });
});

// ─── safeResolveInside ───────────────────────────────────────────────────────

describe('safeResolveInside', () => {
  it('resolves a relative path inside root', () => {
    const result = safeResolveInside('/root', 'subdir/file.txt');
    expect(result).toBeDefined();
    expect(result).toContain('subdir');
    expect(result).toContain('file.txt');
  });

  it('returns undefined for path traversal outside root', () => {
    const result = safeResolveInside('/root', '../../etc/passwd');
    expect(result).toBeUndefined();
  });

  it('returns undefined for absolute path that escapes root', () => {
    const result = safeResolveInside('/root', '/etc/passwd');
    // On macOS, /etc/passwd is not under /root, so should be undefined
    expect(result).toBeUndefined();
  });

  it('resolves nested relative paths', () => {
    const result = safeResolveInside('/root', 'a/b/c/file.ts');
    expect(result).toBeDefined();
  });
});

// ─── toOneLine ───────────────────────────────────────────────────────────────

describe('toOneLine', () => {
  it('returns short strings unchanged', () => {
    expect(toOneLine('hello', 100)).toBe('hello');
  });

  it('collapses newlines into spaces', () => {
    expect(toOneLine('hello\nworld', 100)).toBe('hello world');
  });

  it('truncates long strings with ellipsis', () => {
    const result = toOneLine('a'.repeat(200), 50);
    expect(result.length).toBeLessThanOrEqual(50);
    expect(result).toContain('...');
  });

  it('handles multi-line content', () => {
    const result = toOneLine('line1\nline2\nline3', 200);
    expect(result).toBe('line1 line2 line3');
  });
});

// ─── uniqueValues ────────────────────────────────────────────────────────────

describe('uniqueValues', () => {
  it('deduplicates values', () => {
    expect(uniqueValues(['a', 'b', 'a', 'c', 'b'], 10)).toEqual(['a', 'b', 'c']);
  });

  it('respects the limit', () => {
    expect(uniqueValues(['a', 'b', 'c', 'd', 'e'], 3)).toEqual(['a', 'b', 'c']);
  });

  it('filters out falsy values', () => {
    expect(uniqueValues(['a', '', 'b', '', 'c'], 10)).toEqual(['a', 'b', 'c']);
  });

  it('returns empty for empty input', () => {
    expect(uniqueValues([], 10)).toEqual([]);
  });
});

// ─── extractInterestingLines ─────────────────────────────────────────────────

describe('extractInterestingLines', () => {
  it('extracts lines matching pattern', () => {
    const messages = [
      { role: 'user' as const, content: 'This is an error\nAll fine here\nAnother failure' },
    ];
    const result = extractInterestingLines(messages, /error|failure/i, 10);
    expect(result).toHaveLength(2);
    expect(result.some((l) => l.includes('error'))).toBe(true);
    expect(result.some((l) => l.includes('failure'))).toBe(true);
  });

  it('respects the limit', () => {
    const messages = [{ role: 'user' as const, content: 'error1\nerror2\nerror3\nerror4' }];
    const result = extractInterestingLines(messages, /error/i, 2);
    expect(result.length).toBeLessThanOrEqual(2);
  });

  it('returns empty for no matches', () => {
    const messages = [{ role: 'user' as const, content: 'nothing interesting here' }];
    const result = extractInterestingLines(messages, /error/i, 10);
    expect(result).toEqual([]);
  });

  it('searches across multiple messages', () => {
    const messages = [
      { role: 'user' as const, content: 'first error' },
      { role: 'assistant' as const, content: 'second failure' },
    ];
    const result = extractInterestingLines(messages, /error|failure/i, 10);
    expect(result.length).toBe(2);
  });
});

// ─── extractFileRefs ─────────────────────────────────────────────────────────

describe('extractFileRefs', () => {
  it('extracts file references from messages', () => {
    const messages = [
      {
        role: 'user' as const,
        content: 'Look at src/components/App.tsx and tests/unit/foo.test.ts',
      },
    ];
    const refs = extractFileRefs(messages);
    expect(refs.length).toBeGreaterThanOrEqual(2);
    expect(refs.some((r) => r.includes('App.ts'))).toBe(true);
    expect(refs.some((r) => r.includes('foo.test.ts'))).toBe(true);
  });

  it('deduplicates file refs', () => {
    const messages = [{ role: 'user' as const, content: 'src/a.ts and src/a.ts again' }];
    const refs = extractFileRefs(messages);
    expect(refs.filter((r) => r.includes('a.ts')).length).toBe(1);
  });

  it('returns empty for no file references', () => {
    const messages = [{ role: 'user' as const, content: 'no files here' }];
    const refs = extractFileRefs(messages);
    expect(refs).toEqual([]);
  });

  it('limits results to 16', () => {
    const many = Array.from({ length: 30 }, (_, i) => `path/to/file${i}.ts`).join(' ');
    const messages = [{ role: 'user' as const, content: many }];
    const refs = extractFileRefs(messages);
    expect(refs.length).toBeLessThanOrEqual(16);
  });
});

// ─── extractExplicitFileRefsFromText ─────────────────────────────────────────

describe('extractExplicitFileRefsFromText', () => {
  it('extracts file refs from plain text', () => {
    const refs = extractExplicitFileRefsFromText('See electron/main.ts for details');
    expect(refs.some((r) => r.includes('main.ts'))).toBe(true);
  });

  it('returns empty for text without file refs', () => {
    const refs = extractExplicitFileRefsFromText('No files mentioned here');
    expect(refs).toEqual([]);
  });
});

// ─── uniqueFilePaths ─────────────────────────────────────────────────────────

describe('uniqueFilePaths', () => {
  it('deduplicates and trims paths', () => {
    const result = uniqueFilePaths(['  a.ts ', ' b.ts', 'a.ts  '], 10);
    expect(result).toEqual(['a.ts', 'b.ts']);
  });

  it('filters empty strings', () => {
    const result = uniqueFilePaths(['a.ts', '', '  ', 'b.ts'], 10);
    expect(result).toEqual(['a.ts', 'b.ts']);
  });

  it('respects limit', () => {
    const result = uniqueFilePaths(['a.ts', 'b.ts', 'c.ts'], 2);
    expect(result).toEqual(['a.ts', 'b.ts']);
  });
});

// ─── resolveContextFilePath ──────────────────────────────────────────────────

describe('resolveContextFilePath', () => {
  const project: ContextProject = { name: 'test', rootPath: '/Users/test/project' };

  it('resolves absolute path with project', () => {
    const result = resolveContextFilePath(project, '/Users/test/project/src/main.ts');
    expect(result).toBeDefined();
    expect(result!.fullPath).toContain('main.ts');
    expect(result!.relativePath).toBe('src/main.ts');
  });

  it('resolves absolute path outside project without relative', () => {
    const result = resolveContextFilePath(project, '/etc/hosts');
    expect(result).toBeDefined();
    expect(result!.relativePath).toBeUndefined();
  });

  it('resolves relative path with project', () => {
    const result = resolveContextFilePath(project, 'src/main.ts');
    expect(result).toBeDefined();
    expect(result!.fullPath).toContain('main.ts');
    expect(result!.relativePath).toBe('src/main.ts');
  });

  it('normalizes logical relative paths to POSIX separators', () => {
    const result = resolveContextFilePath(project, 'src\\main.ts');
    expect(result).toBeDefined();
    expect(result!.relativePath).toBe('src/main.ts');
  });

  it('returns undefined for relative path without project', () => {
    const result = resolveContextFilePath(undefined, 'src/main.ts');
    expect(result).toBeUndefined();
  });

  it('resolves absolute path without project', () => {
    const result = resolveContextFilePath(undefined, '/Users/test/file.ts');
    expect(result).toBeDefined();
    expect(result!.relativePath).toBeUndefined();
  });
});

// ─── extractQuotedSearchPatterns ─────────────────────────────────────────────

describe('extractQuotedSearchPatterns', () => {
  it('extracts double-quoted patterns', () => {
    const patterns = extractQuotedSearchPatterns('Search for "hello world" in code');
    expect(patterns).toContain('hello world');
  });

  it('extracts backtick-quoted patterns', () => {
    const patterns = extractQuotedSearchPatterns('Search for `someFunction` in files');
    expect(patterns).toContain('someFunction');
  });

  it('extracts single-quoted patterns', () => {
    const patterns = extractQuotedSearchPatterns("Find 'componentDidMount' here");
    expect(patterns).toContain('componentDidMount');
  });

  it('skips patterns with slashes', () => {
    const patterns = extractQuotedSearchPatterns('Find "path/to/file" here');
    expect(patterns).toEqual([]);
  });

  it('skips patterns shorter than 3 chars', () => {
    const patterns = extractQuotedSearchPatterns('Find "ab" here');
    expect(patterns).toEqual([]);
  });

  it('skips empty patterns', () => {
    const patterns = extractQuotedSearchPatterns('Find "" here');
    expect(patterns).toEqual([]);
  });
});

// ─── stableSummaryId ─────────────────────────────────────────────────────────

describe('stableSummaryId', () => {
  it('produces consistent IDs', () => {
    const id1 = stableSummaryId('session-1', 'msg-a', 'msg-b');
    const id2 = stableSummaryId('session-1', 'msg-a', 'msg-b');
    expect(id1).toBe(id2);
  });

  it('produces different IDs for different inputs', () => {
    const id1 = stableSummaryId('session-1', 'msg-a', 'msg-b');
    const id2 = stableSummaryId('session-2', 'msg-a', 'msg-b');
    expect(id1).not.toBe(id2);
  });

  it('starts with ctxsum prefix', () => {
    const id = stableSummaryId('s1', 'a', 'b');
    expect(id).toMatch(/^ctxsum:/);
  });

  it('sanitizes special characters', () => {
    const id = stableSummaryId('ses sion!', 'msg/a', 'msg@b');
    expect(id).not.toContain(' ');
    expect(id).not.toContain('!');
    expect(id).not.toContain('@');
  });

  it('limits to 240 chars', () => {
    const id = stableSummaryId('a'.repeat(100), 'b'.repeat(100), 'c'.repeat(100));
    expect(id.length).toBeLessThanOrEqual(240);
  });
});

// ─── formatJsonList ──────────────────────────────────────────────────────────

describe('formatJsonList', () => {
  it('returns JSON array for non-empty input', () => {
    expect(formatJsonList(['a', 'b'])).toBe('["a","b"]');
  });

  it('returns undefined for empty input', () => {
    expect(formatJsonList([])).toBeUndefined();
  });
});

// ─── stringifyToolPayload ────────────────────────────────────────────────────

describe('stringifyToolPayload', () => {
  it('returns undefined for null/undefined', () => {
    expect(stringifyToolPayload(null, 1000)).toBeUndefined();
    expect(stringifyToolPayload(undefined, 1000)).toBeUndefined();
  });

  it('returns string as-is if short enough', () => {
    expect(stringifyToolPayload('hello', 1000)).toBe('hello');
  });

  it('truncates long strings', () => {
    const long = 'a'.repeat(2000);
    const result = stringifyToolPayload(long, 100);
    expect(result).toBeDefined();
    expect(result!.length).toBeLessThanOrEqual(100);
    expect(result).toContain('[truncated]');
  });

  it('stringifies objects as JSON', () => {
    const result = stringifyToolPayload({ key: 'value' }, 1000);
    expect(result).toContain('"key"');
    expect(result).toContain('"value"');
  });

  it('returns undefined for empty string', () => {
    expect(stringifyToolPayload('', 1000)).toBeUndefined();
  });

  it('returns undefined for whitespace-only string', () => {
    expect(stringifyToolPayload('   ', 1000)).toBeUndefined();
  });
});

// ─── pickToolTarget ──────────────────────────────────────────────────────────

describe('pickToolTarget', () => {
  it('extracts path from input', () => {
    expect(pickToolTarget({ path: '/src/main.ts' })).toBe('/src/main.ts');
  });

  it('extracts filePath from input', () => {
    expect(pickToolTarget({ filePath: 'test.ts' })).toBe('test.ts');
  });

  it('extracts command from input', () => {
    expect(pickToolTarget({ command: 'npm test' })).toBe('npm test');
  });

  it('extracts query from input', () => {
    expect(pickToolTarget({ query: 'search term' })).toBe('search term');
  });

  it('extracts url from input', () => {
    expect(pickToolTarget({ url: 'https://example.com' })).toBe('https://example.com');
  });

  it('returns undefined for null input', () => {
    expect(pickToolTarget(null)).toBeUndefined();
  });

  it('returns undefined for array input', () => {
    expect(pickToolTarget([1, 2, 3])).toBeUndefined();
  });

  it('returns undefined for empty object', () => {
    expect(pickToolTarget({})).toBeUndefined();
  });

  it('returns undefined for non-object input', () => {
    expect(pickToolTarget('string')).toBeUndefined();
  });

  it('prioritizes path over other keys', () => {
    expect(pickToolTarget({ path: '/a', command: '/b' })).toBe('/a');
  });

  it('skips empty string values', () => {
    expect(pickToolTarget({ path: '', command: 'npm test' })).toBe('npm test');
  });
});

// ─── extractImportantToolLines ───────────────────────────────────────────────

describe('extractImportantToolLines', () => {
  it('returns empty for undefined input', () => {
    expect(extractImportantToolLines(undefined)).toEqual([]);
  });

  it('extracts lines with error keyword', () => {
    const result = extractImportantToolLines('line1\nError: something failed\nline3');
    expect(result.length).toBeGreaterThanOrEqual(1);
    expect(result.some((l) => /error/i.test(l))).toBe(true);
  });

  it('extracts lines with success keyword', () => {
    const result = extractImportantToolLines('Compiling...\nBuild success\nDone');
    expect(result.some((l) => /success/i.test(l))).toBe(true);
  });

  it('returns empty for no matching keywords', () => {
    const result = extractImportantToolLines('just some\nplain text\nnothing special');
    expect(result).toEqual([]);
  });

  it('respects the limit', () => {
    const text = 'error1\nerror2\nerror3\nerror4\nerror5\nerror6';
    const result = extractImportantToolLines(text, 3);
    expect(result.length).toBeLessThanOrEqual(3);
  });
});

// ─── isLockedContextItem ─────────────────────────────────────────────────────

describe('isLockedContextItem', () => {
  it('returns true for system kind', () => {
    expect(isLockedContextItem({ kind: 'system' } as ContextItem)).toBe(true);
  });

  it('returns true for active-request kind', () => {
    expect(isLockedContextItem({ kind: 'active-request' } as ContextItem)).toBe(true);
  });

  it('returns false for history kind', () => {
    expect(isLockedContextItem({ kind: 'history' } as ContextItem)).toBe(false);
  });

  it('returns false for project kind', () => {
    expect(isLockedContextItem({ kind: 'project' } as ContextItem)).toBe(false);
  });

  it('returns false for attachment kind', () => {
    expect(isLockedContextItem({ kind: 'attachment' } as ContextItem)).toBe(false);
  });
});

// ─── applyContextControls ────────────────────────────────────────────────────

describe('applyContextControls', () => {
  const items: ContextItem[] = [
    { id: 'a', kind: 'history', title: 'A', content: 'a', priority: 50, estimatedTokens: 10 },
    { id: 'b', kind: 'system', title: 'B', content: 'b', priority: 50, estimatedTokens: 10 },
    { id: 'c', kind: 'project', title: 'C', content: 'c', priority: 50, estimatedTokens: 10 },
  ];

  it('returns all items when no controls provided', () => {
    const result = applyContextControls(items);
    expect(result).toHaveLength(3);
  });

  it('excludes non-locked items', () => {
    const result = applyContextControls(items, { excludedItemIds: ['a'] });
    expect(result).toHaveLength(2);
    expect(result.find((i) => i.id === 'a')).toBeUndefined();
  });

  it('cannot exclude locked items (system)', () => {
    const result = applyContextControls(items, { excludedItemIds: ['b'] });
    expect(result).toHaveLength(3);
    const lockedItem = result.find((i) => i.id === 'b');
    expect(lockedItem).toBeDefined();
    expect(lockedItem!.control?.locked).toBe(true);
    expect(lockedItem!.control?.reason).toBe('locked-system-item');
  });

  it('pins non-locked items and boosts priority', () => {
    const result = applyContextControls(items, { pinnedItemIds: ['a'] });
    const pinned = result.find((i) => i.id === 'a');
    expect(pinned!.control?.pinned).toBe(true);
    expect(pinned!.control?.reason).toBe('user-pinned');
    expect(pinned!.priority).toBe(62); // 50 + 12
  });

  it('pins locked items without priority boost beyond 98', () => {
    const result = applyContextControls(items, { pinnedItemIds: ['b'] });
    const pinned = result.find((i) => i.id === 'b');
    expect(pinned!.control?.pinned).toBe(true);
    // locked items don't get priority boost
    expect(pinned!.priority).toBe(50);
  });

  it('handles empty controls', () => {
    const result = applyContextControls(items, {});
    expect(result).toHaveLength(3);
  });
});

// ─── buildBudget ─────────────────────────────────────────────────────────────

describe('buildBudget', () => {
  const items: ContextItem[] = [
    { id: '1', kind: 'system', title: 'Sys', content: '', priority: 0, estimatedTokens: 500 },
    { id: '2', kind: 'history', title: 'Hist', content: '', priority: 0, estimatedTokens: 300 },
    { id: '3', kind: 'project', title: 'Proj', content: '', priority: 0, estimatedTokens: 200 },
  ];

  it('calculates total estimated tokens', () => {
    const budget = buildBudget(items, 10000);
    expect(budget.estimatedTokens).toBe(1000);
  });

  it('calculates remaining tokens', () => {
    const budget = buildBudget(items, 10000);
    expect(budget.remainingTokens).toBe(9000);
  });

  it('calculates usage ratio', () => {
    const budget = buildBudget(items, 10000);
    expect(budget.usageRatio).toBeCloseTo(0.1);
  });

  it('reports normal pressure when below warning threshold', () => {
    const budget = buildBudget(items, 10000);
    expect(budget.pressure).toBe('normal');
  });

  it('reports warning pressure', () => {
    // 0.75 ratio > CONTEXT_WARNING_THRESHOLD (0.7)
    const heavyItems: ContextItem[] = [
      { id: '1', kind: 'history', title: '', content: '', priority: 0, estimatedTokens: 7500 },
    ];
    const budget = buildBudget(heavyItems, 10000);
    expect(budget.pressure).toBe('warning');
  });

  it('reports critical pressure', () => {
    // 0.9 ratio >= CONTEXT_COMPACT_THRESHOLD (0.85)
    const heavyItems: ContextItem[] = [
      { id: '1', kind: 'history', title: '', content: '', priority: 0, estimatedTokens: 9000 },
    ];
    const budget = buildBudget(heavyItems, 10000);
    expect(budget.pressure).toBe('critical');
  });

  it('reports over-limit pressure', () => {
    const heavyItems: ContextItem[] = [
      { id: '1', kind: 'history', title: '', content: '', priority: 0, estimatedTokens: 12000 },
    ];
    const budget = buildBudget(heavyItems, 10000);
    expect(budget.pressure).toBe('over-limit');
  });

  it('returns 0 remaining when over budget', () => {
    const heavyItems: ContextItem[] = [
      { id: '1', kind: 'history', title: '', content: '', priority: 0, estimatedTokens: 15000 },
    ];
    const budget = buildBudget(heavyItems, 10000);
    expect(budget.remainingTokens).toBe(0);
  });

  it('groups tokens by kind', () => {
    const budget = buildBudget(items, 10000);
    expect(budget.byKind['system']).toBe(500);
    expect(budget.byKind['history']).toBe(300);
    expect(budget.byKind['project']).toBe(200);
  });

  it('counts items and truncated items', () => {
    const itemsWithTrunc: ContextItem[] = [
      {
        id: '1',
        kind: 'history',
        title: '',
        content: '',
        priority: 0,
        estimatedTokens: 100,
        truncated: true,
      },
      { id: '2', kind: 'history', title: '', content: '', priority: 0, estimatedTokens: 100 },
    ];
    const budget = buildBudget(itemsWithTrunc, 10000);
    expect(budget.itemCount).toBe(2);
    expect(budget.truncatedItemCount).toBe(1);
  });

  it('handles empty items', () => {
    const budget = buildBudget([], 10000);
    expect(budget.estimatedTokens).toBe(0);
    expect(budget.remainingTokens).toBe(10000);
    expect(budget.itemCount).toBe(0);
    expect(budget.pressure).toBe('normal');
  });

  it('handles zero budget', () => {
    const budget = buildBudget(items, 0);
    expect(budget.usageRatio).toBe(0);
    expect(budget.remainingTokens).toBe(0);
  });

  it('includes byBucket breakdown', () => {
    const budget = buildBudget(items, 10000);
    expect(budget.byBucket).toBeDefined();
    expect(budget.byBucket.systemRules).toBeDefined();
    expect(budget.byBucket.systemRules.label).toBeTruthy();
    expect(budget.byBucket.systemRules.budgetTokens).toBeGreaterThanOrEqual(1);
  });
});

// ─── summarizeBudget ─────────────────────────────────────────────────────────

describe('summarizeBudget', () => {
  it('produces a summary string', () => {
    const budget = buildBudget(
      [
        { id: '1', kind: 'system', title: '', content: '', priority: 0, estimatedTokens: 100 },
        { id: '2', kind: 'history', title: '', content: '', priority: 0, estimatedTokens: 200 },
      ],
      10000
    );
    const summary = summarizeBudget(budget);
    expect(summary).toContain('2 context item(s)');
    expect(summary).toContain('300');
    expect(summary).toContain('10000');
    expect(summary).toContain('system:');
    expect(summary).toContain('history:');
  });

  it('includes truncated count when present', () => {
    const budget = buildBudget(
      [
        {
          id: '1',
          kind: 'history',
          title: '',
          content: '',
          priority: 0,
          estimatedTokens: 100,
          truncated: true,
        },
      ],
      10000
    );
    const summary = summarizeBudget(budget);
    expect(summary).toContain('truncated');
  });

  it('omits truncated count when none', () => {
    const budget = buildBudget(
      [{ id: '1', kind: 'history', title: '', content: '', priority: 0, estimatedTokens: 100 }],
      10000
    );
    const summary = summarizeBudget(budget);
    expect(summary).not.toContain('truncated');
  });
});

// ─── stableToolDigestId ──────────────────────────────────────────────────────

describe('stableToolDigestId', () => {
  it('produces consistent IDs for same input', () => {
    const req: RecordToolDigestRequest = {
      sessionId: 's1',
      runId: 'r1',
      stepId: 'step1',
      toolName: 'readFile',
      status: 'complete',
    };
    const id1 = stableToolDigestId(req);
    const id2 = stableToolDigestId(req);
    expect(id1).toBe(id2);
  });

  it('starts with tooldig prefix', () => {
    const req: RecordToolDigestRequest = {
      sessionId: 's1',
      toolName: 'test',
      status: 'complete',
    };
    expect(stableToolDigestId(req)).toMatch(/^tooldig:/);
  });

  it('includes runId and stepId when provided', () => {
    const req: RecordToolDigestRequest = {
      sessionId: 's1',
      runId: 'r1',
      stepId: 'step1',
      toolName: 'readFile',
      status: 'complete',
    };
    const id = stableToolDigestId(req);
    expect(id).toContain('r1');
    expect(id).toContain('step1');
  });

  it('uses fallback when runId/stepId missing', () => {
    const req: RecordToolDigestRequest = {
      sessionId: 's1',
      toolName: 'test',
      status: 'complete',
    };
    const id = stableToolDigestId(req);
    expect(id).toContain('tooldig:s1:run:');
  });

  it('sanitizes special characters', () => {
    const req: RecordToolDigestRequest = {
      sessionId: 'ses sion!',
      toolName: 'read file',
      status: 'complete',
    };
    const id = stableToolDigestId(req);
    expect(id).not.toContain(' ');
    expect(id).not.toContain('!');
  });

  it('limits to 240 chars', () => {
    const req: RecordToolDigestRequest = {
      sessionId: 'a'.repeat(100),
      runId: 'b'.repeat(100),
      stepId: 'c'.repeat(100),
      toolName: 'd'.repeat(100),
      status: 'complete',
    };
    expect(stableToolDigestId(req).length).toBeLessThanOrEqual(240);
  });
});

// ─── buildToolDigestContent ──────────────────────────────────────────────────

describe('buildToolDigestContent', () => {
  it('builds basic digest with tool name and status', () => {
    const req: RecordToolDigestRequest = {
      sessionId: 's1',
      toolName: 'readFile',
      status: 'complete',
    };
    const content = buildToolDigestContent(req);
    expect(content).toContain('Tool: readFile');
    expect(content).toContain('Status: complete');
  });

  it('includes target when input has path', () => {
    const req: RecordToolDigestRequest = {
      sessionId: 's1',
      toolName: 'readFile',
      status: 'complete',
      input: { path: '/src/main.ts' },
    };
    const content = buildToolDigestContent(req);
    expect(content).toContain('Target: /src/main.ts');
  });

  it('includes stepId when provided', () => {
    const req: RecordToolDigestRequest = {
      sessionId: 's1',
      stepId: 'step-1',
      toolName: 'test',
      status: 'complete',
    };
    const content = buildToolDigestContent(req);
    expect(content).toContain('Step: step-1');
  });

  it('includes error when provided', () => {
    const req: RecordToolDigestRequest = {
      sessionId: 's1',
      toolName: 'test',
      status: 'error',
      error: 'Something went wrong',
    };
    const content = buildToolDigestContent(req);
    expect(content).toContain('Error:');
    expect(content).toContain('Something went wrong');
  });

  it('includes result when no error', () => {
    const req: RecordToolDigestRequest = {
      sessionId: 's1',
      toolName: 'test',
      status: 'complete',
      rawResult: 'file content here',
    };
    const content = buildToolDigestContent(req);
    expect(content).toContain('Result:');
  });
});

// ─── countJsonList ───────────────────────────────────────────────────────────

describe('countJsonList', () => {
  it('returns 0 for null/undefined', () => {
    expect(countJsonList(null)).toBe(0);
    expect(countJsonList(undefined)).toBe(0);
  });

  it('counts array items', () => {
    expect(countJsonList('["a","b","c"]')).toBe(3);
  });

  it('returns 0 for empty array', () => {
    expect(countJsonList('[]')).toBe(0);
  });

  it('returns 0 for non-array JSON', () => {
    expect(countJsonList('"hello"')).toBe(0);
    expect(countJsonList('123')).toBe(0);
    expect(countJsonList('{}')).toBe(0);
  });

  it('returns 0 for invalid JSON', () => {
    expect(countJsonList('not json')).toBe(0);
  });
});

// ─── parseJsonList ───────────────────────────────────────────────────────────

describe('parseJsonList', () => {
  it('returns empty for null/undefined', () => {
    expect(parseJsonList(null)).toEqual([]);
    expect(parseJsonList(undefined)).toEqual([]);
  });

  it('parses a valid JSON array', () => {
    expect(parseJsonList('["a","b","c"]')).toEqual(['a', 'b', 'c']);
  });

  it('filters non-string items', () => {
    expect(parseJsonList('[1, "a", null, "b", true]')).toEqual(['a', 'b']);
  });

  it('filters empty strings', () => {
    expect(parseJsonList('["a", "", "  ", "b"]')).toEqual(['a', 'b']);
  });

  it('respects the limit', () => {
    expect(parseJsonList('["a","b","c","d","e","f"]', 3)).toEqual(['a', 'b', 'c']);
  });

  it('returns empty for non-array JSON', () => {
    expect(parseJsonList('"hello"')).toEqual([]);
    expect(parseJsonList('{}')).toEqual([]);
  });

  it('returns empty for invalid JSON', () => {
    expect(parseJsonList('not json')).toEqual([]);
  });

  it('truncates long strings to one line', () => {
    const longStr = 'a'.repeat(200);
    const result = parseJsonList(JSON.stringify([longStr]));
    expect(result.length).toBe(1);
    expect(result[0].length).toBeLessThanOrEqual(180);
  });
});

// ─── contextSummaryToCompactionResult ────────────────────────────────────────

describe('contextSummaryToCompactionResult', () => {
  const summary: ContextSummaryDB = {
    id: 'sum-1',
    session_id: 'sess-1',
    range_start_message_id: 'msg-1',
    range_end_message_id: 'msg-10',
    summary: 'Compressed messages',
    decisions_json: '["chose React", "picked Vitest"]',
    todos_json: '["add tests", "fix bug"]',
    files_json: '["src/main.ts"]',
    open_questions_json: '["why this approach?"]',
    tokens_before: 5000,
    tokens_after: 1200,
    created_at: '2024-01-01',
  };

  it('maps all fields correctly', () => {
    const result = contextSummaryToCompactionResult(summary, 'manual', 'created', 8);
    expect(result.status).toBe('created');
    expect(result.reason).toBe('manual');
    expect(result.sessionId).toBe('sess-1');
    expect(result.summaryId).toBe('sum-1');
    expect(result.rangeStartMessageId).toBe('msg-1');
    expect(result.rangeEndMessageId).toBe('msg-10');
    expect(result.compressedMessageCount).toBe(8);
    expect(result.tokensBefore).toBe(5000);
    expect(result.tokensAfter).toBe(1200);
  });

  it('parses JSON lists', () => {
    const result = contextSummaryToCompactionResult(summary, 'manual', 'created', 8);
    expect(result.decisions).toEqual(['chose React', 'picked Vitest']);
    expect(result.todos).toEqual(['add tests', 'fix bug']);
    expect(result.files).toEqual(['src/main.ts']);
    expect(result.openQuestions).toEqual(['why this approach?']);
  });

  it('counts JSON list items', () => {
    const result = contextSummaryToCompactionResult(summary, 'manual', 'created', 8);
    expect(result.decisionsCount).toBe(2);
    expect(result.todosCount).toBe(2);
    expect(result.filesCount).toBe(1);
    expect(result.openQuestionsCount).toBe(1);
  });

  it('handles null JSON fields', () => {
    const sparse: ContextSummaryDB = {
      id: 'sum-2',
      session_id: 'sess-2',
      range_start_message_id: 'msg-1',
      range_end_message_id: 'msg-2',
      summary: 'test',
      decisions_json: null,
      todos_json: null,
      files_json: null,
      open_questions_json: null,
      tokens_before: null,
      tokens_after: null,
      created_at: '2024-01-01',
    };
    const result = contextSummaryToCompactionResult(sparse, 'not-needed', 'skipped', 0);
    expect(result.decisionsCount).toBe(0);
    expect(result.todosCount).toBe(0);
    expect(result.filesCount).toBe(0);
    expect(result.openQuestionsCount).toBe(0);
    expect(result.tokensBefore).toBeUndefined();
    expect(result.tokensAfter).toBeUndefined();
  });
});

// ─── buildExtractiveSummary ──────────────────────────────────────────────────

describe('buildExtractiveSummary', () => {
  const messages = [
    { role: 'user' as const, content: 'I decided to use React for the frontend', id: 'msg-1' },
    {
      role: 'assistant' as const,
      content: 'Good choice! Next step is to set up tests.',
      id: 'msg-2',
    },
    {
      role: 'user' as const,
      content: 'Also need to fix the login bug in src/auth.ts',
      id: 'msg-3',
    },
  ];

  it('builds a summary with required fields', () => {
    const summary = buildExtractiveSummary('sess-1', messages);
    expect(summary).toBeDefined();
    expect(summary!.id).toMatch(/^ctxsum:/);
    expect(summary!.session_id).toBe('sess-1');
    expect(summary!.range_start_message_id).toBe('msg-1');
    expect(summary!.range_end_message_id).toBe('msg-3');
    expect(summary!.summary).toContain('msg-1');
    expect(summary!.summary).toContain('msg-3');
  });

  it('extracts decisions', () => {
    const summary = buildExtractiveSummary('sess-1', messages);
    expect(summary!.decisions_json).toBeTruthy();
    const decisions = JSON.parse(summary!.decisions_json!);
    expect(decisions.some((d: string) => /decided/i.test(d))).toBe(true);
  });

  it('extracts todos', () => {
    const summary = buildExtractiveSummary('sess-1', messages);
    expect(summary!.todos_json).toBeTruthy();
    const todos = JSON.parse(summary!.todos_json!);
    expect(todos.some((t: string) => /next|fix/i.test(t))).toBe(true);
  });

  it('extracts file references', () => {
    const summary = buildExtractiveSummary('sess-1', messages);
    expect(summary!.files_json).toBeTruthy();
    const files = JSON.parse(summary!.files_json!);
    expect(files.some((f: string) => f.includes('auth.ts'))).toBe(true);
  });

  it('returns undefined for empty messages', () => {
    expect(buildExtractiveSummary('sess-1', [])).toBeUndefined();
  });

  it('returns undefined for messages without ids', () => {
    const bad = [{ role: 'user' as const, content: 'hello' }];
    expect(buildExtractiveSummary('sess-1', bad)).toBeUndefined();
  });

  it('estimates tokens before and after', () => {
    const summary = buildExtractiveSummary('sess-1', messages);
    expect(summary!.tokens_before).toBeGreaterThanOrEqual(1);
    expect(summary!.tokens_after).toBeGreaterThanOrEqual(1);
  });
});
