import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MarkdownRenderer } from '../../src/modules/chat-shell/components/MarkdownRenderer';
import { InlineFileChip } from '../../src/modules/chat-shell/components/InlineArtifactPreview';

const longPath =
  '/Users/example/Documents/CC/2026-11-29/chat-local-very-long-workspace/output/report.md';

describe('compact Markdown file pills', () => {
  it.each([
    ['inline code', `\`${longPath}#L12-L14\``, `${longPath}#L12-L14`, 'report.md#L12-L14'],
    [
      'inline file URL',
      '`file:///Users/example/My%20Reports/report.md`',
      '/Users/example/My Reports/report.md',
      'report.md',
    ],
    ['filePathLink', `[${longPath}](filePathLink:${longPath})`, longPath, 'report.md'],
    [
      'relative link',
      '[./deep/workspace/output/report.md](./deep/workspace/output/report.md)',
      './deep/workspace/output/report.md',
      'report.md',
    ],
    [
      'file URL',
      '[file:///Users/example/My%20Reports/report.md](file:///Users/example/My%20Reports/report.md)',
      '/Users/example/My Reports/report.md',
      'report.md',
    ],
    [
      'Windows inline code',
      '`C:\\Users\\example\\workspace\\report.md`',
      'C:\\Users\\example\\workspace\\report.md',
      'report.md',
    ],
  ])('compacts %s and retains the exact navigation target', (_kind, content, path, label) => {
    const onOpenFile = vi.fn();
    render(<MarkdownRenderer content={content} language="en" onOpenFile={onOpenFile} />);
    const button = screen.getByRole('button', { name: path });
    expect(button).toHaveAttribute('title', path);
    expect(button).toHaveTextContent(label);
    expect(button).toHaveClass('ncc-inline-file-link');
    expect(button.querySelector('[data-file-type-icon="markdown"]')).toBeTruthy();
    expect(button.textContent).not.toContain('workspace');
    fireEvent.click(button);
    expect(onOpenFile).toHaveBeenCalledWith(path);
  });

  it('preserves descriptive formatted labels', () => {
    render(<MarkdownRenderer content={`[Read **the report**](${longPath})`} language="en" />);
    // Label in Name (WCAG 2.5.3): a descriptive label is the accessible name;
    // the full path stays on the chip as its title.
    const button = screen.getByRole('button', { name: 'Read the report' });
    expect(button).toHaveAttribute('title', longPath);
    expect(button).toHaveTextContent('Read the report');
    expect(button.querySelector('strong')).toHaveTextContent('the report');
  });

  it.each(['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'htm'])(
    'opens relative .%s files in the right-panel preview',
    (extension) => {
      const path = `images/output.${extension}`;
      const onOpenFile = vi.fn();
      render(
        <MarkdownRenderer content={`[${path}](${path})`} language="en" onOpenFile={onOpenFile} />
      );
      const button = screen.getByRole('button', { name: path });
      fireEvent.click(button);
      expect(onOpenFile).toHaveBeenCalledWith(path);
    }
  );

  it('compacts InlineFileChip fallbacks while retaining human labels', () => {
    const onOpen = vi.fn();
    const { rerender } = render(<InlineFileChip path={longPath} onOpen={onOpen} />);
    const button = screen.getByRole('button', { name: longPath });
    expect(button).toHaveAttribute('title', longPath);
    expect(button).toHaveTextContent('report.md');
    expect(button.textContent).not.toContain('/Users');
    fireEvent.click(button);
    expect(onOpen).toHaveBeenCalledWith(longPath);
    rerender(<InlineFileChip path={longPath} label="Read the report" onOpen={onOpen} />);
    expect(button).toHaveTextContent('Read the report');
  });

  it('compacts extensionless alternate path labels and preserves descriptive slash labels', () => {
    const path = '/workspace/deep/output/README';
    const { rerender } = render(<InlineFileChip path={path} label="deep/output/README" />);
    const button = screen.getByRole('button', { name: path });
    expect(button.textContent).not.toContain('deep/output');
    expect(button).toHaveTextContent('README');
    rerender(<InlineFileChip path={path} label="Read / preview report" />);
    expect(button).toHaveTextContent('Read / preview report');
  });

  it('retains image expansion across streamed content updates', () => {
    const content = '![Chart](https://example.test/chart.png)\n\nFirst words';
    const { rerender } = render(<MarkdownRenderer content={content} language="en" isStreaming />);
    fireEvent.click(screen.getByRole('button', { name: 'Chart' }));
    expect(screen.getByRole('dialog', { name: 'Image preview' })).toBeInTheDocument();
    rerender(<MarkdownRenderer content={`${content} arrive`} language="en" isStreaming />);
    expect(screen.getByRole('dialog', { name: 'Image preview' })).toBeInTheDocument();
  });

  it('reads the newest streamed source when a proposal fence closes', () => {
    const submit = vi.fn();
    const content = '```newcc-proposal\n{"title":"Review current source","content":"Latest chunk"}';
    const { rerender } = render(
      <MarkdownRenderer content={content} language="en" isStreaming onSubmitDecision={submit} />
    );
    expect(screen.queryByRole('button', { name: 'Proceed', exact: true })).toBeNull();
    rerender(
      <MarkdownRenderer
        content={`${content}\n\`\`\``}
        language="en"
        isStreaming
        onSubmitDecision={submit}
      />
    );
    expect(screen.getByRole('button', { name: 'Proceed', exact: true })).toBeDisabled();
  });

  it('keeps settled streaming words settled while animating new words', () => {
    const { container, rerender } = render(
      <MarkdownRenderer content="First words" language="en" isStreaming />
    );
    // jsdom lacks AnimationEvent, so React listens for the prefixed native event.
    fireEvent(
      container.querySelector('[data-stream-fade-key="0"]')!,
      new Event('webkitAnimationEnd', { bubbles: true })
    );
    rerender(<MarkdownRenderer content="First words arrive" language="en" isStreaming />);
    expect(container.querySelector('[data-stream-fade-key="0"]')).not.toHaveClass('stream-fade');
    expect(container.querySelector('[data-stream-fade-key="2"]')).toHaveClass('stream-fade');
    rerender(<MarkdownRenderer content="Replacement" language="en" isStreaming />);
    expect(container.querySelector('[data-stream-fade-key="0"]')).toHaveClass('stream-fade');
  });
});
