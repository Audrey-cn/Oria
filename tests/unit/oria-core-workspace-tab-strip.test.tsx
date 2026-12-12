import { render } from '@testing-library/react';
import { act, createElement } from 'react';
import { create, type RenderedTree, type HostNode } from '../helpers/render-tree';
import { describe, expect, it, vi } from 'vitest';
import {
  OriaCoreWorkspaceTabStrip,
  useOriaCoreWorkspaceAddMenu,
} from '../../src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip';
import type { OriaCoreWorkspaceTab } from '../../src/modules/oria-shell/model/oria-core-workspace-topology';

// React 19 的 test-renderer 需 act 环境才能同步挂载（create 后立即访问 root
// 会报 "unmounted test renderer"）。
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type ElementProps = Record<string, unknown>;

function makeTab(
  overrides: Partial<OriaCoreWorkspaceTab> & { id: string; kind: OriaCoreWorkspaceTab['kind'] }
): OriaCoreWorkspaceTab {
  return {
    title: overrides.kind,
    source: 'manual',
    closable: overrides.kind !== 'chat',
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

const tabs: OriaCoreWorkspaceTab[] = [
  makeTab({ id: 'changes', kind: 'changes', closable: false }),
  makeTab({ id: 'files', kind: 'files' }),
  makeTab({ id: 'terminal:pty-1', kind: 'terminal', title: 'Terminal' }),
];

function elementProps(element: HostNode): ElementProps {
  return element.props as ElementProps;
}

// 组件含 hooks（menuAnchor/useRef）→ 经 test-renderer 真实渲染，
// 不能当纯函数直调（React dispatcher 不在渲染上下文内）。
function renderStrip(
  overrides: Partial<Parameters<typeof OriaCoreWorkspaceTabStrip>[0]> = {}
): HostNode {
  let renderer: RenderedTree | undefined;
  act(() => {
    renderer = create(
      createElement(OriaCoreWorkspaceTabStrip, {
        language: 'en',
        tabs,
        activeTabId: 'files',
        onActivateTab: () => undefined,
        onCloseTab: () => undefined,
        ...overrides,
      })
    );
  });
  return renderer!.root;
}

function findElement(tree: HostNode, predicate: (element: HostNode) => boolean) {
  const element = tree.findAll(predicate)[0];
  expect(element).toBeDefined();
  return element;
}

function tabTrigger(tree: HostNode, tabId: string) {
  return findElement(tree, (element) => {
    const props = elementProps(element);
    return element.type === 'button' && props['data-oria-core-workspace-tab'] === tabId;
  });
}

describe('OriaCoreWorkspaceTabStrip', () => {
  it('reveals the selected tab after external activation and strip resize', () => {
    const strip = (activeTabId: string) => (
      <OriaCoreWorkspaceTabStrip
        language="en"
        tabs={tabs}
        activeTabId={activeTabId}
        onActivateTab={() => undefined}
        onCloseTab={() => undefined}
      />
    );
    let notifyResize: () => void = () => {};
    const disconnect = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          notifyResize = callback;
        }
        observe() {}
        disconnect = disconnect;
      }
    );
    const view = render(strip('changes'));
    try {
      const scroller = view.getByRole('tablist');
      let width = 200;
      Object.defineProperty(scroller, 'clientWidth', { get: () => width });
      Object.defineProperty(scroller, 'scrollWidth', { value: 330 });
      const scrollTo = vi.fn(({ left }: { left: number }) => {
        scroller.scrollLeft = left;
      });
      Object.defineProperty(scroller, 'scrollTo', { value: scrollTo });
      for (const [i, tab] of [
        ...scroller.querySelectorAll('[data-oria-core-workspace-tab-item]'),
      ].entries()) {
        Object.defineProperties(tab, {
          offsetLeft: { value: i * 100 },
          offsetWidth: { value: 90 },
        });
      }
      view.rerender(strip('terminal:pty-1'));
      expect(scroller.scrollLeft).toBe(90);
      width = 120;
      notifyResize();
      expect(scroller.scrollLeft).toBe(170);
      view.rerender(strip('changes'));
      expect(scroller.scrollLeft).toBe(0);
      expect(document.activeElement).toBe(document.body);
    } finally {
      view.unmount();
      vi.unstubAllGlobals();
    }
    expect(disconnect).toHaveBeenCalled();
  });

  it('uses the browser icon when a page supplies a favicon blocked by the renderer CSP', async () => {
    const url = 'http://127.0.0.1:8080/';
    const getNavigationState = vi.fn(async () => ({
      ok: true,
      state: { url, title: 'Local preview', faviconUrl: url + 'favicon.ico', isLoading: false },
    }));
    vi.stubGlobal('electronAPI', { browserView: { getNavigationState } });
    const view = render(
      <OriaCoreWorkspaceTabStrip
        sessionId="s1"
        language="en"
        tabs={[makeTab({ id: 'local', kind: 'preview', title: url, props: { url } })]}
        activeTabId="local"
        onActivateTab={() => undefined}
        onCloseTab={() => undefined}
      />
    );
    try {
      const tab = await view.findByRole('tab', { name: 'Local preview' });
      expect(tab.querySelector('img')).toBeNull();
      expect(tab.querySelector('svg')).not.toBeNull();
    } finally {
      view.unmount();
      vi.unstubAllGlobals();
    }
  });

  it('keeps the add-tab trigger named and restores its tooltip after the menu closes', () => {
    function StripWithAddMenu() {
      const { addMenuOpen, toggleAddMenu } = useOriaCoreWorkspaceAddMenu();
      return (
        <OriaCoreWorkspaceTabStrip
          language="en"
          tabs={tabs}
          activeTabId="files"
          onActivateTab={() => undefined}
          onCloseTab={() => undefined}
          showAddButton
          addMenuOpen={addMenuOpen}
          onToggleAddMenu={toggleAddMenu}
        />
      );
    }

    let renderer!: RenderedTree;
    act(() => {
      renderer = create(<StripWithAddMenu />, {
        createRefValue: ({ props }) =>
          props['data-oria-core-workspace-add-tab'] ? document.createElement('button') : null,
      });
    });
    const trigger = renderer.root.findByProps({ 'data-oria-core-workspace-add-tab': true });

    expect(trigger.props.title).toBe('Open side panel tab');
    act(() => trigger.props.onClick());
    expect(
      renderer.root.findAllByProps({ 'data-oria-core-workspace-add-menu': true })
    ).toHaveLength(1);
    expect(trigger.props['aria-expanded']).toBe(true);
    expect(trigger.props['aria-label']).toBe('Open side panel tab');
    expect(trigger.props.title).toBeUndefined();
    act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(trigger.props['aria-expanded']).toBe(false);
    expect(trigger.props.title).toBe('Open side panel tab');
    act(() => renderer.unmount());
  });

  it('renders tabs in order with a roving tablist', () => {
    const tree = renderStrip();
    const tablist = findElement(tree, (element) => elementProps(element).role === 'tablist');
    const changesTrigger = tabTrigger(tree, 'changes');
    const filesTrigger = tabTrigger(tree, 'files');

    expect(elementProps(tablist)['aria-label']).toBe('Workspace tabs');
    expect(elementProps(changesTrigger).role).toBe('tab');
    expect(elementProps(changesTrigger)['aria-selected']).toBe(false);
    expect(elementProps(changesTrigger).tabIndex).toBe(-1);
    expect(elementProps(filesTrigger)['aria-selected']).toBe(true);
    expect(elementProps(filesTrigger).tabIndex).toBe(0);
    expect(elementProps(filesTrigger).id).toBe('workspace-tab-right-files');
    expect(elementProps(filesTrigger)['aria-controls']).toBe('workspace-tabpanel-right-files');
  });

  it('marks each trigger with the hermes tab and kind selectors', () => {
    const tree = renderStrip();
    const changesTrigger = tabTrigger(tree, 'changes');
    const terminalTrigger = tabTrigger(tree, 'terminal:pty-1');
    expect(elementProps(changesTrigger)['data-oria-core-workspace-tab-kind']).toBe('changes');
    expect(elementProps(terminalTrigger)['data-oria-core-workspace-tab-kind']).toBe('terminal');
  });

  it('offers a close button only on closable tabs', () => {
    const tree = renderStrip();
    const closeButton = findElement(
      tree,
      (element) => elementProps(element)['data-oria-core-workspace-tab-close'] === 'terminal:pty-1'
    );
    expect(closeButton).toBeTypeOf('object');
    expect(
      tree.findAll(
        (element) => elementProps(element)['data-oria-core-workspace-tab-close'] === 'changes'
      )
    ).toHaveLength(0);
  });

  it('wraps arrow navigation and activates the focused tab', () => {
    const onActivateTab = vi.fn();
    const tree = renderStrip({ onActivateTab });
    const lastTrigger = tabTrigger(tree, 'terminal:pty-1');
    const firstFocus = vi.fn();
    const controller = {
      querySelector: vi.fn((selector: string) =>
        selector.includes('data-oria-core-workspace-tab-index="0"') ? { focus: firstFocus } : null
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
    expect(onActivateTab).toHaveBeenCalledWith('changes');
    expect(firstFocus).toHaveBeenCalledOnce();
  });

  it('closes a closable tab on Delete and focuses its replacement', () => {
    const onCloseTab = vi.fn();
    const tree = renderStrip({ onCloseTab });
    const activeTrigger = tabTrigger(tree, 'files');
    const nextFocus = vi.fn();
    const controller = {
      querySelector: vi.fn((selector: string) =>
        selector.includes('data-oria-core-workspace-tab-index="2"') ? { focus: nextFocus } : null
      ),
    };
    const onKeyDown = elementProps(activeTrigger).onKeyDown;

    (onKeyDown as (event: unknown) => void)({
      key: 'Delete',
      currentTarget: { closest: () => controller },
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });

    expect(onCloseTab).toHaveBeenCalledWith('files');
    expect(nextFocus).toHaveBeenCalledOnce();
  });

  it('ignores Delete on a non-closable tab', () => {
    const onCloseTab = vi.fn();
    const tree = renderStrip({ onCloseTab, activeTabId: 'changes' });
    const changesTrigger = tabTrigger(tree, 'changes');
    const preventDefault = vi.fn();
    const onKeyDown = elementProps(changesTrigger).onKeyDown;

    (onKeyDown as (event: unknown) => void)({
      key: 'Delete',
      currentTarget: { closest: () => null },
      preventDefault,
      stopPropagation: vi.fn(),
    });

    expect(preventDefault).not.toHaveBeenCalled();
    expect(onCloseTab).not.toHaveBeenCalled();
  });
});
