import { act, createElement } from 'react';
import { create, type RenderedTree, type HostNode } from '../helpers/render-tree';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { OriaCoreWorkspaceTabStrip } from '../../src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip';
import type { OriaCoreWorkspaceTab } from '../../src/modules/oria-shell/model/oria-core-workspace-topology';

// 契约：docs/codex-alignment/2026-08-25-tab-strip-visual-contract.md
// 覆盖 V1-V8/V10 的可静态断言部分：zh 文案 R1 逐字 + className 字面量（§2.2）
// + Codex 关闭 X path（R1）+ 输入协议（中键/Ctrl 抑制/Delete/双击重命名）。
// 几何实测（60px 宽 chip、窄 tab 判定、pill 5% 混色、focus-within 显示关闭钮）
// 为浏览器验证项（test-renderer 无布局），见契约 §7 预览验证记录。
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

const zhTabs: OriaCoreWorkspaceTab[] = [
  makeTab({ id: 'files', kind: 'files', title: '白龙马终端' }),
  makeTab({ id: 'changes', kind: 'changes', title: 'Review' }),
  makeTab({ id: 'terminal:pty-1', kind: 'terminal', title: '终端' }),
];

type ElementProps = Record<string, unknown>;

function elementProps(element: HostNode): ElementProps {
  return element.props as ElementProps;
}

function renderStrip(
  overrides: Partial<Parameters<typeof OriaCoreWorkspaceTabStrip>[0]> = {}
): HostNode {
  let renderer: RenderedTree | undefined;
  act(() => {
    renderer = create(
      createElement(OriaCoreWorkspaceTabStrip, {
        language: 'zh',
        tabs: zhTabs,
        activeTabId: 'files',
        onActivateTab: () => undefined,
        onCloseTab: () => undefined,
        ...overrides,
      })
    );
  });
  return renderer!.root;
}

function tabTrigger(tree: HostNode, tabId: string) {
  const element = tree.findAll(
    (node) => node.type === 'button' && elementProps(node)['data-oria-core-workspace-tab'] === tabId
  )[0];
  expect(element).toBeDefined();
  return element;
}

function closeButton(tree: HostNode, tabId: string) {
  const element = tree.findAll(
    (node) => elementProps(node)['data-oria-core-workspace-tab-close'] === tabId
  )[0];
  expect(element).toBeDefined();
  return element;
}

