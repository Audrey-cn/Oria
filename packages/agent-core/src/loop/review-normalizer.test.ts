import { describe, it, expect } from 'vitest';
import {
  parseReviewFindings,
  sortFindings,
  summarizeFindings,
  buildReviewResult,
  renderReviewReport,
} from './review-normalizer';
import type { ReviewFinding } from '../contracts/review';

function f(over: Partial<ReviewFinding>): ReviewFinding {
  return {
    dimension: 'maintainability',
    severity: 'warning',
    confidence: 'medium',
    title: 't',
    detail: 'd',
    ...over,
  };
}

describe('review-normalizer', () => {
  it('parses JSON-lines reviewer output', () => {
    const raw = [
      '{"severity":"critical","confidence":"high","checker":"security","title":"SQL injection","description":"unsanitized","filePath":"db.ts","lineStart":42}',
      '{"severity":"suggestion","confidence":"low","checker":"style","title":"magic number","filePath":"a.ts"}',
    ].join('\n');
    const out = parseReviewFindings(raw);
    expect(out).toHaveLength(2);
    // sorted: critical first
    expect(out[0].title).toBe('SQL injection');
    expect(out[0].dimension).toBe('security');
    expect(out[0].detail).toBe('unsanitized');
    expect(out[0].lineStart).toBe(42);
  });

  it('parses a JSON array inside a code fence', () => {
    const raw =
      '```json\n[{"severity":"warning","confidence":"medium","dimension":"performance","title":"N+1 query","detail":"loop hits db"}]\n```';
    const out = parseReviewFindings(raw);
    expect(out).toHaveLength(1);
    expect(out[0].dimension).toBe('performance');
  });

  it('treats the "no issues" sentinel as empty', () => {
    expect(parseReviewFindings('{"ok":true,"message":"No issues found."}')).toHaveLength(0);
    expect(parseReviewFindings('')).toHaveLength(0);
  });

  it('coerces unknown severity/confidence/dimension to safe defaults', () => {
    const out = parseReviewFindings(
      '{"severity":"error","title":"x","detail":"y","checker":"nonsense"}'
    );
    expect(out[0].severity).toBe('critical'); // error → critical
    expect(out[0].confidence).toBe('low'); // missing → low (honest default)
    expect(out[0].dimension).toBe('maintainability'); // unknown → fallback
  });

  it('drops objects with neither title nor detail', () => {
    expect(parseReviewFindings('{"severity":"warning"}')).toHaveLength(0);
  });

  it('de-duplicates by file + line + title', () => {
    const raw = [
      '{"title":"dup","filePath":"a.ts","lineStart":1,"detail":"x"}',
      '{"title":"dup","filePath":"a.ts","lineStart":1,"detail":"x"}',
    ].join('\n');
    expect(parseReviewFindings(raw)).toHaveLength(1);
  });

  it('skips malformed lines without throwing', () => {
    const raw = ['not json', '{bad', '{"title":"ok","detail":"d"}'].join('\n');
    expect(parseReviewFindings(raw)).toHaveLength(1);
  });

  it('sortFindings ranks severity then confidence', () => {
    const sorted = sortFindings([
      f({ severity: 'suggestion', confidence: 'high', title: 's' }),
      f({ severity: 'critical', confidence: 'low', title: 'c' }),
      f({ severity: 'warning', confidence: 'high', title: 'w-hi' }),
      f({ severity: 'warning', confidence: 'low', title: 'w-lo' }),
    ]);
    expect(sorted.map((x) => x.title)).toEqual(['c', 'w-hi', 'w-lo', 's']);
  });

  it('summarizeFindings reports counts by severity', () => {
    expect(summarizeFindings([])).toBe('No issues found.');
    const s = summarizeFindings([
      f({ severity: 'critical' }),
      f({ severity: 'warning' }),
      f({ severity: 'warning' }),
    ]);
    expect(s).toContain('3 findings');
    expect(s).toContain('1 critical');
    expect(s).toContain('2 warning');
  });

  it('buildReviewResult sorts and summarizes', () => {
    const result = buildReviewResult([
      f({ severity: 'suggestion', title: 's' }),
      f({ severity: 'critical', title: 'c' }),
    ]);
    expect(result.findings[0].title).toBe('c');
    expect(result.summary).toContain('2 findings');
  });

  it('renderReviewReport produces compact readable text', () => {
    const result = buildReviewResult([
      f({
        severity: 'critical',
        confidence: 'high',
        dimension: 'security',
        title: 'XSS',
        detail: 'unescaped html',
        filePath: 'ui.tsx',
        lineStart: 10,
        suggestion: 'escape it',
      }),
    ]);
    const text = renderReviewReport(result);
    expect(text).toContain('XSS');
    expect(text).toContain('ui.tsx:10');
    expect(text).toContain('security');
    expect(text).toContain('fix: escape it');
  });

  it('renderReviewReport of an empty result is just the summary', () => {
    expect(renderReviewReport(buildReviewResult([]))).toBe('No issues found.');
  });
});
