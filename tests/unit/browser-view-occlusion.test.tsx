import { StrictMode, useLayoutEffect } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  acquireBrowserViewOcclusion,
  getBrowserViewOccluded,
  subscribeBrowserViewOcclusion,
  useBrowserViewOcclusion,
  useIsBrowserViewOccluded,
} from '../../src/shared/lib/browserViewOcclusion';
import Modal from '../../src/shared/ui/Modal';
import { CommandPalette } from '../../src/shared/ui/CommandPalette';
import { Popover } from '../../src/shared/ui/Popover';
import { ArtifactQuickLook } from '../../src/shared/ui/ArtifactQuickLook';
import { ConfirmDialog } from '../../src/shared/ui/ConfirmDialog';
import { ContextMenu } from '../../src/shared/ui/ContextMenu';
import { ForkDialog } from '../../src/shared/ui/ForkDialog';
import { InlineEdit } from '../../src/shared/ui/InlineEdit';
import { GlobalConfirmDialog } from '../../src/shared/ui/GlobalConfirmDialogView';
import { useConfirmStore } from '../../src/shared/ui/GlobalConfirmDialog';
import { WorkspaceAddMenu } from '../../src/widgets/codex-shell/ui/WorkspaceAddMenu';
import { OriaCoreSidePanelAddMenu } from '../../src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip';
import { ChatShellSettingsOverlay } from '../../src/modules/chat-shell/components/ChatShellOverlays';
import { useAppStore } from '../../src/stores/useAppStore';

// The settings content loads separately; this test exercises the overlay host,
// including the period before that content's import settles.
vi.mock('../../src/widgets/settings-shell', () => ({ SettingsPanel: () => null }));

const releases: Array<() => void> = [];

afterEach(() => {
  cleanup();
  releases.splice(0).forEach((release) => release());
  expect(getBrowserViewOccluded()).toBe(false);
});

function acquire() {
  const release = acquireBrowserViewOcclusion();
  releases.push(release);
  return release;
}

function Lease({ active }: { active: boolean }) {
  useBrowserViewOcclusion(active);
  return null;
}

function Status() {
  return <output data-testid="occlusion">{String(useIsBrowserViewOccluded())}</output>;
}

