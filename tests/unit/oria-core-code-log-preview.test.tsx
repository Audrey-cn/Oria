// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilePreview } from '../../src/modules/oria-shell/components/FilePreview';
import { highlightPreviewLines } from '../../src/modules/oria-shell/model/preview-highlighter';

const target = {
  kind: 'file' as const,
  source: '/scratch/main.ts#L2',
  label: 'main.ts',
  path: '/scratch/main.ts',
  previewKind: 'text' as const,
  language: 'typescript',
  content: '// comment\nconst answer = 42;',
  byteSize: 30,
  truncated: false,
};
beforeEach(() => {
  vi.stubGlobal('electronAPI', {
    openFilePath: vi.fn(async () => ({ ok: true })),
    showItemInFolder: vi.fn(async () => ({ ok: true })),
  });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn(async () => undefined) },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Workbench built-in code and log reader', () => {
  it.each([
    ['typescript', 'const answer = 42;'],
    ['python', 'def answer():\n    return 42'],
    ['json', '{"answer": 42}'],
    ['yaml', 'answer: true'],
    ['markdown', '# Heading\n`code`'],
    ['html', '<h1>Heading</h1>'],
    ['c', 'int main(void) { return 0; }'],
    ['cpp', 'int main() { return 0; }'],
    ['toml', 'answer = 42'],
  ])('highlights %s using only app color tokens', async (language, content) => {
    const lines = await highlightPreviewLines(content, language);
    expect(
      lines
        ?.flat()
        .map((t) => t.content)
        .join('')
    ).toBe(content.replaceAll('\n', ''));
    const colors = lines!
      .flat()
      .map((token) => token.color)
      .filter(Boolean);
    expect(new Set(colors).size).toBeGreaterThan(1);
    expect(colors.every((color) => /^var\(--oria-/.test(color!))).toBe(true);
  });

  it('renders ANSI logs without escape sequences or injected markup', async () => {
    const { container } = render(
      <FilePreview
        language="en"
        target={{
          ...target,
          language: 'text',
          path: '/scratch/run.log',
          source: '/scratch/run.log',
          content: '\u001b[31mFAILED\u001b[0m <script>bad()</script>',
        }}
      />
    );
    await waitFor(() => expect(container.querySelector('[data-syntax-token]')).toBeTruthy());
    const line = container.querySelector('[data-line-content]')!;
    expect(line.textContent).toBe('FAILED <script>bad()</script>');
    expect(line.innerHTML).not.toContain('<script>');
    expect(container.querySelector('[data-syntax-token]')?.getAttribute('style')).toContain(
      'var(--oria-text-error-bot)'
    );
  });

  it('retains line gutters and target highlight after async syntax rendering, with scoped toolbar actions', async () => {
    const { container } = render(
      <FilePreview language="en" target={target} sessionId="scratch-session" />
    );
    await waitFor(() => expect(container.querySelector('[data-syntax-token]')).toBeTruthy());
    expect(container.querySelectorAll('[data-line-number]')).toHaveLength(2);
    expect(
      container.querySelector('[data-line-highlighted]')?.getAttribute('data-line-number')
    ).toBe('2');
    expect(screen.getByRole('navigation', { name: 'File path' }).textContent).toBe(
      'scratchmain.ts'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy path' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open in default app' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reveal in Finder' }));
    await waitFor(() =>
      expect(window.electronAPI.showItemInFolder).toHaveBeenCalledWith(
        '/scratch/main.ts',
        'scratch-session'
      )
    );
    expect(window.electronAPI.openFilePath).toHaveBeenCalledWith(
      '/scratch/main.ts',
      'scratch-session'
    );
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('/scratch/main.ts');
  });

  it('shows a clear missing-file action error in the preview toolbar', async () => {
    vi.mocked(window.electronAPI.openFilePath).mockResolvedValue({
      ok: false,
      code: 'missing',
      error: 'gone',
    });
    render(<FilePreview language="en" target={target} sessionId="scratch-session" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open in default app' }));
    expect((await screen.findByRole('alert')).textContent).toBe('File is missing or was moved.');
  });
});
