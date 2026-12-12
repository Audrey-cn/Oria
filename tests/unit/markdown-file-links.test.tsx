import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  MarkdownRenderer,
  resolveArtifactFilePath,
} from '../../src/modules/chat-shell/components/MarkdownRenderer';

const finalArtifact = {
  path: '/Users/example/Desktop/最新版.txt',
  label: '最新版.txt',
};

describe('markdown artifact file links', () => {
  it('links a bare filename to its unique structured artifact path', () => {
    const html = renderToStaticMarkup(
      <MarkdownRenderer
        content={'已保存为 `最新版.txt`'}
        language="zh"
        fileArtifacts={[finalArtifact]}
        onOpenFile={() => undefined}
      />
    );

    expect(html).toContain('data-file-artifact-link="true"');
    expect(html).toContain('data-file-artifact-path="/Users/example/Desktop/最新版.txt"');
    expect(html).toContain('最新版.txt');
  });

  it('renders an unmatched bare filename as non-interactive inline code', () => {
    const html = renderToStaticMarkup(
      <MarkdownRenderer content={'`最新版.txt`'} language="zh" onOpenFile={() => undefined} />
    );

    expect(html).not.toContain('data-file-artifact-link');
    expect(html).not.toContain('<button');
    // §7.4：行内 code 裸 mono（无背景药丸）
    expect(html).toContain('font-mono');
    expect(html).not.toContain('bg-primary-secondary');
  });

  it('does not turn a known source extension into a relative-path guess', () => {
    const html = renderToStaticMarkup(
      <MarkdownRenderer content={'`report.tsx`'} language="zh" onOpenFile={() => undefined} />
    );

    expect(html).not.toContain('<button');
  });

  it('does not guess when two artifacts have the same basename', () => {
    expect(
      resolveArtifactFilePath('report.txt', [
        { path: '/tmp/one/report.txt', label: 'report.txt' },
        { path: '/tmp/two/report.txt', label: 'report.txt' },
      ])
    ).toBeUndefined();
  });

  it('resolves an exact absolute path even when basenames are duplicated', () => {
    expect(
      resolveArtifactFilePath('/tmp/two/report.txt', [
        { path: '/tmp/one/report.txt', label: 'report.txt' },
        { path: '/tmp/two/report.txt', label: 'report.txt' },
      ])
    ).toBe('/tmp/two/report.txt');
  });
});
