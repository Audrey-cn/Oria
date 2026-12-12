import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Files, Monitor } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { WorkspaceResizeChrome } from '../../src/widgets/codex-shell/ui/WorkspaceResizeChrome';
import { WorkspaceTabStrip } from '../../src/widgets/codex-shell/ui/WorkspaceTabStrip';
import { WorkspaceViewHost } from '../../src/widgets/codex-shell/ui/WorkspaceViewHost';
import { shellCopy } from '../../src/widgets/codex-shell/ui/shell.utils';
import type { WorkspaceTabState } from '../../src/widgets/codex-shell/ui/workspace-panel.types';

type ElementProps = Record<string, unknown> & { children?: ReactNode };

const tabs: WorkspaceTabState[] = [
  {
    id: 'files',
    kind: 'files',
    view: 'files',
    label: 'Files',
    icon: Files,
    isLive: false,
    isOpen: true,
  },
  {
    id: 'browser:https://example.com',
    kind: 'browser',
    view: 'preview',
    label: 'Preview',
    title: 'Example',
    icon: Monitor,
    isLive: false,
    isOpen: true,
  },
];

function elementProps(element: ReactElement): ElementProps {
  return element.props as ElementProps;
}

function collectElements(node: ReactNode, result: ReactElement[] = []): ReactElement[] {
  if (!isValidElement(node)) return result;
  result.push(node);
  Children.forEach(elementProps(node).children, (child) => collectElements(child, result));
  return result;
}

function renderTabStrip(
  overrides: Partial<Parameters<typeof WorkspaceTabStrip>[0]> = {}
): ReactElement {
  return WorkspaceTabStrip({
    placement: 'right',
    activeTabId: tabs[0].id,
    visibleTabs: tabs,
    isAddMenuOpen: false,
    isBottomPlacement: false,
    isNewTabPageOpen: false,
    labels: shellCopy.en,
    canCloseWorkspaceTabs: true,
    onToggleAddMenu: () => undefined,
    onOpenMenuView: () => undefined,
    onCreatePreview: () => undefined,
    onCreatePreviewUrl: () => undefined,
    onCreateTerminal: () => undefined,
    onOpenSideChat: () => undefined,
    onActivateWorkspaceTab: () => undefined,
    onCloseWorkspaceTab: () => undefined,
    ...overrides,
  });
}

function findElement(tree: ReactNode, predicate: (element: ReactElement) => boolean) {
  const element = collectElements(tree).find(predicate);
  expect(element).toBeDefined();
  return element as ReactElement;
}

function tabTrigger(tree: ReactNode, tabId: string) {
  return findElement(tree, (element) => {
    const props = elementProps(element);
    return element.type === 'button' && props['data-codex-shell-tab-id'] === tabId;
  });
}

