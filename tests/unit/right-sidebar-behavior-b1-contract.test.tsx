import { readFileSync } from 'node:fs';
import { readOriaCoreSource } from '../helpers/oria-core-source';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OriaCoreDesktopWorkspace } from '../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace';
import { NewTabPage } from '../../src/modules/oria-shell/components/NewTabPage';
import { OriaCoreSidePanelAddMenu } from '../../src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip';
import { OriaCoreWorkspaceTabStrip } from '../../src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip';
import { sidePanelAddItems } from '../../src/modules/oria-shell/components/NewTabPage';
import type { OriaCoreDesktopWorkspaceSessionState } from '../../src/modules/oria-shell/model/desktop-workspace-state';
import {
  createOriaCoreWorkspacePanelState,
  ensureOriaCoreEmptyPreviewTab,
  type OriaCoreWorkspaceTab,
  type OriaCoreWorkspacePanelState,
} from '../../src/modules/oria-shell/model/oria-core-workspace-topology';

function stripProps(overrides: Partial<Parameters<typeof OriaCoreWorkspaceTabStrip>[0]> = {}) {
  return {
    language: 'zh' as const,
    tabs: [] as readonly OriaCoreWorkspaceTab[],
    activeTabId: null,
    onActivateTab: () => undefined,
    onCloseTab: () => undefined,
    ...overrides,
  };
}

const desktopState: OriaCoreDesktopWorkspaceSessionState = {
  activeView: 'preview',
  previewTabs: [],
  activePreviewId: null,
  agentTerminals: [],
  activeTerminalId: null,
};

function desktopWorkspaceProps(tabs: readonly OriaCoreWorkspaceTab[], activeTabId: string | null) {
  return {
    sessionId: 'b1-contract-session',
    cwd: null,
    language: 'zh' as const,
    state: desktopState,
    tabs,
    activeTabId,
    width: 600,
    minWidth: 320,
    maxWidth: 600,
    closeThreshold: 200,
    isFullWidth: false,
    onToggleFullWidth: () => undefined,
    onWidthChange: () => undefined,
    onRequestClose: () => undefined,
    onActivateTab: () => undefined,
    onCloseTab: () => undefined,
    onSelectTerminal: () => undefined,
    onCloseTerminal: () => undefined,
    onOpenPreview: async () => undefined,
    workspaceAvailable: true,
    workspaceReady: true,
    workspaceVisible: true,
  };
}

const items = sidePanelAddItems('zh');

describe('right-sidebar b1（Round 5）契约 · + 可见性（ta R3 映射）', () => {
  it('0 tab：无 +（Codex ta 0-tab 隐藏，方案 B 空态）', () => {
    const html = renderToStaticMarkup(<OriaCoreWorkspaceTabStrip {...stripProps()} />);
    expect(html).not.toContain('data-oria-core-workspace-add-tab');
  });

  it('存在侧 tab：+ 渲染于 tablist 内（简化版：inline button，非 sticky 包装）', () => {
    const html = renderToStaticMarkup(
      <OriaCoreWorkspaceTabStrip
        {...stripProps({
          tabs: [{ id: 'files', kind: 'files', title: 'Files', source: 'manual', closable: true }],
          activeTabId: 'files',
          showAddButton: true,
        })}
      />
    );
    expect(html).toContain('data-oria-core-workspace-add-tab');
    expect(html).toContain(
      'no-drag flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors'
    );
    expect(html).toContain('aria-label="打开侧边面板标签页"');
    expect(html).toContain('title="打开侧边面板标签页"');
  });

  it('en 文案逐字：Open side panel tab', () => {
    const html = renderToStaticMarkup(
      <OriaCoreWorkspaceTabStrip {...stripProps({ language: 'en', showAddButton: true })} />
    );
    expect(html).toContain('aria-label="Open side panel tab"');
  });
});