describe('right-sidebar tab strip 视觉契约（2026-08-25）', () => {
  it('keeps named tabs quiet while preserving the icon-only close and add hints', () => {
    const tree = renderStrip({ showAddButton: true });
    const tab = tabTrigger(tree, 'files');
    expect(tab.props['aria-label']).toBe('白龙马终端');
    expect(tab.props.title).toBeUndefined();
    expect(closeButton(tree, 'files').props.title).toBe('关闭标签页');
    expect(tree.findByProps({ 'data-oria-core-workspace-add-tab': true }).props.title).toBe(
      '打开侧边面板标签页'
    );
  });

  it('zh 文案 R1 逐字：关闭 aria（codex.tabs.closeNamed `关闭{title}标签页`）+ 重命名 aria（renameTitleAriaLabel=标签页标题）', () => {
    const markup = renderToStaticMarkup(
      createElement(OriaCoreWorkspaceTabStrip, {
        language: 'zh',
        tabs: zhTabs,
        activeTabId: 'files',
        onActivateTab: () => undefined,
        onCloseTab: () => undefined,
      })
    );
    expect(markup).toContain('aria-label="关闭白龙马终端标签页"');
    expect(markup).toContain('aria-label="关闭变更标签页"');
    expect(markup).toContain('aria-label="关闭终端标签页"');
  });

  it('关闭 X 字形：lucide X icon（size=10，viewBox=0 0 24 24）', () => {
    const markup = renderToStaticMarkup(
      createElement(OriaCoreWorkspaceTabStrip, {
        language: 'zh',
        tabs: zhTabs,
        activeTabId: 'files',
        onActivateTab: () => undefined,
        onCloseTab: () => undefined,
      })
    );
    expect(markup).toContain('viewBox="0 0 24 24"');
    expect(markup).toContain('lucide-x');
    expect(markup).toContain('M18 6 6 18');
  });

  it('className 字面量（§2.2 逐字）：chip / pill / button / icon wrap / title', () => {
    const markup = renderToStaticMarkup(
      createElement(OriaCoreWorkspaceTabStrip, {
        language: 'zh',
        tabs: zhTabs,
        activeTabId: 'files',
        onActivateTab: () => undefined,
        onCloseTab: () => undefined,
      })
    );
    // chip 本体（简化版：min-w/max-w + rounded-[7px] + overflow-hidden）
    expect(markup).toContain(
      'group/tab no-drag relative isolate flex h-7 min-w-[90px] max-w-[160px]'
    );
    expect(markup).toContain('rounded-[7px] bg-surface [contain:layout_paint]');
    // pill（V2：绝对 inset-0 z-0 rounded-[7px]；活跃 bg-control）
    expect(markup).toContain(
      'pointer-events-none absolute inset-0 z-0 rounded-[7px] bg-control-active'
    );
    expect(markup).toContain('group-hover/tab:bg-control group-focus-within/tab:bg-control');
    // trigger 按钮：rounded-[7px] px-2 pr-1（可关时）
    expect(markup).toContain(
      'no-drag relative z-10 flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-[7px] px-2 pr-1'
    );
    // 图标（flex min-w-0，无 -ms-1.5，简化版）
    expect(markup).toContain(
      'flex min-w-0 items-center overflow-hidden group-hover/tab:shrink group-focus-within/tab:shrink'
    );
    // 标题（truncate 替代 gradient，简化版）
    expect(markup).toContain('min-w-0 flex-auto truncate');
  });

  it('reserves a crisp close button for every closable tab and reveals it on active, hover or focus', () => {
    const markup = renderToStaticMarkup(
      createElement(OriaCoreWorkspaceTabStrip, {
        language: 'zh',
        tabs: zhTabs,
        activeTabId: 'files',
        onActivateTab: () => undefined,
        onCloseTab: () => undefined,
      })
    );
    // Reserve the close target so hovering never squeezes the label.
    expect(markup).toContain(
      'no-drag relative z-10 mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-text-400 transition-opacity hover:bg-control-hover hover:text-text-100 focus-visible:opacity-100 group-hover/tab:opacity-100 group-focus-within/tab:opacity-100'
    );
    // lucide X icon：size=10
    expect(markup).toContain('width="10" height="10"');
    expect(markup).toContain('class="lucide lucide-x"');
  });

  it('className 字面量（§2.2）：strip 容器 / row / h-7 chip', () => {
    const markup = renderToStaticMarkup(
      createElement(OriaCoreWorkspaceTabStrip, {
        language: 'zh',
        tabs: zhTabs,
        activeTabId: 'files',
        onActivateTab: () => undefined,
        onCloseTab: () => undefined,
      })
    );
    // strip 容器（简化版：无 scroll-px-1，含 gap-1）
    expect(markup).toContain(
      'relative isolate z-10 hide-scrollbar flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto overflow-y-hidden scroll-smooth motion-reduce:scroll-auto [contain:layout_paint]'
    );
    // tab row（简化版：无 min-w-full，含 gap-1）
    expect(markup).toContain('relative flex h-full w-max shrink-0 items-center gap-1');
  });

  it('输入协议：中键（button===1）关闭；Ctrl+左键抑制（MH()）；Delete 关闭', () => {
    const onCloseTab = vi.fn();
    const tree = renderStrip({ onCloseTab });
    const filesTrigger = tabTrigger(tree, 'files');
    const chip = tree.findAll(
      (node) => elementProps(node)['data-oria-core-workspace-tab-item'] === 'files'
    )[0];
    const preventDefault = vi.fn();

    // 中键：无 preventDefault → 关
    act(() => {
      elementProps(chip).onAuxClick({
        button: 1,
        preventDefault,
        currentTarget: { closest: () => null },
      });
    });
    expect(onCloseTab).toHaveBeenCalledWith('files');

    // Ctrl+左键关闭钮：抑制
    onCloseTab.mockClear();
    const filesClose = closeButton(tree, 'files');
    act(() => {
      elementProps(filesClose).onClick({
        ctrlKey: true,
        preventDefault,
        stopPropagation: () => undefined,
        currentTarget: { closest: () => null },
      });
    });
    expect(onCloseTab).not.toHaveBeenCalled();

    // 无 Ctrl 左键关闭钮：关
    act(() => {
      elementProps(filesClose).onClick({
        ctrlKey: false,
        preventDefault,
        stopPropagation: () => undefined,
        currentTarget: { closest: () => null },
      });
    });
    expect(onCloseTab).toHaveBeenCalledWith('files');

    // Delete 键
    onCloseTab.mockClear();
    act(() => {
      elementProps(filesTrigger).onKeyDown({
        key: 'Delete',
        preventDefault,
        stopPropagation: () => undefined,
        currentTarget: { closest: () => null },
      });
    });
    expect(onCloseTab).toHaveBeenCalledWith('files');
  });

  it('非可关 tab：无关闭钮、中键/Delete 不关', () => {
    const onCloseTab = vi.fn();
    const tabs: OriaCoreWorkspaceTab[] = [
      makeTab({ id: 'changes', kind: 'changes', closable: false }),
    ];
    const tree = renderStrip({ tabs, activeTabId: 'changes', onCloseTab });
    expect(
      tree.findAll((node) => elementProps(node)['data-oria-core-workspace-tab-close'])
    ).toHaveLength(0);
    const changesTrigger = tabTrigger(tree, 'changes');
    act(() => {
      elementProps(changesTrigger).onKeyDown({
        key: 'Delete',
        preventDefault: vi.fn(),
        stopPropagation: () => undefined,
        currentTarget: { closest: () => null },
      });
    });
    expect(onCloseTab).not.toHaveBeenCalled();
  });

  it('双击重命名（V10）：输入框 aria=标签页标题；Enter 提交；Escape 取消；未接线不进入编辑', () => {
    const onRenameTab = vi.fn();
    const tree = renderStrip({ onRenameTab });
    const chip = tree.findAll(
      (node) => elementProps(node)['data-oria-core-workspace-tab-item'] === 'files'
    )[0];

    act(() => {
      elementProps(chip).onDoubleClick({ preventDefault: vi.fn() });
    });
    const renameInput = tree.findAll(
      (node) => elementProps(node)['data-oria-core-workspace-tab-rename']
    )[0];
    expect(renameInput).toBeDefined();
    expect(renameInput.props['aria-label']).toBe('标签页标题');

    act(() => {
      elementProps(renameInput).onKeyDown({
        key: 'Enter',
        currentTarget: { value: '新名字' },
        preventDefault: vi.fn(),
        stopPropagation: () => undefined,
      });
    });
    expect(onRenameTab).toHaveBeenCalledWith('files', '新名字');
    expect(
      tree.findAll((node) => elementProps(node)['data-oria-core-workspace-tab-rename'])
    ).toHaveLength(0);

    // Escape：不提交
    onRenameTab.mockClear();
    act(() => {
      elementProps(chip).onDoubleClick({ preventDefault: vi.fn() });
    });
    const again = tree.findAll(
      (node) => elementProps(node)['data-oria-core-workspace-tab-rename']
    )[0];
    act(() => {
      elementProps(again).onKeyDown({
        key: 'Escape',
        currentTarget: { value: '不提交' },
        preventDefault: vi.fn(),
        stopPropagation: () => undefined,
      });
    });
    expect(onRenameTab).not.toHaveBeenCalled();

    // 未接线：双击不进编辑
    const tree2 = renderStrip();
    const chip2 = tree2.findAll(
      (node) => elementProps(node)['data-oria-core-workspace-tab-item'] === 'files'
    )[0];
    act(() => {
      elementProps(chip2).onDoubleClick({ preventDefault: vi.fn() });
    });
    expect(
      tree2.findAll((node) => elementProps(node)['data-oria-core-workspace-tab-rename'])
    ).toHaveLength(0);
  });
});
