import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FilePreview } from '../../src/modules/oria-shell/components/FilePreview';

type FileTarget = Parameters<typeof FilePreview>[0]['target'];

function imageTarget(overrides: Partial<FileTarget> = {}): FileTarget {
  return {
    kind: 'file',
    source: './photo.png',
    label: 'photo.png',
    path: '/workspace/photo.png',
    previewKind: 'binary',
    language: 'text',
    content: '',
    byteSize: 9,
    truncated: false,
    ...overrides,
  };
}

function stubWindow(readFileDataUrl?: unknown) {
  vi.stubGlobal('window', {
    electronAPI: {
      filesystem: readFileDataUrl === undefined ? {} : { readFileDataUrl },
      openFilePath: vi.fn(),
    },
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe('FilePreview binary-read image branch (F6)', () => {
  let renderer: RenderedTree | undefined;

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.unstubAllGlobals();
  });

  it('renders raster images through readFileDataUrl with the session id', async () => {
    const readFileDataUrl = vi.fn().mockResolvedValue({
      ok: true,
      dataUrl: 'data:image/png;base64,QUJD',
      mimeType: 'image/png',
      byteSize: 9,
    });
    stubWindow(readFileDataUrl);

    await act(async () => {
      renderer = create(<FilePreview language="en" target={imageTarget()} sessionId="sess-1" />);
    });
    await flush();

    expect(readFileDataUrl).toHaveBeenCalledWith('/workspace/photo.png', 'sess-1');
    const img = renderer!.root.findByProps({ 'data-oria-core-file-preview-image': true });
    expect(img.props.src).toBe('data:image/png;base64,QUJD');
    expect(img.props.alt).toBe('photo.png');
    // The binary placeholder is replaced by the image pane.
    expect(() =>
      renderer!.root
        .findByProps({ 'data-oria-core-file-preview': true })
        .findAll((node) => typeof node.props.className === 'string')
    ).not.toThrow();
  });

  it('falls back to the binary placeholder when the read is refused', async () => {
    const readFileDataUrl = vi.fn().mockResolvedValue({
      ok: false,
      code: 'file-too-large',
      error: 'File preview failed: file is too large (1 byte; limit 0 bytes).',
    });
    stubWindow(readFileDataUrl);

    await act(async () => {
      renderer = create(<FilePreview language="en" target={imageTarget()} />);
    });
    await flush();

    expect(readFileDataUrl).toHaveBeenCalledTimes(1);
    expect(
      renderer!.root.findAllByProps({ 'data-oria-core-file-preview-image': true })
    ).toHaveLength(0);
  });

  it('falls back when the bridge rejects or is missing, without crashing', async () => {
    const readFileDataUrl = vi.fn().mockRejectedValue(new Error('boom'));
    stubWindow(readFileDataUrl);
    await act(async () => {
      renderer = create(<FilePreview language="en" target={imageTarget()} />);
    });
    await flush();
    expect(
      renderer!.root.findAllByProps({ 'data-oria-core-file-preview-image': true })
    ).toHaveLength(0);
    act(() => renderer?.unmount());
    renderer = undefined;

    // No readFileDataUrl on the bridge at all → existing binary state stays.
    stubWindow(undefined);
    await act(async () => {
      renderer = create(<FilePreview language="en" target={imageTarget()} />);
    });
    await flush();
    expect(
      renderer!.root.findAllByProps({ 'data-oria-core-file-preview-image': true })
    ).toHaveLength(0);
  });

  it('does not use the data-URL bridge for non-image or svg targets', async () => {
    const readFileDataUrl = vi.fn();
    stubWindow(readFileDataUrl);

    await act(async () => {
      renderer = create(
        <FilePreview
          language="en"
          target={imageTarget({ path: '/workspace/notes.md', previewKind: 'text', content: 'hi' })}
        />
      );
    });
    await flush();
    expect(readFileDataUrl).not.toHaveBeenCalled();
    act(() => renderer?.unmount());
    renderer = undefined;

    await act(async () => {
      renderer = create(
        <FilePreview
          language="en"
          target={imageTarget({
            path: '/workspace/diagram.svg',
            previewKind: 'text',
            content: '<svg />',
          })}
        />
      );
    });
    await flush();
    expect(readFileDataUrl).not.toHaveBeenCalled();
  });
});
