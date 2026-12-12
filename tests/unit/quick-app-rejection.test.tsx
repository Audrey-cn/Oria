import { beforeEach, describe, expect, it, vi } from 'vitest';

const reactHarness = vi.hoisted(() => ({
  stateIndex: 0,
  setters: [] as ReturnType<typeof vi.fn>[],
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useCallback: <T,>(callback: T) => callback,
    useEffect: () => undefined,
    useRef: <T,>(initialValue: T) => ({ current: initialValue }),
    useState: <T,>(initialValue: T) => {
      const index = reactHarness.stateIndex++;
      const setter = vi.fn();
      reactHarness.setters.push(setter);
      return [index === 0 ? 'hello' : initialValue, setter] as const;
    },
  };
});

import QuickApp from '../../src/QuickApp';

interface ElementNode {
  props?: Record<string, unknown> & { children?: unknown };
}

function findElement(root: unknown, predicate: (node: ElementNode) => boolean): ElementNode | null {
  if (!root || typeof root !== 'object') return null;
  const node = root as ElementNode;
  if (predicate(node)) return node;
  const children = node.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const match = findElement(child, predicate);
    if (match) return match;
  }
  return null;
}

describe('QuickApp request failures', () => {
  beforeEach(() => {
    reactHarness.stateIndex = 0;
    reactHarness.setters = [];
    vi.clearAllMocks();
  });

  it('clears the loading state when the Quick IPC invocation rejects', async () => {
    const sendQuickMessage = vi.fn().mockRejectedValue(new Error('Quick IPC failed.'));
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { electronAPI: { sendQuickMessage }, location: { search: '' } },
    });
    // QuickApp is now a mode switch; render its default branch (ClassicQuickApp).
    const tree = (QuickApp({}) as { type: () => unknown }).type({});
    const textarea = findElement(tree, (node) => node.props?.id === 'prompt-input');
    const onKeyDown = textarea?.props?.onKeyDown as
      | ((event: { key: string; shiftKey: boolean; preventDefault: () => void }) => Promise<void>)
      | undefined;

    await onKeyDown?.({ key: 'Enter', shiftKey: false, preventDefault: vi.fn() });
    await Promise.resolve();

    expect(sendQuickMessage).toHaveBeenCalledWith('hello');
    expect(reactHarness.setters[1]).toHaveBeenCalledWith('发送失败，请重试');
    expect(reactHarness.setters[2]).toHaveBeenLastCalledWith(false);
  });
});
