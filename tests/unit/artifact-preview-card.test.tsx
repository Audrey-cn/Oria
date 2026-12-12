import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArtifactPreviewCard } from '../../src/shared/ui/ArtifactPreviewCard';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ArtifactPreviewCard', () => {
  it('shows Markdown as a document first and keeps source available without loading embedded resources', async () => {
    const content =
      '# Report\n\n![private diagram](https://example.invalid/track.png)\n\n<script>bad()</script>';
    vi.stubGlobal('electronAPI', { filesystem: { readFile: vi.fn(async () => content) } });
    const { container } = render(<ArtifactPreviewCard path="/tmp/demo.md" language="en" />);
    fireEvent.click(container.querySelector('[data-preview-card]')!);
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('heading', { name: 'Report' });
    expect(dialog.querySelector('img,script')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Source' }));
    expect(dialog.querySelector('pre')?.textContent).toBe(content);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rendered' }));
    expect(within(dialog).getByRole('heading', { name: 'Report' })).toBeTruthy();
  });

  it.each(['filename', 'icon', 'padding', 'card'] as const)(
    'opens Quick Look immediately when the %s is clicked',
    async (target) => {
      const resolvePreviewTarget = vi.fn(async () => ({
        kind: 'file',
        path: '/tmp/demo.html',
        previewKind: 'text',
        content: '<h1>Preview</h1>',
      }));
      vi.stubGlobal('electronAPI', { oriaCore: { resolvePreviewTarget } });
      const { container } = render(
        <ArtifactPreviewCard path="/tmp/demo.html" language="en" sessionId="session-a" />
      );
      const card = container.querySelector<HTMLElement>('[data-preview-card]')!;
      const clickTarget =
        target === 'filename'
          ? within(card).getByText('demo.html')
          : target === 'icon'
            ? card.querySelector('[data-file-type-icon="html"]')!
            : target === 'padding'
              ? within(card).getByRole('button', { name: 'Preview demo.html' })
              : card;
      fireEvent.click(clickTarget);
      await screen.findByRole('dialog', { name: 'Quick Look' });
      expect(resolvePreviewTarget).toHaveBeenCalledWith({
        sessionId: 'session-a',
        target: '/tmp/demo.html',
      });
      await waitFor(() =>
        expect(screen.getByRole('dialog').querySelector('iframe')?.srcdoc).toContain(
          '<h1>Preview</h1>'
        )
      );
    }
  );

  it('uses the host preview handler for the entire card without opening Quick Look', async () => {
    const onOpenPreview = vi.fn();
    const { container } = await act(async () =>
      render(
        <ArtifactPreviewCard
          path="/tmp/report.md"
          language="en"
          title="Quarterly report"
          description="Generated file"
          artifactKind="file"
          openMode="file"
          onOpenPreview={onOpenPreview}
        />
      )
    );
    const primary = screen.getByRole('button', { name: 'Preview Quarterly report' });
    fireEvent.click(primary.querySelector('[data-file-type-icon="markdown"]')!);
    expect(onOpenPreview).toHaveBeenCalledWith('/tmp/report.md');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(primary.getAttribute('data-artifact-kind')).toBe('file');
    expect(primary.getAttribute('data-artifact-open-mode')).toBe('file');
    expect(primary.getAttribute('data-artifact-preview-kind')).toBe('markdown');
    expect(container.querySelectorAll('[data-artifact-kind]')).toHaveLength(1);
    expect(document.getElementById(primary.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Generated file'
    );
  });

  it('renders a compact span-safe card with one preview button and a separate menu trigger', () => {
    const { container } = render(
      <p>
        Before <ArtifactPreviewCard path="/tmp/report.pdf" language="en" /> After
      </p>
    );
    const card = container.querySelector<HTMLElement>('[data-preview-card]')!;
    const primary = within(card).getByRole('button', { name: 'Preview report.pdf' });
    expect(card.tagName).toBe('SPAN');
    expect(card.querySelector('div')).toBeNull();
    expect(primary.querySelector('button')).toBeNull();
    expect(within(card).getAllByRole('button')).toHaveLength(2);
    expect(primary.querySelector('svg')?.getAttribute('width')).toBe('16');
    expect(primary.getAttribute('data-artifact-kind')).toBe('pdf');
    expect(primary.getAttribute('data-artifact-open-mode')).toBe('file');
    expect(primary.getAttribute('data-artifact-preview-kind')).toBe('pdf');
    expect(primary.querySelector('[data-file-type-icon="pdf"]')).toBeTruthy();
    expect(card.querySelector('.artifact-preview-card-badge')).toBeNull();
    expect(within(card).queryByRole('button', { name: 'Open in browser' })).toBeNull();
    expect(container.querySelector('p')?.textContent).toContain('Before');
    expect(container.querySelector('p')?.textContent).toContain('After');
  });

  it('opens and reveals through session-scoped menu actions without triggering preview', async () => {
    const onOpenPreview = vi.fn();
    const openFilePath = vi.fn(async () => ({ ok: true }));
    const showItemInFolder = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('electronAPI', { openFilePath, showItemInFolder });
    render(
      <ArtifactPreviewCard
        path="/tmp/demo.html"
        language="zh"
        sessionId="session-actions"
        onOpenPreview={onOpenPreview}
      />
    );
    const trigger = screen.getByRole('button', { name: '更多操作' });
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('menuitem', { name: '在浏览器中打开' }));
    await waitFor(() =>
      expect(openFilePath).toHaveBeenCalledWith('/tmp/demo.html', 'session-actions')
    );
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: '在文件夹中显示' }));
    await waitFor(() =>
      expect(showItemInFolder).toHaveBeenCalledWith('/tmp/demo.html', 'session-actions')
    );
    expect(onOpenPreview).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens the same menu from a context click anywhere on the card', async () => {
    const onOpenPreview = vi.fn();
    await act(async () =>
      render(
        <ArtifactPreviewCard path="/tmp/notes.md" language="en" onOpenPreview={onOpenPreview} />
      )
    );
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    const preview = screen.getByRole('button', { name: 'Preview notes.md' });
    fireEvent(preview.querySelector('[data-file-type-icon="markdown"]')!, event);
    expect(event.defaultPrevented).toBe(true);
    expect(screen.getByRole('menuitem', { name: 'Open with default app' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Show in folder' })).toBeTruthy();
    expect(onOpenPreview).not.toHaveBeenCalled();
  });

  it('supports keyboard preview, menu navigation and Escape with focus restoration', async () => {
    const onOpenPreview = vi.fn();
    await act(async () =>
      render(
        <ArtifactPreviewCard path="/tmp/notes.md" language="en" onOpenPreview={onOpenPreview} />
      )
    );
    const primary = screen.getByRole('button', { name: 'Preview notes.md' });
    primary.focus();
    fireEvent.click(primary, { detail: 0 });
    expect(onOpenPreview).toHaveBeenCalledWith('/tmp/notes.md');
    const trigger = screen.getByRole('button', { name: 'More actions' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const openItem = screen.getByRole('menuitem', { name: 'Open with default app' });
    expect(document.activeElement).toBe(openItem);
    fireEvent.keyDown(openItem, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Show in folder' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(onOpenPreview).toHaveBeenCalledTimes(1);
  });

  it.each(['pointerDown', 'mouseDown'] as const)(
    'dismisses its menu on outside %s',
    async (event) => {
      await act(async () => render(<ArtifactPreviewCard path="/tmp/notes.md" language="en" />));
      fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
      expect(screen.getByRole('menu')).toBeTruthy();
      fireEvent[event](document.body);
      expect(screen.queryByRole('menu')).toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();
    }
  );

  it('opens remote URLs in the browser and never offers reveal', async () => {
    const url = 'https://example.test/demo.html';
    const openExternalUrl = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('electronAPI', { openExternalUrl });
    render(<ArtifactPreviewCard path={url} language="en" />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.queryByRole('menuitem', { name: 'Show in folder' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open in browser' }));
    await waitFor(() => expect(openExternalUrl).toHaveBeenCalledWith(url));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps unsupported files on the default-app fallback', async () => {
    const openFilePath = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('electronAPI', { openFilePath });
    render(<ArtifactPreviewCard path="/tmp/report.docx" language="en" sessionId="session-doc" />);
    fireEvent.click(screen.getByText('report.docx'));
    await waitFor(() =>
      expect(openFilePath).toHaveBeenCalledWith('/tmp/report.docx', 'session-doc')
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('localizes bridge errors from both menu actions', async () => {
    vi.stubGlobal('electronAPI', {
      openFilePath: vi.fn(async () => ({ ok: false, code: 'outside-workspace' })),
      showItemInFolder: vi.fn(async () => ({ ok: false, code: 'missing' })),
    });
    render(<ArtifactPreviewCard path="/tmp/report.md" language="zh" />);
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '用默认应用打开' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      '该文件不在本会话的工作区或产物中，已拦截'
    );
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '在文件夹中显示' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('文件不存在或已被移动'));
  });

  it('closes local Quick Look before calling the optional double-click handler', async () => {
    vi.stubGlobal('electronAPI', {
      filesystem: { readFile: vi.fn(async () => ({ success: true, content: '# report' })) },
    });
    const onDoubleClick = vi.fn();
    render(
      <ArtifactPreviewCard path="/tmp/report.md" language="en" onDoubleClick={onDoubleClick} />
    );
    const primary = screen.getByRole('button', { name: 'Preview report.md' });
    fireEvent.click(primary);
    await screen.findByRole('dialog', { name: 'Quick Look' });
    fireEvent.doubleClick(primary);
    expect(onDoubleClick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
