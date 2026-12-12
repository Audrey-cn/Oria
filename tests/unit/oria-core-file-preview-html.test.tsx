import { act, create, type HostNode, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  composeHtmlPreviewDocument,
  FilePreview,
} from '../../src/modules/oria-shell/components/FilePreview';

type FileTarget = Parameters<typeof FilePreview>[0]['target'];

function htmlTarget(overrides: Partial<FileTarget> = {}): FileTarget {
  return {
    kind: 'file',
    source: './page.html',
    label: 'page.html',
    path: '/workspace/page.html',
    previewKind: 'text',
    language: 'html',
    content: '<h1>Hello</h1>',
    byteSize: 20,
    truncated: false,
    ...overrides,
  };
}

describe('composeHtmlPreviewDocument', () => {
  it('wraps a fragment in a light-scheme document shell', () => {
    const doc = composeHtmlPreviewDocument('<h1>Hi</h1>');
    expect(doc).toContain('color-scheme: light');
    expect(doc).toContain('<h1>Hi</h1>');
    expect(doc).toMatch(/<!doctype html>/i);
  });

  it('injects CSP into a full document without rewriting the body', () => {
    const full = '<!DOCTYPE html><html><body><p>keep</p></body></html>';
    const out = composeHtmlPreviewDocument(full);
    expect(out).toContain('Content-Security-Policy');
    expect(out).toContain("default-src 'none'");
    expect(out).toContain('<body><p>keep</p></body>');
  });
});

describe('FilePreview html mode', () => {
  let openFilePath: ReturnType<typeof vi.fn>;
  let writeText: ReturnType<typeof vi.fn>;
  let renderer: RenderedTree | undefined;

  beforeEach(() => {
    openFilePath = vi.fn(async () => ({ ok: true }));
    writeText = vi.fn(async () => undefined);
    vi.stubGlobal('window', { electronAPI: { openFilePath } });
    vi.stubGlobal('navigator', { clipboard: { writeText } });
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.unstubAllGlobals();
  });

  function render(target: FileTarget): HostNode {
    act(() => {
      renderer = create(<FilePreview language="en" target={target} />);
    });
    return renderer!.root;
  }

  it('renders html in a sandboxed iframe by default', () => {
    const root = render(htmlTarget());
    const frame = root.findByProps({ 'data-oria-core-file-preview-frame': true });
    expect(frame.props.sandbox).toBe('allow-scripts');
    expect(frame.props.srcDoc).toContain('<h1>Hello</h1>');
    expect(frame.props.srcDoc).toContain('color-scheme: light');
  });

  it('switches to the escaped source view and back', () => {
    const root = render(htmlTarget({ content: '<script>alert(1)</script>' }));
    const sourceToggle = root.findByProps({ 'data-oria-core-file-preview-mode': 'source' });

    act(() => sourceToggle.props.onClick());
    expect(root.findAllByProps({ 'data-oria-core-file-preview-frame': true })).toHaveLength(0);
    expect(root.findByProps({ 'data-line-content': true }).props.children).toBe(
      '<script>alert(1)</script>'
    );
    expect(root.findAllByType('script')).toHaveLength(0);

    const renderedToggle = root.findByProps({ 'data-oria-core-file-preview-mode': 'rendered' });
    act(() => renderedToggle.props.onClick());
    expect(root.findAllByProps({ 'data-oria-core-file-preview-frame': true })).toHaveLength(1);
  });

  it('copies the file content', async () => {
    const root = render(htmlTarget({ content: '<p>copy me</p>' }));
    await act(async () =>
      root.findByProps({ 'data-oria-core-file-preview-copy': true }).props.onClick()
    );
    expect(writeText).toHaveBeenCalledWith('<p>copy me</p>');
  });

  it('opens the real file with its default app', async () => {
    const root = render(htmlTarget({ path: '/workspace/report.html' }));
    await act(async () =>
      root.findByProps({ 'data-oria-core-file-preview-open': true }).props.onClick()
    );
    expect(openFilePath).toHaveBeenCalledWith('/workspace/report.html', undefined);
  });

  it('hides the mode toggle for plain text files', () => {
    const root = render(
      htmlTarget({ path: '/workspace/notes.txt', language: 'text', content: '# Title' })
    );
    expect(root.findAllByProps({ 'data-oria-core-file-preview-mode': 'rendered' })).toHaveLength(0);
    expect(root.findAllByProps({ 'data-oria-core-file-preview-frame': true })).toHaveLength(0);
    expect(root.findByProps({ 'data-line-content': true }).props.children).toBe('# Title');
  });

  it('never renders a frame for binary files', () => {
    const root = render(htmlTarget({ previewKind: 'binary', content: '', byteSize: 4096 }));
    expect(root.findAllByProps({ 'data-oria-core-file-preview-frame': true })).toHaveLength(0);
    expect(root.findAllByProps({ 'data-oria-core-file-preview-copy': true })).toHaveLength(0);
  });
});
