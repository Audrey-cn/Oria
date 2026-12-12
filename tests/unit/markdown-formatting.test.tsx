import { MarkdownCallout } from '../../src/shared/ui/MarkdownCallout';
import { OriaNoticeStrip } from '../../src/shared/ui/OriaNoticeStrip';
import { fireEvent, render } from '@testing-library/react';
import { BotMarkdown } from '../../src/modules/bot-shell/components/BotMarkdown';
import { describe, expect, it } from 'vitest';
import { MarkdownRenderer } from '../../src/modules/chat-shell/components/MarkdownRenderer';
import { normalizeMarkdownOutput } from '../../src/modules/chat-shell/model/normalizeMarkdownOutput';
import { shikiHighlight } from '../../src/shared/services/shikiHighlighter';

describe('Markdown output formatting', () => {
  it('wraps fenced code per block while preserving literal source in the fallback', () => {
    const source = 'const name = "<script>"; // return 42\nconst count = 7;';
    const { container, getByRole } = render(
      <MarkdownRenderer language="en" content={'```js\n' + source + '\n```'} />
    );
    const body = container.querySelector('[data-fenced-code-body]')!;
    const wrap = getByRole('button', { name: 'Wrap' });
    const lines = [...body.querySelectorAll('td:last-child')];
    expect(lines.map((line) => line.textContent).join('\n')).toBe(source);
    expect(body.querySelector('.hljs-string')?.textContent).toBe('"<script>"');
    expect(body.querySelector('.hljs-comment')?.textContent).toBe('// return 42');
    expect(body.querySelector('script')).toBeNull();
    expect(wrap.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(wrap);
    expect(body.getAttribute('data-code-wrap')).toBe('true');
    expect(wrap.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(wrap);
    expect(body.getAttribute('data-code-wrap')).toBe('false');
  });

  it.each([
    [false, ['#65717d', '#455d79', '#476652', '#795b3e']],
    [true, ['#929eaa', '#b3c5df', '#a9c4ae', '#d5bfa4']],
  ])('loads the calm Shiki palette (dark=%s)', async (isDark, colors) => {
    const html = await shikiHighlight('const x = "hi"; // note\nlet n = 42;', 'js', isDark);
    expect(html?.toLowerCase()).toContain('background-color:#00000000');
    for (const color of colors) expect(html?.toLowerCase()).toContain(color);
  });

  it.each([false, true])(
    'attaches a citation to the preceding word without making a CJK phrase unbreakable (streaming=%s)',
    (isStreaming) => {
      const { container } = render(
        <MarkdownRenderer
          language="zh"
          isStreaming={isStreaming}
          content={'Research evidence [12]. 中文短语结论 [3]。 `[4]`'}
        />
      );
      const groups = [...container.querySelectorAll('[data-citation-group]')];
      expect(groups.map((node) => node.textContent)).toEqual(['evidence [12]', '论 [3]']);
      for (const group of groups) expect(group.className).toContain('whitespace-nowrap');
      expect(container.querySelector('code')?.textContent).toBe('[4]');
    }
  );
  it('keeps citations together during streaming and only breaks raw URLs aggressively', () => {
    const { container } = render(
      <MarkdownRenderer
        language="en"
        isStreaming
        content={'Evidence [12] and [read these words](https://a.test). https://a.test/long/path'}
      />
    );
    expect(container.querySelector('[data-citation]')?.textContent).toBe('[12]');
    expect(container.querySelector('[data-citation]')?.className).toContain('whitespace-nowrap');
    const links = [...container.querySelectorAll('a')];
    expect(links[0]?.className).not.toContain('anywhere');
    expect(links[0]?.className).not.toContain('break-all');
    expect(links[1]?.className).toContain('break-all');
  });
  it('keeps numeric citations together in prose, emphasis, lists and tables without changing code', () => {
    const { container } = render(
      <MarkdownRenderer
        language="en"
        content={
          'Evidence [12] and **detail [3]**.\n\n- Result [4]\n\n| Count |\n| --- |\n| [5] |\n\n`[6]`'
        }
      />
    );
    expect(
      [...container.querySelectorAll('[data-citation]')].map((node) => node.textContent)
    ).toEqual(['[12]', '[3]', '[4]', '[5]']);
    for (const citation of container.querySelectorAll('[data-citation]'))
      expect(citation.className).toContain('whitespace-nowrap');
    expect(container.querySelector('code')?.textContent).toBe('[6]');
    expect(container.firstElementChild?.className).not.toContain('[overflow-wrap:anywhere]');
    expect(container.querySelector('p')?.className).toContain('leading-[1.75]');
  });

  it.each(['NOTE', 'TIP', 'WARNING', 'IMPORTANT', 'CAUTION'])(
    'renders %s as a semantic callout with intact formatted body',
    (kind) => {
      const { container } = render(
        <MarkdownRenderer language="en" content={`> [!${kind}]\n> Keep **this**.\n>\n> - item`} />
      );
      const callout = container.querySelector(`[data-callout="${kind.toLowerCase()}"]`);
      expect(callout).not.toBeNull();
      expect(callout?.textContent).not.toContain('[!');
      expect(callout?.querySelector('strong')?.textContent).toBe('this');
      expect(callout?.querySelector('li')?.textContent).toBe('item');
      expect(callout?.querySelector('[data-callout-label]')?.textContent).toBe(
        kind.charAt(0) + kind.slice(1).toLowerCase()
      );
    }
  );

  it('uses localized callout labels for inline and multiline markers in both chats', () => {
    const content = '> [!IMPORTANT] **设计总纲**\n\n> [!TIP]\n> 预览前先保存。';
    const { container } = render(
      <>
        <MarkdownRenderer language="zh" content={content} />
        <BotMarkdown language="zh" text={content} />
      </>
    );
    expect(container.querySelectorAll('[data-callout-variant="chat"]')).toHaveLength(4);
    for (const callout of container.querySelectorAll('[data-callout="important"]')) {
      expect(callout.classList.contains('[--callout-accent:var(--oria-accent-secondary)]')).toBe(
        true
      );
    }
    for (const callout of container.querySelectorAll('[data-callout="tip"]')) {
      expect(callout.classList.contains('[--callout-accent:var(--oria-status-success)]')).toBe(
        true
      );
    }
    const labels = [...container.querySelectorAll('[data-callout-label]')];
    expect(labels.map((label) => label.textContent)).toEqual(['重点', '提示', '重点', '提示']);
    expect(
      [...container.querySelectorAll('[data-callout="important"] strong')].map(
        (text) => text.textContent
      )
    ).toEqual(['设计总纲', '设计总纲']);
    expect(container.textContent).not.toContain('[!');
  });

  it('leaves ordinary blockquotes and literal callout examples alone', () => {
    const { container } = render(
      <MarkdownRenderer
        language="en"
        content={'> ordinary quote\n\n`[!NOTE]`\n\n> [!UNKNOWN]\n> body'}
      />
    );
    expect(container.querySelector('[data-callout]')).toBeNull();
    expect(container.querySelector('code')?.textContent).toBe('[!NOTE]');
  });

  it('renders split sources as independent list items and GFM tables in a scroll container', () => {
    const content = normalizeMarkdownOutput(
      'Sources: [1] https://a.test — A [2] https://b.test — B\n\n| Metric | Value |\n| --- | ---: |\n| items | 123 |'
    );
    const { container } = render(<MarkdownRenderer language="en" content={content} />);
    expect([...container.querySelectorAll('li')].map((node) => node.textContent)).toEqual([
      '[1] https://a.test — A',
      '[2] https://b.test — B',
    ]);
    expect(container.querySelector('table')?.className).toContain('tabular-nums');
    expect(container.querySelector('table')?.parentElement?.className).toContain('overflow-x-auto');
    expect(container.querySelector('th')?.className).toContain('border-b');
    expect((container.querySelector('th:last-child') as HTMLElement).style.textAlign).toBe('right');
    expect((container.querySelector('td:last-child') as HTMLElement).style.textAlign).toBe('right');
  });
});

it.each([
  ['tip', 'success', 'success'],
  ['warning', 'warning', 'warning'],
  ['caution', 'caution', 'danger'],
] as const)(
  'uses standard prose and shares the %s callout color with the notice strip',
  (kind, tone, status) => {
    const { container } = render(
      <>
        {(['inline', 'chat', 'document'] as const).map((variant) => (
          <MarkdownCallout key={variant} kind={kind} language="en" variant={variant}>
            <p>Callout body.</p>
          </MarkdownCallout>
        ))}
        <OriaNoticeStrip tone={tone}>Notice body.</OriaNoticeStrip>
      </>
    );
    const callouts = container.querySelectorAll('[data-callout]');
    expect(callouts).toHaveLength(3);
    expect(container.lastElementChild?.classList).toContain(
      `[--notice-accent:var(--oria-status-${status})]`
    );
    for (const callout of callouts) {
      expect(callout.classList).toContain('text-prose');
      expect(callout.classList).toContain('border-s-2');
      expect(callout.classList).toContain(`[--callout-accent:var(--oria-status-${status})]`);
      const label = callout.querySelector('[data-callout-label]');
      expect(label?.classList).toContain('text-[12px]');
      expect(label?.classList).toContain('font-medium');
      expect(label?.classList).toContain('uppercase');
      expect(callout.querySelector('p')?.textContent).toBe('Callout body.');
    }
  }
);
