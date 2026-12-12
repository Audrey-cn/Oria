import { describe, expect, it } from 'vitest';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { Root, Node } from 'mdast';
import {
  FADE_SEGMENT_DELAY_MS,
  FADE_SEGMENT_MAX_DELAY_MS,
  FADE_SEGMENT_OVERFLOW_MS,
  fadeDelayMs,
  remarkStreamingFade,
  splitWordSegments,
} from '../../src/modules/chat-shell/components/remarkStreamingFade';

const neverSettled = () => false;

function transform(source: string, isSettled: (key: string) => boolean = neverSettled): Root {
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkStreamingFade, { isStreaming: true, isSettled });
  return processor.runSync(processor.parse(source)) as Root;
}

interface SpanInfo {
  value: string;
  key?: string;
  className?: string;
  delay?: string;
}

function collectSpans(node: unknown, out: SpanInfo[] = []): SpanInfo[] {
  if (node && typeof node === 'object') {
    const n = node as {
      type?: string;
      value?: string;
      data?: {
        hName?: string;
        hProperties?: {
          'data-stream-fade-key'?: string;
          className?: string | string[];
          style?: Record<string, string>;
        };
      };
      children?: unknown[];
    };
    if (n.type === 'text' && n.data?.hName === 'span') {
      const className = n.data.hProperties?.className;
      out.push({
        value: n.value ?? '',
        key: n.data.hProperties?.['data-stream-fade-key'],
        className: Array.isArray(className) ? className[0] : className,
        delay: n.data.hProperties?.style?.['--fade-delay'],
      });
    }
    if (Array.isArray(n.children)) {
      for (const child of n.children) collectSpans(child, out);
    }
  }
  return out;
}

function collectByType(node: unknown, type: string, out: Node[] = []): Node[] {
  if (node && typeof node === 'object') {
    const n = node as { type?: string; children?: unknown[] };
    if (n.type === type) out.push(node as Node);
    if (Array.isArray(n.children)) {
      for (const child of n.children) collectByType(child, type, out);
    }
  }
  return out;
}

describe('fadeDelayMs（Codex jaa 公式）', () => {
  it('scales 16ms per word up to the 96ms cap', () => {
    expect(fadeDelayMs(0)).toBe(0);
    expect(fadeDelayMs(1)).toBe(16);
    expect(fadeDelayMs(5)).toBe(80);
    expect(fadeDelayMs(6)).toBe(96);
  });

  it('overflows 4ms per word past the cap', () => {
    expect(fadeDelayMs(7)).toBe(100);
    expect(fadeDelayMs(20)).toBe(152);
  });

  it('constants match contract values', () => {
    expect(FADE_SEGMENT_DELAY_MS).toBe(16);
    expect(FADE_SEGMENT_MAX_DELAY_MS).toBe(96);
    expect(FADE_SEGMENT_OVERFLOW_MS).toBe(4);
  });
});

describe('splitWordSegments', () => {
  it('splits latin words and merges trailing whitespace into the previous word', () => {
    expect(splitWordSegments('hello world ')).toEqual([
      { text: 'hello ', wordIndex: 0 },
      { text: 'world ', wordIndex: 1 },
    ]);
  });

  it('splits CJK into single-character segments', () => {
    expect(splitWordSegments('你好')).toEqual([
      { text: '你', wordIndex: 0 },
      { text: '好', wordIndex: 1 },
    ]);
  });

  it('keeps punctuation with the previous word (no extra delay step)', () => {
    expect(splitWordSegments('a, b')).toEqual([
      { text: 'a', wordIndex: 0 },
      { text: ', ', wordIndex: 0 },
      { text: 'b', wordIndex: 1 },
    ]);
  });

  it('mixes CJK and latin tokens', () => {
    expect(splitWordSegments('测试ok')).toEqual([
      { text: '测', wordIndex: 0 },
      { text: '试', wordIndex: 1 },
      { text: 'ok', wordIndex: 2 },
    ]);
  });
});

describe('remarkStreamingFade', () => {
  it('wraps each word in a span with animation class and measured delay', () => {
    const spans = collectSpans(transform('hello world'));
    expect(spans).toEqual([
      { value: 'hello ', key: '0', className: 'stream-fade', delay: '0ms' },
      { value: 'world', key: '1', className: 'stream-fade', delay: '16ms' },
    ]);
  });

  it('settled words keep the span and delay but drop the animation class', () => {
    const spans = collectSpans(transform('hello world', (key) => key === '0'));
    expect(spans[0]).toMatchObject({ value: 'hello ', key: '0', delay: '0ms' });
    expect(spans[0].className).toBeUndefined();
    expect(spans[1]).toMatchObject({ value: 'world', key: '1', className: 'stream-fade' });
  });

  it('skips inline code and fenced code blocks', () => {
    const spans = collectSpans(transform('a `b c` d\n\n```js\nconst x = 1;\n```'));
    expect(spans.map((s) => s.value.trim()).filter(Boolean)).toEqual(['a', 'd']);
    const inline = collectByType(transform('a `b c` d'), 'inlineCode');
    expect((inline[0] as { value?: string }).value).toBe('b c');
  });

  it('CJK text becomes single-character spans with stepped delays', () => {
    const spans = collectSpans(transform('你好世界'));
    expect(spans.map((s) => s.value)).toEqual(['你', '好', '世', '界']);
    expect(spans.map((s) => s.delay)).toEqual(['0ms', '16ms', '32ms', '48ms']);
  });

  it('syncs each list item fade delay to its first word', () => {
    const tree = transform('- hello\n- world');
    const items = collectByType(tree, 'listItem') as Array<{
      data?: { hProperties?: { className?: string[]; style?: Record<string, string> } };
    }>;
    expect(items[0]?.data?.hProperties?.style?.['--fade-delay']).toBe('0ms');
    expect(items[1]?.data?.hProperties?.style?.['--fade-delay']).toBe('16ms');
    expect(items[0]?.data?.hProperties?.className).toContain('stream-fade-marker');
  });

  it('syncs table row delay to its first cell word', () => {
    const tree = transform('| aa | bb |\n| --- | --- |\n| cc | dd |');
    const rows = collectByType(tree, 'tableRow') as Array<{
      data?: { hProperties?: { style?: Record<string, string> } };
    }>;
    expect(rows[0]?.data?.hProperties?.style?.['--fade-delay']).toBe('0ms');
    expect(rows[1]?.data?.hProperties?.style?.['--fade-delay']).toBe('32ms');
  });

  it('sets blockquote fade delay from its first word', () => {
    const tree = transform('> quoted text');
    const quotes = collectByType(tree, 'blockquote') as Array<{
      data?: { hProperties?: { style?: Record<string, string> } };
    }>;
    expect(quotes[0]?.data?.hProperties?.style?.['--fade-delay']).toBe('0ms');
  });
});
