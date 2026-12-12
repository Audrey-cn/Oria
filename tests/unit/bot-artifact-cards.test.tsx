import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotMarkdown } from '../../src/modules/bot-shell/components/BotMarkdown';
import { MarkdownRenderer } from '../../src/modules/chat-shell/components/MarkdownRenderer';
import {
  BotArtifactCards,
  collectBotArtifacts,
} from '../../src/modules/bot-shell/components/BotArtifactCards';
import { projectBotHistory } from '../../src/modules/bot-shell/model/botProjection';
import {
  findLocalFileReferences,
  localFilePath,
  resolveArtifactPath,
  toolArtifactPaths,
} from '../../src/shared/lib/localArtifacts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Bot file links and artifacts', () => {
  describe.each(['Workbench', 'Bots'] as const)('%s preview directives', (surface) => {
    function renderMarkdown(text: string, language: 'zh' | 'en' = 'en') {
      return render(
        surface === 'Workbench' ? (
          <MarkdownRenderer content={text} language={language} sessionId="preview-session" />
        ) : (
          <BotMarkdown
            text={text}
            language={language}
            sessionId="preview-session"
            workspace="/workspace"
          />
        )
      );
    }

    it('opens a whitespace-padded file directive from its surface', async () => {
      const path = '/Users/example/My Prototypes/trending.html';
      const openFilePath = vi.fn(async () => ({ ok: true }));
      const showItemInFolder = vi.fn(async () => ({ ok: true }));
      const resolvePreviewTarget = vi.fn(async () => ({
        kind: 'file',
        path,
        previewKind: 'text',
        content: '<h1>Trending</h1>',
      }));
      vi.stubGlobal('electronAPI', {
        openFilePath,
        showItemInFolder,
        oriaCore: { resolvePreviewTarget },
      });
      const { container } = renderMarkdown(
        `Before\n\n::preview{file="\n  ${path}\n"}\n\nAfter`,
        'zh'
      );
      if (surface === 'Bots') {
        const chip = screen.getByRole('button', { name: 'trending.html' });
        expect(chip.title).toBe(path);
        expect(chip.querySelector('[data-file-type-icon="html"]')).toBeTruthy();
        fireEvent.click(chip);
        await screen.findByRole('dialog', { name: '快速预览' });
        return;
      }
      const card = container.querySelector<HTMLElement>('[data-preview-card]');
      expect(card).toBeTruthy();
      expect(container.textContent).not.toContain('::preview');
      expect(screen.getByText('Before')).toBeTruthy();
      expect(screen.getByText('After')).toBeTruthy();
      expect(within(card!).getByText('trending.html')).toBeTruthy();
      expect(card!.querySelector('[data-file-type-icon="html"]')).toBeTruthy();
      fireEvent.click(within(card!).getByRole('button', { name: '更多操作' }));
      fireEvent.click(within(card!).getByRole('menuitem', { name: '在浏览器中打开' }));
      await waitFor(() => expect(openFilePath).toHaveBeenCalledWith(path, 'preview-session'));
      fireEvent.click(within(card!).getByRole('button', { name: '更多操作' }));
      fireEvent.click(within(card!).getByRole('menuitem', { name: '在文件夹中显示' }));
      await waitFor(() => expect(showItemInFolder).toHaveBeenCalledWith(path, 'preview-session'));
      fireEvent.click(within(card!).getByText('trending.html'));
      await screen.findByRole('dialog', { name: '快速预览' });
      expect(resolvePreviewTarget).toHaveBeenCalledWith({
        target: path,
        sessionId: 'preview-session',
      });
      await waitFor(() => expect(document.querySelector('iframe')?.srcdoc).toContain('Trending'));
    });

    it('keeps a URL directive intact despite GFM autolinking and previews it in-app', async () => {
      const url = 'https://example.test/prototype.html?theme=dark';
      const openExternalUrl = vi.fn(async () => ({ ok: true }));
      vi.stubGlobal('electronAPI', { openExternalUrl });
      const { container } = renderMarkdown(`See ::preview{url="${url}"} below.`);
      if (surface === 'Bots') {
        const chip = screen.getByRole('button', { name: 'prototype.html' });
        expect(chip.title).toBe(url);
        fireEvent.click(chip);
        await screen.findByRole('dialog', { name: 'Quick Look' });
        expect(document.querySelector('iframe')?.getAttribute('src')).toBe(url);
        return;
      }
      const card = container.querySelector<HTMLElement>('[data-preview-card]');
      expect(card).toBeTruthy();
      expect(within(card!).getByText('prototype.html')).toBeTruthy();
      fireEvent.click(within(card!).getByRole('button', { name: 'More actions' }));
      expect(within(card!).queryByRole('menuitem', { name: 'Show in folder' })).toBeNull();
      fireEvent.click(within(card!).getByRole('menuitem', { name: 'Open in browser' }));
      await waitFor(() => expect(openExternalUrl).toHaveBeenCalledWith(url));
      fireEvent.click(within(card!).getByText('prototype.html'));
      await screen.findByRole('dialog', { name: 'Quick Look' });
      expect(document.querySelector('iframe')?.getAttribute('src')).toBe(url);
    });

    it('loads a scratch file through the session reader when workspace preview readers reject it', async () => {
      const path = '/tmp/trending.html';
      const resolvePreviewTarget = vi.fn(async () => {
        throw new Error('Workspace file is outside the workspace');
      });
      const readFile = vi.fn(async () => {
        throw new Error('No bound workspace');
      });
      const readFileDataUrl = vi.fn(async () => ({
        ok: true,
        dataUrl: `data:text/html,${encodeURIComponent('<h1>Scratch preview</h1>')}`,
      }));
      vi.stubGlobal('electronAPI', {
        oriaCore: { resolvePreviewTarget },
        filesystem: { readFile, readFileDataUrl },
      });
      const { container } = renderMarkdown(`::preview{file="${path}"}`);
      const trigger =
        surface === 'Bots'
          ? screen.getByRole('button', { name: 'trending.html' })
          : within(container.querySelector<HTMLElement>('[data-preview-card]')!).getByRole(
              'button',
              { name: 'Preview trending.html' }
            );
      fireEvent.click(trigger);
      await waitFor(() => expect(readFileDataUrl).toHaveBeenCalledWith(path, 'preview-session'));
      await waitFor(() =>
        expect(document.querySelector('iframe')?.getAttribute('srcdoc')).toContain(
          'Scratch preview'
        )
      );
    });

    it('does not execute preview syntax in code examples or incomplete streamed directives', () => {
      const { container } = renderMarkdown(
        'Example `::preview{file="/tmp/example.html"}`\n\n```text\n::preview{file="/tmp/fenced.html"}\n```\n\n::preview{file="/tmp/unfinished.html'
      );
      expect(container.querySelector('[data-preview-card]')).toBeNull();
      expect(container.textContent).toContain('::preview{file="/tmp/example.html"}');
      expect(container.textContent).toContain('::preview{file="/tmp/fenced.html"}');
    });

    it('renders multiple directives with clean file URL basenames and type icons', async () => {
      const { container } = await act(async () =>
        renderMarkdown(
          '::preview{file="file:///tmp/my%20notes.md"}\n\n::preview{file="/tmp/figure.png"}\n\n::preview{file="C:/Users/example/report.pdf"}'
        )
      );
      const cards = [
        ...container.querySelectorAll<HTMLElement>(
          surface === 'Bots' ? '.bot-file-chip' : '[data-preview-card]'
        ),
      ];
      expect(cards).toHaveLength(3);
      expect(within(cards[0]).getByText('my notes.md')).toBeTruthy();
      expect(cards[0].querySelector('[data-file-type-icon="markdown"]')).toBeTruthy();
      expect(cards[1].querySelector('[data-file-type-icon="image"]')).toBeTruthy();
      expect(cards[2].querySelector('[data-file-type-icon="pdf"]')).toBeTruthy();
    });

    it.each(['C:\\work\\_output\\demo.html', '\\\\server\\share\\demo.html', '/tmp/my*demo*.html'])(
      'preserves the exact directive path %s before Markdown escape decoding',
      async (path) => {
        const openFilePath = vi.fn(async () => ({ ok: true }));
        const showItemInFolder = vi.fn(async () => ({ ok: true }));
        vi.stubGlobal('electronAPI', { openFilePath, showItemInFolder });
        const { container } = renderMarkdown(
          `Text **before** ::preview{file="${path}"} and *after*.`
        );
        if (surface === 'Bots') {
          const chip = container.querySelector<HTMLElement>('.bot-file-chip');
          expect(chip?.title).toBe(path);
          expect(container.querySelector('strong')?.textContent).toBe('before');
          expect(container.querySelector('em')?.textContent).toBe('after');
          return;
        }
        const card = container.querySelector<HTMLElement>('[data-preview-card]');
        expect(card).toBeTruthy();
        fireEvent.click(within(card!).getByRole('button', { name: 'More actions' }));
        fireEvent.click(within(card!).getByRole('menuitem', { name: 'Open in browser' }));
        await waitFor(() => expect(openFilePath).toHaveBeenCalledWith(path, 'preview-session'));
        fireEvent.click(within(card!).getByRole('button', { name: 'More actions' }));
        fireEvent.click(within(card!).getByRole('menuitem', { name: 'Show in folder' }));
        await waitFor(() => expect(showItemInFolder).toHaveBeenCalledWith(path, 'preview-session'));
        expect(container.querySelector('strong')?.textContent).toBe('before');
        expect(container.querySelector('em')?.textContent).toBe('after');
      }
    );

    it('preserves explicitly escaped preview syntax as literal text', () => {
      const { container } = renderMarkdown('\\::preview{file="/tmp/example.html"}');
      expect(container.querySelector('[data-preview-card]')).toBeNull();
    });

    it.each([
      '> Before\n> ::preview{file="\n> /tmp/demo.html\n> "}\n> After',
      '> - Before\n>   ::preview{file="\n>   /tmp/demo.html\n>   "}\n>   After',
    ])(
      'previews multiline directives in Markdown containers and preserves soft line breaks',
      async (text) => {
        const openFilePath = vi.fn(async () => ({ ok: true }));
        vi.stubGlobal('electronAPI', { openFilePath });
        const { container } = renderMarkdown(text);
        if (surface === 'Bots') {
          expect(screen.getByRole('button', { name: 'demo.html' }).title).toBe('/tmp/demo.html');
          expect(container.textContent).toContain('Before');
          expect(container.textContent).toContain('After');
          return;
        }
        const card = container.querySelector<HTMLElement>('[data-preview-card]');
        expect(card).toBeTruthy();
        fireEvent.click(within(card!).getByRole('button', { name: 'More actions' }));
        fireEvent.click(within(card!).getByRole('menuitem', { name: 'Open in browser' }));
        await waitFor(() =>
          expect(openFilePath).toHaveBeenCalledWith('/tmp/demo.html', 'preview-session')
        );
        expect(container.textContent).toContain('Before\n');
        expect(container.textContent).toContain('\nAfter');
      }
    );
  });

  it('opens external links only through the bridge and prevents browser navigation', async () => {
    const openExternalUrl = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('electronAPI', { openExternalUrl });
    render(<BotMarkdown text="Read [the docs](https://example.com/docs)." />);
    const link = screen.getByRole('link', { name: 'the docs' });
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    fireEvent(link, event);
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(openExternalUrl).toHaveBeenCalledWith('https://example.com/docs'));
    expect(link.querySelector('svg')).toBeTruthy();
  });

  it('preserves prose around absolute, relative and inline-code file chips and previews with the session', async () => {
    const resolvePreviewTarget = vi.fn(async () => ({
      kind: 'file',
      path: '/workspace/src/demo.ts',
      previewKind: 'text',
      content: '# report',
    }));
    vi.stubGlobal('electronAPI', { oriaCore: { resolvePreviewTarget } });
    render(
      <BotMarkdown
        text={'Wrote /tmp/report.md and `src/demo.ts`. Also [image](file:///tmp/picture.svg).'}
        language="en"
        sessionId="session-a"
        workspace="/workspace"
      />
    );
    expect(screen.getByText(/Wrote/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '/tmp/report.md' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'src/demo.ts' }));
    await screen.findByRole('dialog', { name: 'Quick Look' });
    expect(resolvePreviewTarget).toHaveBeenCalledWith({
      target: '/workspace/src/demo.ts',
      sessionId: 'session-a',
    });
    expect(await screen.findByText('# report')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'image' }).title).toBe('/tmp/picture.svg');
  });

  it('excludes proposal and preview paths without hiding unrelated files with the same name', () => {
    const fence =
      '```newcc-proposal\n' +
      JSON.stringify({
        title: 'Plan',
        artifactPath: 'plans/plan.md',
        options: [{ id: 'canary', label: 'Canary', artifactPath: 'plans/option.md' }],
      }) +
      '\n```';
    const text = `${fence}\n\n::preview dashboard.html\n\n` + 'Example `::preview ignored.html`.';
    expect(
      collectBotArtifacts(
        text,
        {
          writtenPaths: [
            '/workspace/plans/plan.md',
            './plans/option.md',
            'file:///workspace/dashboard.html',
            '/workspace/other/plan.md',
            'ignored.html',
            'out/report.md',
            '/workspace/out/./report.md',
          ],
        },
        '/workspace'
      )
    ).toEqual(['/workspace/other/plan.md', '/workspace/ignored.html', '/workspace/out/report.md']);
  });

  it('deduplicates content and structured tool outputs and routes unsupported files to the default app', async () => {
    const openFilePath = vi.fn(async () => ({ ok: true }));
    const showItemInFolder = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('electronAPI', { openFilePath, showItemInFolder });
    const text = 'Created ./out/report.docx';
    const outputs = {
      result: { writtenPaths: ['./out/report.docx'], output_path: 'out/figure.png' },
    };
    expect(collectBotArtifacts(text, outputs, '/workspace')).toEqual([
      '/workspace/out/report.docx',
      '/workspace/out/figure.png',
    ]);
    // Noise files (.json, .yaml, source code, internal engine data directories) and bare prose mentions never surface as Artifact Cards.
    expect(
      collectBotArtifacts(
        'Checked package.json, config.yaml, and src/index.ts; also read ./notes.md.',
        {
          result: {
            writtenPaths: [
              'package.json',
              'config.yaml',
              'src/app.tsx',
              '/Users/dev/.hermes/SOUL.md',
              'out/final-report.md',
            ],
          },
        },
        '/workspace'
      )
    ).toEqual(['/workspace/out/final-report.md']);
    render(
      <BotArtifactCards
        text={text}
        outputs={outputs}
        language="en"
        sessionId="s"
        workspace="/workspace"
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /report.docx \/workspace/ }));
    await waitFor(() =>
      expect(openFilePath).toHaveBeenCalledWith('/workspace/out/report.docx', 's')
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show in folder figure.png' }));
    await waitFor(() =>
      expect(showItemInFolder).toHaveBeenCalledWith('/workspace/out/figure.png', 's')
    );
  });

  it('shows bridge errors without throwing or navigating', async () => {
    vi.stubGlobal('electronAPI', {
      openExternalUrl: vi.fn(async () => {
        throw new Error('Browser unavailable');
      }),
    });
    render(<BotMarkdown text="[Web](https://example.com)" />);
    fireEvent.click(screen.getByRole('link', { name: 'Web' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Browser unavailable');
  });

  it('recognizes file URLs and Windows paths while excluding web URLs and domains', () => {
    expect(localFilePath('file:///C:/Users/dev/report.pdf')).toBe('C:/Users/dev/report.pdf');
    expect(localFilePath('https://example.com/report.pdf')).toBeNull();
    expect(
      findLocalFileReferences('Use src/app.ts:12 and /tmp/报告.md, see https://example.com/a.pdf')
    ).toEqual([
      expect.objectContaining({ path: 'src/app.ts' }),
      expect.objectContaining({ path: '/tmp/报告.md' }),
    ]);
    expect(resolveArtifactPath('../out/a.md', '/work/project')).toBe('/work/out/a.md');
  });

  it('keeps successful persisted tool output paths on the following assistant message', () => {
    const messages = projectBotHistory([
      { role: 'user', content: 'Generate report' },
      {
        role: 'tool',
        toolStatus: 'complete',
        toolResult: JSON.stringify({ writtenPaths: ['/tmp/a.pdf'] }),
        content: '',
      },
      { role: 'assistant', content: 'Done' },
    ] as never);
    expect(messages).toHaveLength(2);
    expect(messages[1].artifactPaths).toEqual(['/tmp/a.pdf']);
  });
  it('does not treat read/search prose or write contents as generated output files', () => {
    expect(
      toolArtifactPaths({ name: 'read_file', result: 'The source mentions /tmp/old.pdf' })
    ).toEqual([]);
    expect(
      toolArtifactPaths({
        name: 'search',
        result: { path: '/tmp/source.ts', content: 'Created /tmp/old.pdf' },
      })
    ).toEqual([]);
    expect(toolArtifactPaths({ name: 'write_file', output: 'Wrote /workspace/a.md' })).toEqual([
      '/workspace/a.md',
    ]);
    expect(
      toolArtifactPaths({
        name: 'write_file',
        args: { path: '/tmp/new.md', content: 'See /tmp/old.pdf' },
        result: 'Wrote /tmp/new.md',
      })
    ).toEqual(['/tmp/new.md', '/tmp/new.md']);
    expect(
      toolArtifactPaths({
        name: 'write_file',
        args: { path: '/tmp/bad.md' },
        is_error: true,
        result: 'write failed',
      })
    ).toEqual([]);
  });
});
