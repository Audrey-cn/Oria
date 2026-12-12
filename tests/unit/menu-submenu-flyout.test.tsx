/** @vitest-environment jsdom */

import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Copy } from 'lucide-react';
import { MenuSubmenuFlyout } from '../../src/widgets/codex-shell/ui/MenuSubmenuFlyout';
import type { ThreadHeaderMenuItem } from '../../src/widgets/codex-shell/model/thread-header-registry';

const ANCHOR = {
  left: 120,
  top: 48,
  right: 220,
  bottom: 78,
  width: 100,
  height: 30,
} as DOMRect;

function makeItem(id: string, onSelect: () => void): ThreadHeaderMenuItem {
  return { id, label: `Label ${id}`, icon: <Copy size={15} />, onSelect };
}

let container: HTMLDivElement;
let root: Root | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  container.remove();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('MenuSubmenuFlyout', () => {
  it('renders child rows into a portaled menu and invokes onItemSelect on click', () => {
    const onItemSelect = vi.fn();
    const items = [makeItem('copy-session-id', vi.fn())];

    act(() => {
      root!.render(
        <MenuSubmenuFlyout
          flyoutId="flyout-1"
          ariaLabel="Title menu"
          items={items}
          anchor={ANCHOR}
          flyoutRef={{ current: null }}
          onItemSelect={onItemSelect}
          onPointerEnter={vi.fn()}
          onPointerLeave={vi.fn()}
        />
      );
    });

    const flyout = document.querySelector('[data-thread-header-submenu-flyout]');
    expect(flyout).not.toBeNull();
    const row = flyout?.querySelector('[data-thread-header-menu-item="copy-session-id"]');
    expect(row?.textContent).toContain('Label copy-session-id');

    act(() => {
      row?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onItemSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'copy-session-id' }));
  });

  it('drops items with enabled === false', () => {
    act(() => {
      root!.render(
        <MenuSubmenuFlyout
          flyoutId="flyout-2"
          ariaLabel="Title menu"
          items={[makeItem('shown', vi.fn()), { ...makeItem('hidden', vi.fn()), enabled: false }]}
          anchor={ANCHOR}
          flyoutRef={{ current: null }}
          onItemSelect={vi.fn()}
          onPointerEnter={vi.fn()}
          onPointerLeave={vi.fn()}
        />
      );
    });

    const labels = Array.from(document.querySelectorAll('[data-thread-header-menu-item]')).map(
      (el) => (el as HTMLElement).dataset.threadHeaderMenuItem
    );
    expect(labels).toEqual(['shown']);
  });

  it('does not render without an anchor', () => {
    act(() => {
      root!.render(
        <MenuSubmenuFlyout
          flyoutId="flyout-3"
          ariaLabel="Title menu"
          items={[makeItem('copy-session-id', vi.fn())]}
          anchor={null}
          flyoutRef={{ current: null }}
          onItemSelect={vi.fn()}
          onPointerEnter={vi.fn()}
          onPointerLeave={vi.fn()}
        />
      );
    });

    expect(document.querySelector('[data-thread-header-submenu-flyout]')).toBeNull();
  });
});