describe('right-sidebar b1 契约 · + 菜单（Si 镜像）与空消息', () => {
  it('动作序 审查/终端/浏览器/文件/侧边聊天（batch-3 契约 §7 修订：git di 排序序 + side-chat 显示；详情/mcp 不实施）', () => {
    const html = renderToStaticMarkup(
      <OriaCoreSidePanelAddMenu
        language="zh"
        items={items}
        suggested={[]}
        emptyMessage=""
        onSelect={() => undefined}
        onOpenSuggested={() => undefined}
      />
    );
    expect(html).toContain('role="menu"');
    expect(html).toContain('data-oria-core-workspace-add-item="changes"');
    expect(html).toContain('data-oria-core-workspace-add-item="terminal"');
    expect(html).toContain('data-oria-core-workspace-add-item="preview"');
    expect(html).toContain('data-oria-core-workspace-add-item="files"');
    expect(html).toContain('data-oria-core-workspace-add-item="browser"');
    expect(html).not.toContain('data-oria-core-workspace-add-item="side-chat"');
    const order = [
      html.indexOf('data-oria-core-workspace-add-item="files"'),
      html.indexOf('data-oria-core-workspace-add-item="changes"'),
      html.indexOf('data-oria-core-workspace-add-item="terminal"'),
      html.indexOf('data-oria-core-workspace-add-item="browser"'),
      html.indexOf('data-oria-core-workspace-add-item="preview"'),
    ];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).toContain('变更');
    expect(html).toContain('预览');
    expect(html).toContain('终端');
    expect(html).toContain('浏览器');
    expect(html).toContain('文件');
    expect(html).not.toContain('侧边聊天');
    expect(html).not.toContain('详情');
  });

  it('菜单快捷键 = B.Item 纯文本 span（非 kbd，§7.8 字号 12px=NC text-sm）；页面行才用 kbd 芯片（契约 §7.2/§7.6.4）', () => {
    const html = renderToStaticMarkup(
      <OriaCoreSidePanelAddMenu
        language="zh"
        items={items}
        suggested={[]}
        emptyMessage=""
        onSelect={() => undefined}
        onOpenSuggested={() => undefined}
      />
    );
    expect(html).toContain(
      'ms-auto shrink-0 whitespace-nowrap ps-2 text-right text-sm text-text-400'
    );
    for (const label of ['⌃⇧G', '⌃`', '⌘T', '⌘P']) {
      expect(html).toContain(label);
    }
    expect(html).not.toContain('<kbd');
  });

  it('推荐节：分割线 + 推荐 + 建议条目（thread.sidePanel.newTab.suggested.heading）', () => {
    const html = renderToStaticMarkup(
      <OriaCoreSidePanelAddMenu
        language="zh"
        items={items}
        suggested={[{ id: 'a1', title: '分析看板' }]}
        emptyMessage=""
        onSelect={() => undefined}
        onOpenSuggested={() => undefined}
      />
    );
    expect(html).toContain('推荐');
    expect(html).toContain('data-oria-core-workspace-add-suggested="a1"');
    expect(html).toContain('分析看板');
    expect(html).toContain('border-t border-border-subtle');
  });

  it('空洞：thread.sidePanel.newTab.empty 逐个转录（zh/en）', () => {
    const zh = renderToStaticMarkup(
      <OriaCoreSidePanelAddMenu
        language="zh"
        items={[]}
        suggested={[]}
        emptyMessage="此聊天没有可用标签页"
        onSelect={() => undefined}
        onOpenSuggested={() => undefined}
      />
    );
    expect(zh).toContain('此聊天没有可用标签页');
    const en = renderToStaticMarkup(
      <OriaCoreSidePanelAddMenu
        language="en"
        items={[]}
        suggested={[]}
        emptyMessage="No tabs are available for this chat"
        onSelect={() => undefined}
        onOpenSuggested={() => undefined}
      />
    );
    expect(en).toContain('No tabs are available for this chat');
  });
});

