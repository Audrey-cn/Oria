// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownRenderer } from '../../src/modules/chat-shell/components/MarkdownRenderer';
import { isWorkspaceTextFile } from '../../src/modules/chat-shell/model/workspaceFileLink';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Workbench file reference evidence', () => {
  it.each(['Node.js', 'Vue.js', 'Next.js', 'React.js', 'findings：Node.js', 'findings: Node.js'])(
    'does not turn technology names or prose into file links: %s',
    (content) => {
      expect(isWorkspaceTextFile(content)).toBe(false);
      const { container } = render(
        <MarkdownRenderer language="en" content={`${content} and \`${content}\``} />
      );
      expect(container.querySelector('[data-inline-file-chip], .file-path-link')).toBeNull();
    }
  );

  it('keeps unconfirmed bare filenames and source locations as text', () => {
    const { container } = render(
      <MarkdownRenderer language="en" content="Node.js#L2 and report.md and findings：Next.js#L3" />
    );
    expect(container.querySelector('[data-inline-file-chip], .file-path-link')).toBeNull();
  });

  it.each(['src/app.ts#L2-L4', 'C:\\work\\app.ts#L2', 'file:///tmp/app.ts#L2'])(
    'preserves real path locations: %s',
    (path) => {
      expect(isWorkspaceTextFile(path)).toBe(true);
      const open = vi.fn();
      render(<MarkdownRenderer language="en" content={path} onOpenFile={open} />);
      fireEvent.click(screen.getByRole('button'));
      expect(open).toHaveBeenCalledWith(expect.stringContaining('#L2'));
    }
  );

  it.each([
    [String.raw`[note](C:\sample\demo-note.md)`, String.raw`C:\sample\demo-note.md`],
    [String.raw`[code](<d:\中文 目录\源码.ts#L2-L4>)`, String.raw`d:\中文 目录\源码.ts#L2-L4`],
    ['[report](C:/中文/My%20Report.pdf)', 'C:/中文/My Report.pdf'],
    [String.raw`C:\项目\笔记.md`, String.raw`C:\项目\笔记.md`],
    ['[code](file:///C:/中文/app.ts#L5)', 'C:/中文/app.ts#L5'],
  ])('opens the exact Windows destination from %s', (content, path) => {
    const open = vi.fn();
    const { container } = render(
      <MarkdownRenderer language="en" content={content} onOpenFile={open} />
    );
    const chip = container.querySelector('[data-inline-file-chip]');
    expect(chip?.getAttribute('title')).toBe(path);
    expect(container.querySelector('a')).toBeNull();
    fireEvent.click(chip!);
    expect(open).toHaveBeenCalledExactlyOnceWith(path);
  });

  it('keeps Windows images behind session-scoped reads and preserves the denied path', async () => {
    const read = vi.fn().mockResolvedValue({ ok: false });
    vi.stubGlobal('electronAPI', { filesystem: { readFileDataUrl: read } });
    const path = String.raw`C:\中文 目录\图.png`;
    const { container, rerender } = render(
      <MarkdownRenderer language="en" sessionId="s" content={`![图](<${path}>)`} />
    );
    expect(read).toHaveBeenCalledExactlyOnceWith(path, 's');
    expect(container.querySelector('[data-inline-file-chip]')?.getAttribute('title')).toBe(path);
    expect(container.querySelector('img')).toBeNull();
    read.mockResolvedValue({ ok: true, dataUrl: 'data:image/png;base64,YQ==' });
    rerender(<MarkdownRenderer language="en" sessionId="s" content="![chart](D:/图%20表.png)" />);
    expect(read).toHaveBeenLastCalledWith('D:/图 表.png', 's');
    expect((await screen.findByRole('img')).getAttribute('src')).toBe('data:image/png;base64,YQ==');
  });

  it('does not bypass protocol filtering for drive-like or unsafe destinations', () => {
    const read = vi.fn();
    vi.stubGlobal('electronAPI', { filesystem: { readFileDataUrl: read } });
    const { container } = render(
      <MarkdownRenderer
        language="en"
        sessionId="s"
        content={
          '[bad](javascript:alert) [bad](x://host/evil.md) [bad](C:relative.md) [bad](C:/bad%00.md) ![bad](data:text/html,evil)'
        }
      />
    );
    expect(
      container.querySelector('a:not([href=""]), img, button[title]:not([title=""])')
    ).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it('resolves a bare filename only when it matches a known artifact', () => {
    const open = vi.fn();
    render(
      <MarkdownRenderer
        language="en"
        content="Open `report.md`."
        fileArtifacts={[{ path: '/work/report.md', label: 'report.md' }]}
        onOpenFile={open}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'report.md' }));
    expect(open).toHaveBeenCalledWith('/work/report.md');
  });
});
