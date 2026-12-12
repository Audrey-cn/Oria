import { describe, it, expect } from 'vitest';
import { normalizeMarkdownOutput } from '../../src/modules/chat-shell/model/normalizeMarkdownOutput';

describe('normalizeMarkdownOutput', () => {
  it('splits CRLF source runs without altering adjacent CRLF fenced code', () => {
    expect(
      normalizeMarkdownOutput('Sources: [1] a [2] b\r\n\r\n```md\r\nSources: [3] c [4] d\r\n```')
    ).toBe('Sources:\r\n- [1] a\r\n- [2] b\r\n\r\n```md\r\nSources: [3] c [4] d\r\n```');
  });
  it('does not split numeric brackets inside a source URL', () => {
    expect(
      normalizeMarkdownOutput('Sources: [1] https://a.test/[9] — A [2] https://b.test — B')
    ).toBe('Sources:\n- [1] https://a.test/[9] — A\n- [2] https://b.test — B');
  });
  it.each([
    '```md\nSources: [1] a [2] b\n```\n```md\nSources: [3] c [4] d\n```',
    '````md\nSources: [1] a [2] b\n`````',
    '~~~md\nSources: [1] a [2] b',
    'Use ``literal ` Sources: [1] a [2] b`` and `[3]  code`.',
  ])(
    'preserves complete code source including adjacent, longer and unclosed fences: %s',
    (input) => {
      expect(normalizeMarkdownOutput(input)).toBe(input);
    }
  );

  it('preserves paragraph boundaries and reference definitions', () => {
    const input = 'First paragraph\n\n[1] is a new paragraph\n\n[2]: https://example.com';
    expect(normalizeMarkdownOutput(input)).toBe(input);
  });

  it('preserves literal placeholder-looking text', () => {
    const input = '__CODE_BLOCK_0__ and `[1]  code`';
    expect(normalizeMarkdownOutput(input)).toBe(input);
  });

  it('splits sources around inline code without moving a marker to the preceding item', () => {
    expect(
      normalizeMarkdownOutput('参考来源：[1] https://a.test — `a  [8]` [2] https://b.test — B')
    ).toBe('参考来源：\n- [1] https://a.test — `a  [8]`\n- [2] https://b.test — B');
  });
  it('preserves fenced code blocks untouched', () => {
    const input = `Some text before

\`\`\`javascript
const x = [1];
function test() {
  return [2];
}
\`\`\`

Some text after`;

    const result = normalizeMarkdownOutput(input);
    expect(result).toContain('const x = [1];');
    expect(result).toContain('function test() {');
    expect(result).toContain('return [2];');
  });

  it('preserves inline code untouched', () => {
    const input = 'Use `[1]` and `[2]` in your code.';
    const result = normalizeMarkdownOutput(input);
    expect(result).toBe(input);
  });

  it('splits single-line Sources citation run into list items', () => {
    const input =
      'Sources: [1] https://example.com — Title One [2] https://example2.com — Title Two [3] https://example3.com — Title Three';
    const result = normalizeMarkdownOutput(input);

    expect(result).toContain('Sources:\n');
    expect(result).toContain('- [1] https://example.com — Title One');
    expect(result).toContain('- [2] https://example2.com — Title Two');
    expect(result).toContain('- [3] https://example3.com — Title Three');
  });

  it('splits Chinese 参考来源 citation run into list items', () => {
    const input = '参考来源: [1] https://example.com — 标题一 [2] https://example2.com — 标题二';
    const result = normalizeMarkdownOutput(input);

    expect(result).toContain('参考来源:\n');
    expect(result).toContain('- [1] https://example.com — 标题一');
    expect(result).toContain('- [2] https://example2.com — 标题二');
  });

  it('preserves citation markers inside code blocks', () => {
    const input = `Sources: [1] https://example.com — Title

\`\`\`javascript
// This [1] should stay inside the code block
const arr = [1, 2, 3];
\`\`\``;

    const result = normalizeMarkdownOutput(input);
    expect(result).toContain('- [1] https://example.com — Title');
    expect(result).toContain('// This [1] should stay inside the code block');
    expect(result).toContain('const arr = [1, 2, 3];');
  });

  it('ensures inline citation markers stay attached', () => {
    const input = 'According to research  [1]  the results show  [2]  significant improvement.';
    const result = normalizeMarkdownOutput(input);

    // Should normalize excessive whitespace before citations
    expect(result).toContain('[1]');
    expect(result).toContain('[2]');
    expect(result).not.toMatch(/\s{2,}\[/); // No double spaces before citations
  });

  it('handles empty input', () => {
    expect(normalizeMarkdownOutput('')).toBe('');
  });

  it('handles input with only code blocks', () => {
    const input = '```\ncode\n```';
    const result = normalizeMarkdownOutput(input);
    expect(result).toBe(input);
  });

  it('handles mixed content with citations outside code blocks', () => {
    const input = `Research shows [1] that

\`\`\`python
data = [1, 2, 3]
\`\`\`

More evidence [2] supports this.

Sources: [1] https://example.com — Study [2] https://example2.com — Paper`;

    const result = normalizeMarkdownOutput(input);

    // Code block preserved
    expect(result).toContain('data = [1, 2, 3]');

    // Inline citations preserved
    expect(result).toContain('Research shows [1] that');
    expect(result).toContain('More evidence [2] supports this.');

    // Sources list formatted
    expect(result).toContain('- [1] https://example.com — Study');
    expect(result).toContain('- [2] https://example2.com — Paper');
  });

  it('handles triple-tilde fenced code blocks', () => {
    const input = `~~~javascript
const x = [1];
~~~`;

    const result = normalizeMarkdownOutput(input);
    expect(result).toContain('const x = [1];');
  });

  it('preserves nested inline code', () => {
    const input = 'Use `code with [1] inside` for testing.';
    const result = normalizeMarkdownOutput(input);
    expect(result).toBe(input);
  });
});
