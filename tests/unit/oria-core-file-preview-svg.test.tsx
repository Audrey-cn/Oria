import { act, create, type HostNode, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ArtifactPreview } from '../../src/widgets/detail-panel/ui/tabs/preview/ArtifactPreview';
import {
  FilePreview,
  sanitizeSvgPreview,
} from '../../src/modules/oria-shell/components/FilePreview';

const doMocks = vi.hoisted(() => {
  const sanitize = vi.fn();
  const factory = vi.fn(() => ({ isSupported: true, sanitize }));
  return { sanitize, factory };
});

vi.mock('dompurify', () => ({ default: doMocks.factory }));

type FileTarget = Parameters<typeof FilePreview>[0]['target'];

function svgTarget(overrides: Partial<FileTarget> = {}): FileTarget {
  return {
    kind: 'file',
    source: './diagram.svg',
    label: 'diagram.svg',
    path: '/workspace/diagram.svg',
    previewKind: 'text',
    language: 'text',
    content: '<svg><script>alert(1)</script><rect /></svg>',
    byteSize: 60,
    truncated: false,
    ...overrides,
  };
}

describe('sanitizeSvgPreview', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { electronAPI: { openFilePath: vi.fn() } });
    doMocks.sanitize.mockReset();
    doMocks.factory.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('creates a window-scoped purifier and applies the SVG profile', () => {
    doMocks.sanitize.mockReturnValue('<svg><rect /></svg>');
    expect(sanitizeSvgPreview('<svg><script>x</script></svg>')).toBe('<svg><rect /></svg>');
    expect(doMocks.factory).toHaveBeenCalledWith(window);
    expect(doMocks.sanitize).toHaveBeenCalledWith('<svg><script>x</script></svg>', {
      USE_PROFILES: { svg: true, svgFilters: true },
    });
  });

  it('returns null when sanitization produces no markup or throws', () => {
    doMocks.sanitize.mockReturnValueOnce('   ').mockImplementationOnce(() => {
      throw new Error('boom');
    });
    expect(sanitizeSvgPreview('<svg />')).toBeNull();
    expect(sanitizeSvgPreview('<svg />')).toBeNull();
  });
});

describe('FilePreview svg mode', () => {
  let renderer: RenderedTree | undefined;

  beforeEach(() => {
    vi.stubGlobal('window', { electronAPI: { openFilePath: vi.fn() } });
    doMocks.sanitize.mockReset();
    doMocks.factory.mockClear();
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

  it('renders sanitized SVG while keeping script-bearing raw input out of the DOM', () => {
    doMocks.sanitize.mockImplementation((input: string) =>
      input.replace(/<script[\s\S]*?<\/script>/gi, '')
    );

    const root = render(svgTarget());
    const svg = root.findByProps({ 'data-oria-core-file-preview-svg': true });

    expect(svg.props.srcDoc).toBe('<svg><rect /></svg>');
    expect(svg.props.srcDoc).not.toContain('<script>');
    expect(svg.props.sandbox).toBe('');
    expect(doMocks.sanitize).toHaveBeenCalledWith(expect.any(String), {
      USE_PROFILES: { svg: true, svgFilters: true },
    });
    expect(root.findAllByProps({ 'data-oria-core-file-preview-frame': true })).toHaveLength(0);
  });

  it('falls back without injecting raw SVG when sanitization fails', () => {
    doMocks.sanitize.mockReturnValue('');
    const root = render(svgTarget());

    expect(root.findAllByProps({ 'data-oria-core-file-preview-svg-error': true })).toHaveLength(1);
    expect(root.findAllByProps({ 'data-oria-core-file-preview-svg': true })).toHaveLength(0);
    expect(JSON.stringify(renderer?.toJSON())).not.toContain('<script>');
  });

  it('keeps the source view as escaped text for SVG', async () => {
    doMocks.sanitize.mockReturnValue('<svg><rect /></svg>');
    const root = render(svgTarget());

    await act(async () =>
      root.findByProps({ 'data-oria-core-file-preview-mode': 'source' }).props.onClick()
    );
    const line = root.findByProps({ 'data-line-content': true });
    const source = line.children
      .map((child) => (typeof child === 'string' ? child : child.children.join('')))
      .join('');
    expect(source).toBe('<svg><script>alert(1)</script><rect /></svg>');
    expect(line.findAllByType('script')).toHaveLength(0);
    expect(line.findAllByType('svg')).toHaveLength(0);
    expect(root.findAllByProps({ 'data-oria-core-file-preview-svg': true })).toHaveLength(0);
  });
});

describe('ArtifactPreview html sandbox', () => {
  let renderer: RenderedTree | undefined;

  beforeEach(() => {
    doMocks.sanitize.mockReset();
    doMocks.factory.mockClear();
    vi.stubGlobal('window', {});
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.unstubAllGlobals();
  });

  it('uses an opaque-origin sandbox without allow-same-origin', () => {
    act(() => {
      renderer = create(
        <ArtifactPreview
          src="data:text/html,<h1>preview</h1>"
          mimeType="text/html"
          title="page.html"
          language="en"
        />
      );
    });

    const frame = renderer!.root.findByType('iframe');
    expect(frame.props.sandbox).toBe('allow-scripts');
    expect(frame.props.sandbox).not.toContain('allow-same-origin');
  });

  it('sanitizes inline SVG data URLs before rendering as an image', () => {
    doMocks.sanitize.mockImplementation((input: string) =>
      input.replace(/<script[\s\S]*?<\/script>/gi, '')
    );
    const raw = encodeURIComponent('<svg><script>alert(1)</script><rect /></svg>');

    act(() => {
      renderer = create(
        <ArtifactPreview
          src={`data:image/svg+xml;charset=utf-8,${raw}`}
          mimeType="image/svg+xml"
          title="diagram.svg"
          language="en"
        />
      );
    });

    const img = renderer!.root.findByType('img');
    expect(img.props.src).toContain('data:image/svg+xml');
    expect(img.props.src).not.toContain('<script>');
    expect(doMocks.sanitize).toHaveBeenCalledWith(expect.stringContaining('<script>'), {
      USE_PROFILES: { svg: true, svgFilters: true },
    });
  });

  it('blocks rendering when SVG sanitization fails', () => {
    doMocks.sanitize.mockReturnValue('');
    act(() => {
      renderer = create(
        <ArtifactPreview
          src="data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C/svg%3E"
          mimeType="image/svg+xml"
          title="diagram.svg"
          language="en"
        />
      );
    });

    expect(renderer!.root.findAllByType('img')).toHaveLength(0);
    expect(JSON.stringify(renderer?.toJSON())).toContain('SVG sanitization failed');
  });
});
