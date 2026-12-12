// G5 tab 右键菜单（2026-08-27 补批，codex.tabs.contextMenu.* R1 五键）
// 断言：全 tab 右键开菜单；三键条件渲染（批量回调未接线不渲染，不假绑定）；
// preview 专属 reload/external 项；R1 文案逐字（zh/en）。
import { act, createElement } from 'react';
import { create, type RenderedTree, type HostNode } from '../helpers/render-tree';
import { describe, expect, it } from 'vitest';
import { OriaCoreWorkspaceTabStrip } from '../../src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip';
import type { OriaCoreWorkspaceTab } from '../../src/modules/oria-shell/model/oria-core-workspace-topology';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeTab(
  overrides: Partial<OriaCoreWorkspaceTab> & { id: string; kind: OriaCoreWorkspaceTab['kind'] }
): OriaCoreWorkspaceTab {
  return {
    title: overrides.kind,
    source: 'manual',
    closable: true,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

const tabs: OriaCoreWorkspaceTab[] = [
  makeTab({ id: 'files', kind: 'files' }),
  makeTab({ id: 'terminal:pty-1', kind: 'terminal' }),
  makeTab({ id: 'preview', kind: 'preview' }),
  makeTab({ id: 'side-chat', kind: 'side-chat' }),
];

function renderStrip(
  overrides: Partial<Parameters<typeof OriaCoreWorkspaceTabStrip>[0]> = {}
): HostNode {
  let renderer: RenderedTree | undefined;
  act(() => {
    renderer = create(
      createElement(OriaCoreWorkspaceTabStrip, {
        language: 'zh',
        tabs,
        activeTabId: 'files',
        onActivateTab: () => undefined,
        onCloseTab: () => undefined,
        ...overrides,
      })
    );
  });
  if (!renderer) throw new Error('renderer not created');
  return renderer.root;
}

function openMenu(root: HostNode, tabId: string) {
  const item = root.findAll((node) => node.props['data-oria-core-workspace-tab-item'] === tabId)[0];
  act(() => {
    item.props.onContextMenu({
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
      clientX: 100,
      clientY: 40,
    });
  });
}

const toLabel = (children: unknown): string =>
  typeof children === 'string'
    ? children
    : Array.isArray(children)
      ? children.filter((child): child is string => typeof child === 'string').join('')
      : '';

const menuButtons = (root: HostNode) =>
  root
    .findAll((node) => Boolean(node.props['data-oria-core-tab-context-menu']))
    .flatMap((menu) => menu.findAllByType('button'))
    .map((button) => ({
      data: Object.keys(button.props).find((key) => key.startsWith('data-oria-core-tab-ctx')),
      label: toLabel(button.props.children),
    }));

describe('G5 tab 右键菜单', () => {
  it('全 tab 右键开菜单 + 批量回调接线时三键齐 + R1 zh 逐字', () => {
    const root = renderStrip({
      onCloseOtherTabs: () => undefined,
      onCloseTabsToRight: () => undefined,
    });
    openMenu(root, 'files');
    const buttons = menuButtons(root);
    expect(buttons.map((b) => b.data)).toEqual([
      'data-oria-core-tab-ctx-close',
      'data-oria-core-tab-ctx-close-others',
      'data-oria-core-tab-ctx-close-right',
    ]);
    expect(buttons.map((b) => b.label)).toEqual(['关闭', '关闭其他标签页', '关闭右侧标签页']);
  });

  it('批量回调未接线 → 仅「关闭」项（不假绑定）', () => {
    const root = renderStrip();
    openMenu(root, 'terminal:pty-1');
    expect(menuButtons(root).map((b) => b.data)).toEqual(['data-oria-core-tab-ctx-close']);
  });

  it('preview tab 额外 reload/external 项（R1 zh 逐字）', () => {
    const root = renderStrip({
      onReloadTab: () => undefined,
      onOpenExternalTab: () => undefined,
    });
    openMenu(root, 'preview');
    const buttons = menuButtons(root);
    expect(buttons.map((b) => b.data)).toEqual([
      'data-oria-core-tab-ctx-close',
      'data-oria-core-tab-ctx-reload',
      'data-oria-core-tab-ctx-external',
    ]);
    expect(buttons[1].label).toBe('重新加载');
    expect(buttons[2].label).toBe('在外部浏览器中打开');
  });

  it('en 文案 R1 逐字（defaultMessage）', () => {
    const root = renderStrip({
      language: 'en',
      onCloseOtherTabs: () => undefined,
      onCloseTabsToRight: () => undefined,
    });
    openMenu(root, 'files');
    expect(menuButtons(root).map((b) => b.label)).toEqual([
      'Close',
      'Close other tabs',
      'Close tabs to the right',
    ]);
  });

  it('「关闭」项触发 onCloseTab；「关闭其他」触发 onCloseOtherTabs', () => {
    const closed: string[] = [];
    const othersClosed: string[] = [];
    const root = renderStrip({
      onCloseTab: (id: string) => closed.push(id),
      onCloseOtherTabs: (id: string) => othersClosed.push(id),
    });
    openMenu(root, 'files');
    const buttons = root
      .findAll((node) => Boolean(node.props['data-oria-core-tab-context-menu']))
      .flatMap((menu) => menu.findAllByType('button'));
    act(() => {
      buttons.find((b) => b.props['data-oria-core-tab-ctx-close'])?.props.onClick();
    });
    expect(closed).toEqual(['files']);
    openMenu(root, 'files');
    const buttons2 = root
      .findAll((node) => Boolean(node.props['data-oria-core-tab-context-menu']))
      .flatMap((menu) => menu.findAllByType('button'));
    act(() => {
      buttons2.find((b) => b.props['data-oria-core-tab-ctx-close-others'])?.props.onClick();
    });
    expect(othersClosed).toEqual(['files']);
  });
});
