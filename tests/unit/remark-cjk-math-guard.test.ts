import { describe, expect, it } from 'vitest';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkStringify from 'remark-stringify';
import remarkMath from 'remark-math';
import { remarkCjkMathGuard } from '../../src/shared/lib/remarkCjkMathGuard';

function renderMarkdown(source: string): string {
  return unified()
    .use(remarkParse)
    .use(remarkMath)
    .use(remarkCjkMathGuard)
    .use(remarkStringify)
    .processSync(source)
    .toString();
}

describe('remarkCjkMathGuard', () => {
  it('downgrades inline math containing Han characters to plain text', () => {
    const output = renderMarkdown('输入 $0.435/M 输出 $0.87/M，上下文 393K');
    expect(output).toContain('输入 0.435/M 输出 0.87/M，上下文 393K');
    expect(output).not.toContain('$');
  });

  it('downgrades display math containing Han characters', () => {
    const output = renderMarkdown('$$\n输出结果\n$$');
    expect(output).toContain('输出结果');
    expect(output).not.toContain('$$');
  });

  it('keeps valid inline and display math untouched', () => {
    expect(renderMarkdown('能量 $E=mc^2$ 守恒')).toContain('$E=mc^2$');
    expect(renderMarkdown('$$\nE=mc^2\n$$')).toContain('$$\nE=mc^2\n$$');
  });
});
