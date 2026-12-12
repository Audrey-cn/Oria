import { describe, it, expect } from 'vitest';
import { summarizeResponse } from '@/features/response-summary';

const longBody = Array.from(
  { length: 40 },
  (_, i) => `Line ${i + 1} of a fairly long answer.`
).join('\n');

describe('summarizeResponse — collapse decision', () => {
  it('does not collapse short content', () => {
    const result = summarizeResponse('A short reply.');
    expect(result.shouldCollapse).toBe(false);
    expect(result.charCount).toBe('A short reply.'.length);
    expect(result.lineCount).toBe(1);
  });

  it('collapses when line count exceeds threshold', () => {
    const result = summarizeResponse(longBody);
    expect(result.lineCount).toBe(40);
    expect(result.shouldCollapse).toBe(true);
  });

  it('collapses when char count exceeds threshold', () => {
    const result = summarizeResponse('x'.repeat(2000));
    expect(result.shouldCollapse).toBe(true);
  });

  it('handles empty content', () => {
    const result = summarizeResponse('');
    expect(result).toMatchObject({ shouldCollapse: false, charCount: 0, lineCount: 0, title: '' });
  });
});

describe('summarizeResponse — extraction', () => {
  const md = [
    '# Overview',
    'This is the intro sentence. A second one follows.',
    '',
    '## Details',
    '- bullet a',
    '- bullet b',
    '',
    '## Conclusion',
    'Wrap up here.',
  ].join('\n');

  it('uses the first heading as the title', () => {
    expect(summarizeResponse(md).title).toBe('Overview');
  });

  it('extracts a de-duplicated heading outline', () => {
    expect(summarizeResponse(md).outline).toEqual(['Overview', 'Details', 'Conclusion']);
  });

  it('falls back to the first sentence when there is no heading', () => {
    const result = summarizeResponse('This is the gist. More text after.');
    expect(result.title).toBe('This is the gist.');
  });

  it('drops code fences and markdown markers from the preview', () => {
    const withCode = '# Title\n```js\nconst secret = 1;\n```\nVisible **bold** text.';
    const { preview } = summarizeResponse(withCode);
    expect(preview).not.toContain('const secret');
    expect(preview).not.toContain('**');
    expect(preview).toContain('Visible');
  });

  it('caps outline length', () => {
    const many = Array.from({ length: 12 }, (_, i) => `## H${i}`).join('\n');
    expect(summarizeResponse(many, { maxOutline: 4 }).outline).toHaveLength(4);
  });
});
