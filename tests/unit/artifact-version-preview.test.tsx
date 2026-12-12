import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useArtifactRegistry } from '../../src/stores/useArtifactRegistry';
import { ArtifactVersionPreview } from '../../src/widgets/detail-panel/ui/tabs/preview/ArtifactVersionPreview';

const doMocks = vi.hoisted(() => {
  const sanitize = vi.fn();
  const factory = vi.fn(() => ({ isSupported: true, sanitize }));
  return { sanitize, factory };
});

vi.mock('dompurify', () => ({ default: doMocks.factory }));

function register(
  title: string,
  kind: 'html' | 'svg' | 'code',
  content: string,
  session = 'session-1'
) {
  const result = useArtifactRegistry
    .getState()
    .upsert(session, { kind, language: kind === 'code' ? 'python' : kind, title }, content);
  if (!result) throw new Error('artifact did not register');
  return result;
}

function renderPreview(artifactId: string): RenderedTree {
  let renderer: RenderedTree | undefined;
  act(() => {
    renderer = create(<ArtifactVersionPreview artifactId={artifactId} language="en" />);
  });
  return renderer!;
}

function serialized(renderer: RenderedTree): string {
  return JSON.stringify(renderer.toJSON());
}

describe('ArtifactVersionPreview', () => {
  let renderer: RenderedTree | undefined;

  beforeEach(() => {
    doMocks.sanitize.mockReset();
    doMocks.factory.mockClear();
    vi.stubGlobal('window', {});
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    useArtifactRegistry.getState().clear();
    vi.unstubAllGlobals();
  });

  it('shows the version stepper once an artifact has history and follows the selection', () => {
    const first = register('Dashboard', 'html', '<h1>v1</h1>');
    register('Dashboard', 'html', '<h1>v2</h1>');
    renderer = renderPreview(first.artifactId);

    expect(serialized(renderer)).toContain('v2 of 2');
    const older = renderer.root.findByProps({ 'aria-label': 'Older version' });
    act(() => older.props.onClick());

    expect(serialized(renderer)).toContain('v1 of 2');
    const frame = renderer.root.findByType('iframe');
    expect(decodeURIComponent(frame.props.src)).toContain('<h1>v1</h1>');
  });

  it('hides the stepper for a single-version artifact', () => {
    const result = register('Dashboard', 'html', '<h1>only</h1>');
    renderer = renderPreview(result.artifactId);

    expect(renderer.root.findAllByProps({ 'aria-label': 'Older version' })).toHaveLength(0);
    expect(serialized(renderer)).not.toContain('v1 of 1');
  });

  it('picks up a new version in an already-open tab', () => {
    const first = register('Dashboard', 'html', '<h1>v1</h1>');
    renderer = renderPreview(first.artifactId);

    act(() => {
      register('Dashboard', 'html', '<h1>v2</h1>');
    });

    expect(serialized(renderer)).toContain('v2 of 2');
    const frame = renderer.root.findByType('iframe');
    expect(decodeURIComponent(frame.props.src)).toContain('<h1>v2</h1>');
  });

  it('offers only the source view for code artifacts', () => {
    const result = register('Solver', 'code', 'print("hi")');
    renderer = renderPreview(result.artifactId);

    const pre = renderer.root.findByType('pre');
    expect(pre.props.children).toBe('print("hi")');
    expect(renderer.root.findAllByType('iframe')).toHaveLength(0);
  });

  it('falls back to an empty state when the registry no longer has the artifact', () => {
    const first = register('Dashboard', 'html', '<h1>gone</h1>');
    renderer = renderPreview(first.artifactId);

    act(() => {
      useArtifactRegistry.getState().clear();
    });

    expect(serialized(renderer)).toContain('This artifact no longer exists.');
  });
});