describe('right-sidebar b1 契约 · 空态新标签页（Bi/Hi 镜像）', () => {
  it('0-tab 激活：面板内容 = 动作列表页（搜索框与紧凑动作行）', () => {
    const html = renderToStaticMarkup(
      <OriaCoreDesktopWorkspace {...desktopWorkspaceProps([], null)} />
    );
    expect(html).toContain('data-oria-core-new-tab-page');
    expect(html).toContain('h-9 w-full rounded-full border');
    expect(html).toContain(
      'mx-auto flex w-full max-w-[520px] flex-col gap-4 bg-transparent px-5 py-4'
    );
    expect(html).toContain('h-8 w-full items-center gap-2.5 rounded-lg bg-transparent');
    expect(html).toContain('data-oria-core-new-tab-action="files"');
  });

  it('页面动作标题 R1 逐字（文件/审查/浏览器/终端）', () => {
    const html = renderToStaticMarkup(
      <NewTabPage
        language="zh"
        items={items}
        suggested={[]}
        emptyMessage="此聊天没有可用标签页"
        onSelect={() => undefined}
        onOpenSuggested={() => undefined}
      />
    );
    expect(html).toContain('>文件</span>');
    expect(html).toContain('>预览</span>');
    expect(html).toContain('>变更</span>');
    expect(html).toContain('>浏览器</span>');
    expect(html).toContain('>终端</span>');
  });

  it('推荐节 + 空消息（suggested.heading / newTab.empty）', () => {
    const withSuggested = renderToStaticMarkup(
      <NewTabPage
        language="zh"
        items={items}
        suggested={[{ id: 'a1', title: '分析看板' }]}
        emptyMessage="此聊天没有可用标签页"
        onSelect={() => undefined}
        onOpenSuggested={() => undefined}
      />
    );
    expect(withSuggested).toContain('推荐');
    expect(withSuggested).toContain('data-oria-core-new-tab-suggested="a1"');
    const empty = renderToStaticMarkup(
      <NewTabPage
        language="en"
        items={[]}
        suggested={[]}
        emptyMessage="No tabs are available for this chat"
        onSelect={() => undefined}
        onOpenSuggested={() => undefined}
      />
    );
    expect(empty).toContain('px-2.5 text-sm text-text-400');
    expect(empty).toContain('No tabs are available for this chat');
  });
});

describe('right-sidebar b1 契约 · ensureOriaCoreEmptyPreviewTab（+「浏览器」）', () => {
  function panelState(tabs: OriaCoreWorkspaceTab[]): OriaCoreWorkspacePanelState {
    return { isOpen: true, activeTabId: tabs[0].id, tabs, homeState: { isOpen: false } };
  }

  it('空态 → 追加 preview tab 并激活（id 固定 preview）', () => {
    const next = ensureOriaCoreEmptyPreviewTab(createOriaCoreWorkspacePanelState());
    const preview = next.tabs.find((tab) => tab.id === 'preview');
    expect(preview?.kind).toBe('preview');
    expect(next.activeTabId).toBe('preview');
  });

  it('幂等：已存在 preview tab 不重复追加', () => {
    const first = ensureOriaCoreEmptyPreviewTab(createOriaCoreWorkspacePanelState());
    const second = ensureOriaCoreEmptyPreviewTab(first);
    expect(second).toStrictEqual(first);
    expect(second.tabs.filter((tab) => tab.kind === 'preview')).toHaveLength(1);
  });

  it('与 payload preview（url:…）共存：独立空 tab', () => {
    const base = panelState([
      {
        id: 'url:http://example.com',
        kind: 'preview',
        title: 'Preview',
        source: 'manual',
        closable: true,
        createdAt: 0,
        updatedAt: 0,
      },
    ]);
    const next = ensureOriaCoreEmptyPreviewTab(base);
    expect(next.tabs.filter((tab) => tab.kind === 'preview')).toHaveLength(2);
    expect(next.activeTabId).toBe('preview');
  });
});

describe('right-sidebar b1 契约 · 静态断言（契约 §1-3 逐字落点）', () => {
  const strip = readFileSync(
    'src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip.tsx',
    'utf8'
  );
  const shell = readOriaCoreSource('src/modules/oria-shell/components/OriaCoreChatShell.tsx');

  it('i18n 逐字：thread.sidePanel.openTab / toggle / subagents 标题修正', () => {
    expect(strip).toContain("addTab: '打开侧边面板标签页'");
    expect(strip).toContain("addTab: 'Open side panel tab'");
    expect(strip).toContain("subagents: '子智能体'");
    expect(shell).toContain("zh: '显示/隐藏侧边面板'");
    expect(shell).toContain("en: 'Toggle side panel'");
  });

  it('uses the shared 32px topbar treatment and a 16px PanelRight glyph', () => {
    expect(shell).toContain('aria-pressed={isRightPanelOpen}');
    expect(shell).toContain('<PanelRight size={16} aria-hidden="true" />');
    expect(shell).toContain('flex h-8 w-8 items-center justify-center rounded-[10px]');
  });

  it('+ 按钮简化：inline flex button（非 sticky/insetInlineEnd 包装）', () => {
    expect(strip).toContain('data-oria-core-workspace-add-tab');
    expect(strip).toContain(
      'no-drag flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors'
    );
    // 简化版无 sticky/scrollPaddingInlineEnd（insetInlineEnd 仅存于注释引用旧行为）
    expect(strip).not.toContain('scrollPaddingInlineEnd');
  });
});