describe('workspace keyboard accessibility', () => {
  it('keeps tab ids unique when right and bottom workspaces are mounted together', () => {
    const rightTrigger = tabTrigger(renderTabStrip({ placement: 'right' }), tabs[0].id);
    const bottomTrigger = tabTrigger(renderTabStrip({ placement: 'bottom' }), tabs[0].id);

    expect(elementProps(rightTrigger).id).not.toBe(elementProps(bottomTrigger).id);
  });

  it('links a roving tablist to labelled tabpanels', () => {
    const tree = renderTabStrip();
    const tablist = findElement(tree, (element) => elementProps(element).role === 'tablist');
    const activeTrigger = tabTrigger(tree, tabs[0].id);
    const inactiveTrigger = tabTrigger(tree, tabs[1].id);
    const activeProps = elementProps(activeTrigger);
    const inactiveProps = elementProps(inactiveTrigger);

    expect(elementProps(tablist)['aria-label']).toBe(shellCopy.en.workspace);
    expect(activeProps.role).toBe('tab');
    expect(activeProps['aria-selected']).toBe(true);
    expect(activeProps.tabIndex).toBe(0);
    expect(inactiveProps['aria-selected']).toBe(false);
    expect(inactiveProps.tabIndex).toBe(-1);
    expect(activeProps.id).toBeTypeOf('string');
    expect(activeProps['aria-controls']).toBeTypeOf('string');

    const markup = renderToStaticMarkup(
      <WorkspaceViewHost
        placement="right"
        activeTabId={tabs[0].id}
        mountedViews={[
          {
            id: tabs[0].id,
            kind: 'files',
            title: 'Files',
            source: 'manual',
            closable: false,
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: tabs[1].id,
            kind: 'browser',
            title: 'Example',
            source: 'manual',
            closable: true,
            createdAt: 2,
            updatedAt: 2,
          },
        ]}
        shouldShowWorkspaceHome={false}
        workspaceHome={<div>Home</div>}
        renderWorkspaceView={(tab) => <div>{tab.title}</div>}
      />
    );

    expect(markup).toContain('role="tabpanel"');
    expect(markup).toContain(`id="${String(activeProps['aria-controls'])}"`);
    expect(markup).toContain(`aria-labelledby="${String(activeProps.id)}"`);
    expect(markup).toContain('hidden=""');
  });

  it('wraps arrow navigation and activates the focused tab', () => {
    const onActivateWorkspaceTab = vi.fn();
    const tree = renderTabStrip({ onActivateWorkspaceTab });
    const lastTrigger = tabTrigger(tree, tabs[1].id);
    const firstFocus = vi.fn();
    const controller = {
      querySelector: vi.fn((selector: string) =>
        selector.includes('data-workspace-tab-index="0"') ? { focus: firstFocus } : null
      ),
    };
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const onKeyDown = elementProps(lastTrigger).onKeyDown;

    expect(onKeyDown).toBeTypeOf('function');
    (onKeyDown as (event: unknown) => void)({
      key: 'ArrowRight',
      currentTarget: { closest: () => controller },
      preventDefault,
      stopPropagation,
    });

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(onActivateWorkspaceTab).toHaveBeenCalledWith(tabs[0]);
    expect(firstFocus).toHaveBeenCalledOnce();
  });

  it('moves focus to the adjacent tab after Delete closes the active tab', () => {
    const onCloseWorkspaceTab = vi.fn();
    const tree = renderTabStrip({ onCloseWorkspaceTab });
    const activeTrigger = tabTrigger(tree, tabs[0].id);
    const nextFocus = vi.fn();
    const controller = {
      querySelector: vi.fn((selector: string) =>
        selector.includes('data-workspace-tab-index="1"') ? { focus: nextFocus } : null
      ),
    };
    const onKeyDown = elementProps(activeTrigger).onKeyDown;

    expect(onKeyDown).toBeTypeOf('function');
    (onKeyDown as (event: unknown) => void)({
      key: 'Delete',
      currentTarget: { closest: () => controller },
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });

    expect(onCloseWorkspaceTab).toHaveBeenCalledWith(tabs[0]);
    expect(nextFocus).toHaveBeenCalledOnce();
  });

  it('exposes resize handles as value-bearing keyboard separators', () => {
    const onResizeChange = vi.fn();
    const onResizeReset = vi.fn();
    const props = {
      isBottomPlacement: false,
      isResizing: false,
      resizeHandleRef: { current: null },
      resizeTitle: 'Resize panel',
      currentSize: 320,
      minSize: 280,
      maxSize: 520,
      onResizeStart: () => undefined,
      onResizeReset,
      onResizeChange,
    } as unknown as Parameters<typeof WorkspaceResizeChrome>[0];
    const tree = WorkspaceResizeChrome(props);
    const handle = findElement(
      tree,
      (element) => elementProps(element)['data-workspace-resize-handle'] === 'right'
    );
    const handleProps = elementProps(handle);

    expect(handleProps.role).toBe('separator');
    expect(handleProps.tabIndex).toBe(0);
    expect(handleProps['aria-label']).toBe('Resize panel');
    expect(handleProps['aria-orientation']).toBe('vertical');
    expect(handleProps['aria-valuemin']).toBe(280);
    expect(handleProps['aria-valuemax']).toBe(520);
    expect(handleProps['aria-valuenow']).toBe(320);
    expect(handleProps.onKeyDown).toBeTypeOf('function');

    (handleProps.onKeyDown as (event: unknown) => void)({
      key: 'ArrowLeft',
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    expect(onResizeChange).toHaveBeenCalledWith(330);

    (handleProps.onKeyDown as (event: unknown) => void)({
      key: 'Home',
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    expect(onResizeChange).toHaveBeenLastCalledWith(280);

    (handleProps.onKeyDown as (event: unknown) => void)({
      key: 'Enter',
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    expect(onResizeReset).toHaveBeenCalledOnce();
  });
});