describe('browser view overlay occlusion coordinator', () => {
  it('stays occluded until every independent lease releases and ignores repeated releases', () => {
    const first = acquire();
    const second = acquire();
    expect(getBrowserViewOccluded()).toBe(true);
    first();
    first();
    expect(getBrowserViewOccluded()).toBe(true);
    second();
    expect(getBrowserViewOccluded()).toBe(false);
    second();
    expect(getBrowserViewOccluded()).toBe(false);
  });

  it('notifies subscribers only when visible occlusion changes and supports unsubscribe', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeBrowserViewOcclusion(listener);
    const first = acquire();
    const second = acquire();
    expect(listener).toHaveBeenCalledTimes(1);
    first();
    expect(listener).toHaveBeenCalledTimes(1);
    second();
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    acquire();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('acquires before subsequent layout work and survives StrictMode setup and cleanup', () => {
    const observed: boolean[] = [];
    function Overlay() {
      useBrowserViewOcclusion(true);
      useLayoutEffect(() => {
        observed.push(getBrowserViewOccluded());
      }, []);
      return null;
    }
    const view = render(
      <StrictMode>
        <Overlay />
        <Status />
      </StrictMode>
    );
    expect(observed).toEqual([true, true]);
    expect(screen.getByTestId('occlusion').textContent).toBe('true');
    view.unmount();
    expect(getBrowserViewOccluded()).toBe(false);
  });

  it('updates mounted consumers for imperative leases without waiting for another render', () => {
    render(<Status />);
    expect(screen.getByTestId('occlusion').textContent).toBe('false');
    let release: () => void;
    act(() => {
      release = acquire();
    });
    expect(screen.getByTestId('occlusion').textContent).toBe('true');
    act(() => release());
    expect(screen.getByTestId('occlusion').textContent).toBe('false');
  });

  it('keeps a sibling lease when an overlay deactivates and clears on unmount', () => {
    const view = render(
      <>
        <Lease active />
        <Lease active />
        <Status />
      </>
    );
    view.rerender(
      <>
        <Lease active={false} />
        <Lease active />
        <Status />
      </>
    );
    expect(screen.getByTestId('occlusion').textContent).toBe('true');
    view.unmount();
    expect(getBrowserViewOccluded()).toBe(false);
  });
});

const labels = {
  addWorkspaceChanges: 'Changes',
  addWorkspaceFiles: 'Files',
  addWorkspaceSideChat: 'Side chat',
  newWorkspacePreview: 'Preview',
  newWorkspaceTerminal: 'Terminal',
  workspaceMenuCreate: 'Create',
  workspaceMenuOpen: 'Open',
};

function AddMenu({ open }: { open: boolean }) {
  return (
    <WorkspaceAddMenu
      isOpen={open}
      isBottomPlacement={false}
      labels={labels}
      onOpenView={vi.fn()}
      onCreatePreview={vi.fn()}
      onCreatePreviewUrl={vi.fn()}
      onCreateTerminal={vi.fn()}
      onOpenSideChat={vi.fn()}
    />
  );
}

describe('overlay occlusion lifecycle', () => {
  it.each([
    ['workspace launcher', (open: boolean) => <AddMenu open={open} />],
    [
      'shared modal',
      (open: boolean) => (
        <Modal isOpen={open} onClose={vi.fn()}>
          Body
        </Modal>
      ),
    ],
    [
      'search command palette',
      (open: boolean) => <CommandPalette isOpen={open} onClose={vi.fn()} commands={[]} />,
    ],
    [
      'shared popover',
      (open: boolean) => (
        <Popover isOpen={open} onClose={vi.fn()}>
          Body
        </Popover>
      ),
    ],
    [
      'quick look',
      (open: boolean) => (
        <ArtifactQuickLook
          target={open ? { path: 'https://localhost/preview' } : null}
          language="en"
          onClose={vi.fn()}
        />
      ),
    ],
    [
      'confirmation dialog',
      (open: boolean) =>
        open ? <ConfirmDialog message="Confirm?" onConfirm={vi.fn()} onCancel={vi.fn()} /> : null,
    ],
    [
      'context menu',
      (open: boolean) =>
        open ? <ContextMenu items={[]} position={{ x: 0, y: 0 }} onClose={vi.fn()} /> : null,
    ],
    [
      'fork dialog',
      (open: boolean) => <ForkDialog open={open} onClose={vi.fn()} onConfirm={vi.fn()} />,
    ],
    [
      'inline rename',
      (open: boolean) =>
        open ? (
          <InlineEdit
            position={{ x: 0, y: 0 }}
            initialValue="Name"
            onSubmit={vi.fn()}
            onCancel={vi.fn()}
          />
        ) : null,
    ],
    [
      'Hermes workspace launcher',
      (open: boolean) =>
        open ? (
          <OriaCoreSidePanelAddMenu
            language="en"
            items={[]}
            suggested={[]}
            emptyMessage="Empty"
            onSelect={vi.fn()}
            onOpenSuggested={vi.fn()}
          />
        ) : null,
    ],
  ] as const)('%s hides on open, restores on close and releases on unmount', (_name, overlay) => {
    const view = render(
      <>
        {overlay(false)}
        <Status />
      </>
    );
    expect(screen.getByTestId('occlusion').textContent).toBe('false');
    view.rerender(
      <>
        {overlay(true)}
        <Status />
      </>
    );
    expect(screen.getByTestId('occlusion').textContent).toBe('true');
    view.rerender(
      <>
        {overlay(false)}
        <Status />
      </>
    );
    expect(screen.getByTestId('occlusion').textContent).toBe('false');
    view.rerender(
      <>
        {overlay(true)}
        <Status />
      </>
    );
    view.unmount();
    expect(getBrowserViewOccluded()).toBe(false);
  });

  it('closing a nested modal keeps the parent launcher occluded', () => {
    const view = render(
      <>
        <AddMenu open />
        <Modal isOpen onClose={vi.fn()}>
          Nested
        </Modal>
        <Status />
      </>
    );
    view.rerender(
      <>
        <AddMenu open />
        <Modal isOpen={false} onClose={vi.fn()}>
          Nested
        </Modal>
        <Status />
      </>
    );
    expect(screen.getByTestId('occlusion').textContent).toBe('true');
    view.rerender(
      <>
        <AddMenu open={false} />
        <Modal isOpen={false} onClose={vi.fn()}>
          Nested
        </Modal>
        <Status />
      </>
    );
    expect(screen.getByTestId('occlusion').textContent).toBe('false');
  });

  it('does not occlude for unsupported Quick Look targets', () => {
    render(
      <ArtifactQuickLook target={{ path: '/tmp/program.exe' }} language="en" onClose={vi.fn()} />
    );
    expect(getBrowserViewOccluded()).toBe(false);
  });

  it('holds occlusion for a global confirmation after the launching menu closes', () => {
    const view = render(
      <>
        <AddMenu open />
        <GlobalConfirmDialog />
        <Status />
      </>
    );
    act(() => {
      void useConfirmStore.getState().showConfirm({ message: 'Keep this dialog?' });
    });
    view.rerender(
      <>
        <AddMenu open={false} />
        <GlobalConfirmDialog />
        <Status />
      </>
    );
    expect(screen.getByTestId('occlusion').textContent).toBe('true');
    act(() => useConfirmStore.getState().resolveConfirm(false));
    expect(screen.getByTestId('occlusion').textContent).toBe('false');
  });

  it('occludes standalone settings while its panel loads and releases when closed', async () => {
    const props = {
      settings: useAppStore.getState().settings,
      onClose: vi.fn(),
      onUpdate: vi.fn(),
    };
    const view = render(
      <>
        <ChatShellSettingsOverlay {...props} isOpen />
        <Status />
      </>
    );
    expect(screen.getByTestId('occlusion').textContent).toBe('true');
    await act(async () => {});
    view.rerender(
      <>
        <ChatShellSettingsOverlay {...props} isOpen={false} />
        <Status />
      </>
    );
    expect(screen.getByTestId('occlusion').textContent).toBe('false');
  });
});
