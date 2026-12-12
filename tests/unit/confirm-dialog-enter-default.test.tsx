// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useConfirmStore } from '../../src/shared/ui/GlobalConfirmDialog';
import { GlobalConfirmDialog } from '../../src/shared/ui/GlobalConfirmDialogView';
import { ConfirmDialog } from '../../src/shared/ui/ConfirmDialog';
import { MarketplaceRemoveDialog } from '../../src/widgets/codex-shell/ui/plugins/MarketplaceRemoveDialog';
import { PluginUninstallDialog } from '../../src/widgets/codex-shell/ui/plugins/PluginUninstallDialog';

function expectCompactConfirmPanel(panel: HTMLElement) {
  for (const token of ['w-[420px]', 'max-w-[92vw]', 'rounded-2xl', 'p-5']) {
    expect(panel.classList.contains(token)).toBe(true);
  }
  expect(panel.classList.contains('w-full')).toBe(false);
  expect(panel.getAttribute('aria-modal')).toBe('true');
  const title = panel.querySelector('h2, p');
  expect(title?.classList.contains('text-sm')).toBe(true);
  expect(panel.querySelector('.text-base')).toBeNull();
}

describe('confirmation dialog Enter defaults', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    if (useConfirmStore.getState().state) useConfirmStore.getState().resolveConfirm(false);
    vi.unstubAllGlobals();
  });

  it('keeps the shared confirmation compact and focuses its usable primary action', async () => {
    const onConfirm = vi.fn();
    act(() => {
      root.render(
        <ConfirmDialog
          title="Delete conversation?"
          message="Delete this conversation?"
          confirmLabel="Delete"
          cancelLabel="Cancel"
          onConfirm={onConfirm}
          onCancel={vi.fn()}
        />
      );
    });

    const panel = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expectCompactConfirmPanel(panel);
    expect(document.activeElement?.textContent).toBe('Delete');
    const primary = document.activeElement as HTMLButtonElement;
    expect(primary.type).toBe('button');
    expect(primary.parentElement?.classList.contains('items-center')).toBe(true);
    await act(async () => primary.click());
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it('keeps the global confirmation compact and resolves from its focused primary action', async () => {
    const pending = useConfirmStore.getState().showConfirm({
      title: 'Delete item?',
      message: 'Permanently delete this item?',
      confirmLabel: 'Permanently delete',
    });

    act(() => root.render(<GlobalConfirmDialog />));

    const panel = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expectCompactConfirmPanel(panel);
    expect(document.activeElement?.textContent).toBe('Permanently delete');
    const primary = document.activeElement as HTMLButtonElement;
    expect(primary.type).toBe('button');
    expect(primary.parentElement?.classList.contains('items-center')).toBe(true);
    act(() => primary.click());
    await expect(pending).resolves.toBe(true);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });

  it('focuses destructive plugin confirmation actions instead of leaving focus behind', () => {
    act(() => {
      root.render(
        <MarketplaceRemoveDialog
          marketplace={{
            id: 'marketplace-1',
            name: 'Example marketplace',
            pluginCount: 2,
            canUpgrade: false,
            canRemove: true,
          }}
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
        />
      );
    });
    expect(document.activeElement).toBe(
      document.querySelector('[data-codex-confirm-remove-marketplace]')
    );

    act(() => {
      root.render(
        <PluginUninstallDialog
          plugin={{ id: 'plugin-1', title: 'Example plugin', source: 'marketplace' }}
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
        />
      );
    });
    expect(document.activeElement).toBe(document.querySelector('[data-codex-confirm-uninstall]'));
  });
});
