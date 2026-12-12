/** @vitest-environment jsdom */

import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  useKeyboardShortcuts,
  useActionShortcuts,
  type ShortcutConfig,
} from '../../src/modules/chat-shell/hooks/useKeyboardShortcuts';

function Harness({ shortcuts }: { shortcuts: ShortcutConfig[] }) {
  useKeyboardShortcuts(shortcuts);
  return null;
}

function BackShortcutHarness({ onBack }: { onBack: () => void }) {
  useActionShortcuts([{ actionId: 'go-back', handler: onBack }]);
  return null;
}

let renderer: RenderedTree | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  vi.unstubAllGlobals();
});

function press(
  key: string,
  mods: { meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean } = {}
) {
  act(() => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        metaKey: Boolean(mods.meta),
        altKey: Boolean(mods.alt),
        shiftKey: Boolean(mods.shift),
        ctrlKey: Boolean(mods.ctrl),
        bubbles: true,
      })
    );
  });
}

describe('useKeyboardShortcuts alt matching', () => {
  it.each([{ meta: true }, { ctrl: true }])(
    'keeps back navigation available through the registered bracket shortcut with %j',
    (modifiers) => {
      const onBack = vi.fn();
      act(() => {
        renderer = create(<BackShortcutHarness onBack={onBack} />);
      });
      press('[', modifiers);
      expect(onBack).toHaveBeenCalledOnce();
      press(']', modifiers);
      expect(onBack).toHaveBeenCalledOnce();
    }
  );

  it('fires a meta+alt shortcut only when alt is held', () => {
    const handler = vi.fn();
    act(() => {
      renderer = create(
        <Harness shortcuts={[{ key: 'p', meta: true, alt: true, handler, description: 'pin' }]} />
      );
    });

    press('p', { meta: true, alt: true });
    expect(handler).toHaveBeenCalledTimes(1);

    press('p', { meta: true });
    expect(handler).toHaveBeenCalledTimes(1);

    press('p', { alt: true });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('key match is case-insensitive', () => {
    const handler = vi.fn();
    act(() => {
      renderer = create(
        <Harness shortcuts={[{ key: 'p', meta: true, alt: true, handler, description: 'pin' }]} />
      );
    });

    press('P', { meta: true, alt: true });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('keeps ⌥⌘C and ⇧⌘C exclusive', () => {
    const altC = vi.fn();
    const shiftC = vi.fn();
    act(() => {
      renderer = create(
        <Harness
          shortcuts={[
            { key: 'c', meta: true, alt: true, handler: altC, description: 'session id' },
            { key: 'c', meta: true, shift: true, handler: shiftC, description: 'cwd' },
          ]}
        />
      );
    });

    press('c', { meta: true, alt: true });
    expect(altC).toHaveBeenCalledTimes(1);
    expect(shiftC).not.toHaveBeenCalled();

    press('c', { meta: true, shift: true });
    expect(altC).toHaveBeenCalledTimes(1);
    expect(shiftC).toHaveBeenCalledTimes(1);

    press('c', { meta: true, alt: true, shift: true });
    expect(altC).toHaveBeenCalledTimes(1);
    expect(shiftC).toHaveBeenCalledTimes(1);
  });

  it('does not fire when a different key is pressed', () => {
    const handler = vi.fn();
    act(() => {
      renderer = create(
        <Harness
          shortcuts={[{ key: 'r', meta: true, alt: true, handler, description: 'rename' }]}
        />
      );
    });

    press('x', { meta: true, alt: true });
    expect(handler).not.toHaveBeenCalled();
  });
});
