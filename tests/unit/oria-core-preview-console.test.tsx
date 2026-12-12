import { act, create, type HostNode, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PreviewConsole } from '../../src/modules/oria-shell/components/PreviewConsole';
import { useOriaCorePreviewConsole } from '../../src/modules/oria-shell/hooks/useOriaCorePreviewConsole';

type ConsoleEvent = {
  scopeId: string;
  level: number;
  message: string;
  line: number;
  sourceId: string;
};

const SCOPE = 'oria-core-preview:s1';

// Harness wiring the real subscription hook to the panel so tests drive the
// same path the workspace uses.
function ConsoleHarness({ scopeId }: { scopeId: string | null }) {
  const controller = useOriaCorePreviewConsole(scopeId);
  return <PreviewConsole language="en" entries={controller.entries} onClear={controller.clear} />;
}

function textOf(node: HostNode): string {
  let text = '';
  const visit = (instance: HostNode) => {
    for (const child of instance.children) {
      if (typeof child === 'string') text += child;
      else visit(child);
    }
  };
  visit(node);
  return text;
}

function countOf(root: HostNode): number {
  const badge = root.findByProps({ 'data-oria-core-preview-console-count': true });
  return Number(textOf(badge));
}

describe('Hermes preview console', () => {
  let listener: ((event: ConsoleEvent) => void) | null;
  let unsubscribe: ReturnType<typeof vi.fn>;
  let writeText: ReturnType<typeof vi.fn>;
  let renderer: RenderedTree | undefined;

  beforeEach(() => {
    listener = null;
    unsubscribe = vi.fn();
    writeText = vi.fn(async () => undefined);
    vi.stubGlobal('window', {
      electronAPI: {
        browserView: {
          onConsoleMessage: (cb: (event: ConsoleEvent) => void) => {
            listener = cb;
            return unsubscribe;
          },
        },
      },
    });
    vi.stubGlobal('navigator', { clipboard: { writeText } });
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.unstubAllGlobals();
  });

  function render(scopeId: string | null = SCOPE): HostNode {
    act(() => {
      renderer = create(<ConsoleHarness scopeId={scopeId} />);
    });
    return renderer!.root;
  }

  function emit(event: Partial<ConsoleEvent>): void {
    act(() => {
      listener?.({
        scopeId: SCOPE,
        level: 0,
        message: 'a message',
        line: 1,
        sourceId: 'app.js',
        ...event,
      });
    });
  }

  it('appends entries for the matching scope and ignores other scopes', () => {
    const root = render();
    expect(countOf(root)).toBe(0);

    emit({ message: 'first' });
    emit({ message: 'second' });
    emit({ message: 'foreign', scopeId: 'oria-core-preview:other' });

    expect(countOf(root)).toBe(2);
  });

  it('caps the tail at 200 entries', () => {
    const root = render();
    act(() => {
      for (let index = 0; index < 205; index += 1) {
        listener?.({ scopeId: SCOPE, level: 0, message: `m${index}`, line: 1, sourceId: 'a.js' });
      }
    });
    expect(countOf(root)).toBe(200);
  });

  it('clears the buffered entries', () => {
    const root = render();
    emit({ message: 'first' });
    expect(countOf(root)).toBe(1);

    const clear = root.findByProps({ 'data-oria-core-preview-console-clear': true });
    act(() => clear.props.onClick());
    expect(countOf(root)).toBe(0);
  });

  it('expands to list entries with mapped level badges and collapses again', () => {
    const root = render();
    emit({ level: 3, message: 'it broke' });
    expect(root.findAllByProps({ 'data-oria-core-preview-console-list': true })).toHaveLength(0);

    const toggle = root.findByProps({ 'data-oria-core-preview-console-toggle': true });
    act(() => toggle.props.onClick());
    const errors = root.findAllByProps({ 'data-oria-core-console-entry': 'error' });
    expect(errors).toHaveLength(1);
    expect(textOf(errors[0])).toContain('it broke');
    expect(textOf(errors[0])).toContain('app.js:1');

    act(() => toggle.props.onClick());
    expect(root.findAllByProps({ 'data-oria-core-preview-console-list': true })).toHaveLength(0);
  });

  it('copies every buffered entry as text', () => {
    const root = render();
    emit({ level: 2, message: 'careful', line: 7, sourceId: 'x.js' });
    emit({ level: 0, message: 'plain', line: 3, sourceId: 'y.js' });

    const copy = root.findByProps({ 'data-oria-core-preview-console-copy': true });
    act(() => copy.props.onClick());
    expect(writeText).toHaveBeenCalledWith('[warn] careful (x.js:7)\n[log] plain (y.js:3)');
  });

  it('unsubscribes when unmounted', () => {
    render();
    expect(listener).not.toBeNull();
    act(() => renderer?.unmount());
    expect(unsubscribe).toHaveBeenCalledOnce();
    renderer = undefined;
  });

  it('stays empty when there is no active scope', () => {
    const root = render(null);
    expect(listener).toBeNull();
    expect(countOf(root)).toBe(0);
  });
});
