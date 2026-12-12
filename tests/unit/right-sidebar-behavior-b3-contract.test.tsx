import { readFileSync } from 'node:fs';
import { readOriaCoreSource } from '../helpers/oria-core-source';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ClipboardList,
  Server,
  Eye,
  Folder,
  Globe,
  ListChecks,
  TerminalSquare,
} from 'lucide-react';
import {
  NewTabPage,
  sidePanelAddCopy,
  sidePanelAddItems,
} from '../../src/modules/oria-shell/components/NewTabPage';
import { OriaCoreSidePanelAddMenu } from '../../src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip';
import { OriaCoreDesktopWorkspace } from '../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace';
import {
  createOriaCoreWorkspacePanelState,
  type OriaCoreWorkspaceTab,
} from '../../src/modules/oria-shell/model/oria-core-workspace-topology';
import type { OriaCoreDesktopWorkspaceSessionState } from '../../src/modules/oria-shell/model/desktop-workspace-state';
import { ACTION_IDS, getAction } from '../../src/shared/keybindings/registry';

describe('right-sidebar b3（Round 5）契约 · + 菜单逐项对齐（sidePanelAddItems 动作清单）', () => {
  it('W1 动作序：文件→变更→终端→浏览器→预览→计划→SSH', () => {
    expect(sidePanelAddItems('zh').map((item) => item.kind)).toEqual([
      'files',
      'changes',
      'terminal',
      'browser',
      'preview',
      'plan',
      'ssh',
    ]);
  });

  it('文案 R1 逐字（thread.sidePanel.openReviewTab / newTab.terminal.title / openBrowserTab / openFile / openSideChat）', () => {
    expect(sidePanelAddCopy.zh).toEqual({
      changes: '变更',
      terminal: '终端',
      preview: '预览',
      browser: '浏览器',
      files: '文件',
      sideChat: '侧边聊天',
      plan: '计划',
      ssh: 'SSH 远程',
    });
    expect(sidePanelAddCopy.en).toEqual({
      changes: 'Changes',
      terminal: 'Terminal',
      preview: 'Preview',
      browser: 'Browser',
      files: 'Files',
      sideChat: 'Side chat',
      plan: 'Plan',
      ssh: 'SSH Remote',
    });
  });

  it('图标集（用户报告）：审查=列表类 / 终端=终端 / 浏览器=地球 / 文件=文件夹 / 计划=清单 / SSH=服务器', () => {
    const items = sidePanelAddItems('zh');
    expect(items.map((item) => item.icon)).toEqual([
      Folder,
      ListChecks,
      TerminalSquare,
      Globe,
      Eye,
      ClipboardList,
      Server,
    ]);
  });

  it('快捷键 label（契约 §7.4 键映射表，bundle defaultKeybindings 真相表）：⌃⇧G / ⌃` / ⌘T / ⌘P / ⌥⌘S', () => {
    expect(sidePanelAddItems('zh').map((item) => item.shortcut)).toEqual([
      '⌘P',
      '⌃⇧G',
      '⌃`',
      '⌘T',
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe('right-sidebar b3 契约 · 菜单形态（xTi menu + DTi panel 落点）与选中态', () => {
  const items = sidePanelAddItems('zh');

  function menuHtml(selectedKind?: Parameters<typeof OriaCoreSidePanelAddMenu>[0]['selectedKind']) {
    return renderToStaticMarkup(
      <OriaCoreSidePanelAddMenu
        language="zh"
        items={items}
        suggested={[]}
        emptyMessage=""
        selectedKind={selectedKind}
        onSelect={() => undefined}
        onOpenSuggested={() => undefined}
      />
    );
  }

  it('容器：w-[280px]（contentWidth:panel → DTi panel）+ rounded-xl + m-px + select-none', () => {
    const html = menuHtml();
    expect(html).toContain('w-[280px]');
    expect(html).toContain('rounded-xl');
    expect(html).toContain('m-px');
    expect(html).toContain('select-none');
    expect(html).toContain('surface-floating');
    /* B3：菜单阴影 = Codex shadow-application-menu（0 4px 12px #0000006b，--shadow-menu），
       替代原 shadow-popover（0 16px 38px 24%）。 */
    expect(html).toContain('shadow-menu');
  });

  it('条目类（B.Menu yI 逐字当量）：gap-1.5 / rounded-lg / px-2 / py-[5px] / 字号 §7.8 精确 13px + leading 18.57px；图标 opacity-75→hover:opacity-100', () => {
    const html = menuHtml();
    expect(html).toContain(
      'gap-1.5 rounded-lg px-2 py-[5px] text-left text-[13px] leading-[18.57px]'
    );
    expect(html).toContain('opacity-75');
    expect(html).toContain('group-hover:opacity-100');
  });

  it('选中态（契约 §7.5.1 用户报告）：当前面板 kind 项 → bg-control 深色高亮底，唯一', () => {
    const html = menuHtml('files');
    expect(html).toContain('data-oria-core-workspace-add-selected="true"');
    expect(html.match(/data-oria-core-workspace-add-selected/g)).toHaveLength(1);
    const selectedIndex = html.indexOf('data-oria-core-workspace-add-selected="true"');
    expect(html.slice(selectedIndex - 120, selectedIndex + 200)).toContain('bg-control');
  });

  it('无匹配 kind：无选中态（selectedKind 缺省）', () => {
    const html = menuHtml();
    expect(html).not.toContain('data-oria-core-workspace-add-selected');
  });

  it('菜单快捷键 = 纯文本 span（B.Item 直渲，非 kbd）；字号 §7.8: Codex electron text-xs=12px = NC text-sm 值同', () => {
    const html = menuHtml();
    expect(html).toContain(
      'ms-auto shrink-0 whitespace-nowrap ps-2 text-right text-sm text-text-400'
    );
    expect(html).not.toContain('<kbd');
  });
});

describe('right-sidebar b3 契约 · 空态页动作行（状态和计数）', () => {
  const items = sidePanelAddItems('zh');

  it('可渲染全 7 项，不重复菜单快捷键，显示实时状态和计数', () => {
    const html = renderToStaticMarkup(
      <NewTabPage
        language="zh"
        items={items}
        launcherMeta={{
          changes: { badge: '42' },
          terminal: { status: { tone: 'success', label: 'Running' } },
        }}
        suggested={[]}
        emptyMessage=""
        onSelect={() => undefined}
        onOpenSuggested={() => undefined}
      />
    );
    expect(html).toContain('data-oria-core-new-tab-action="changes"');
    expect(html).toContain('data-oria-core-new-tab-action="browser"');
    expect(html).not.toContain('data-oria-core-new-tab-action="side-chat"');
    expect(html.match(/data-oria-core-new-tab-action=/g)).toHaveLength(7);
    expect(html).not.toContain('<kbd');
    expect(html).toContain('data-oria-core-new-tab-status="terminal"');
    expect(html).toContain('title="Running"');
    expect(html).toContain('data-oria-core-new-tab-badge="changes"');
    expect(html).toContain('>42</span>');
  });
});

describe('right-sidebar b3 契约 · 桌面面板（0-tab 空态 = 空态页全 5 项）', () => {
  const desktopState: OriaCoreDesktopWorkspaceSessionState = {
    activeView: 'preview',
    previewTabs: [],
    activePreviewId: null,
    agentTerminals: [],
    activeTerminalId: null,
  };

  it('0-tab：空态页提供五个首级入口，含侧边提问', () => {
    const html = renderToStaticMarkup(
      <OriaCoreDesktopWorkspace
        sessionId="b3-contract-session"
        cwd={null}
        language="zh"
        state={desktopState}
        tabs={createOriaCoreWorkspacePanelState().tabs as readonly OriaCoreWorkspaceTab[]}
        activeTabId={null}
        width={600}
        minWidth={320}
        maxWidth={600}
        closeThreshold={200}
        isFullWidth={false}
        onToggleFullWidth={() => undefined}
        onWidthChange={() => undefined}
        onRequestClose={() => undefined}
        onActivateTab={() => undefined}
        onCloseTab={() => undefined}
        onSelectTerminal={() => undefined}
        onCloseTerminal={() => undefined}
        onOpenPreview={async () => undefined}
        workspaceAvailable
        workspaceReady
        workspaceVisible
      />
    );
    expect(html).toContain('data-oria-core-new-tab-action="changes"');
    expect(html).toContain('data-oria-core-new-tab-action="browser"');
    expect(html).toContain('浏览器');
    expect(html).toContain('data-oria-core-new-tab-action="side-chat"');
    expect(html).toContain('侧边提问');
    expect(html.match(/data-oria-core-new-tab-action=/g)).toHaveLength(5);
  });
});

describe('right-sidebar b3 契约 · 静态断言（OriaCoreChatShell / TabStrip / 快捷键钩子逐字落点）', () => {
  const shell = readOriaCoreSource('src/modules/oria-shell/components/OriaCoreChatShell.tsx');
  const strip = readFileSync(
    'src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip.tsx',
    'utf8'
  );
  const page = readFileSync('src/modules/oria-shell/components/NewTabPage.tsx', 'utf8');
  const hook = readFileSync('src/modules/chat-shell/hooks/useKeyboardShortcuts.ts', 'utf8');

  it('tab 图标与菜单动作图标同源：files=Folder / changes=ListChecks / preview=Globe', () => {
    expect(strip).toMatch(
      /files: Folder,\s*changes: ListChecks,\s*terminal: TerminalSquare,\s*ssh: Server,\s*preview: Globe,\s*plan: ClipboardList,/
    );
  });

  it('openSidePanelTab：side-chat 已实施（desktopEnsureSideChatTab 委托，非 console.info 占位）', () => {
    const start = shell.indexOf("(kind: OriaCoreSidePanelAddKind | 'ssh') => {");
    expect(start).toBeGreaterThan(-1);
    const region = shell.slice(start, start + 1800);
    expect(region).toContain("} else if (kind === 'side-chat') {");
    expect(region).toContain('desktopEnsureSideChatTab();');
    expect(region).not.toContain('side-chat 面板为行为缺口');
    expect(region).not.toContain('console.info(');
    expect(region).toContain('desktopEnsurePreviewTab();');
    expect(region).toContain('desktopEnsureFilePreviewTab();');
    expect(region).toContain("ensureOriaCoreWorkspaceSingletonTab(state, { kind: 'plan' })");
    expect(region).toContain("ensureOriaCoreWorkspaceSingletonTab(state, { kind: 'ssh' })");
    expect(region).toContain("desktopSelectView('files');");
    expect(region).toContain("desktopSelectView('changes');");
    expect(region).toContain("desktopSelectView('terminal');");
    // digest/subagents 已移除（右侧边栏不再作为标签页）
    expect(region).not.toContain("} else if (kind === 'digest') {");
    expect(region).not.toContain('desktopEnsureDigestTab();');
    expect(shell).not.toContain("(kind: OriaCoreSidePanelAddKind | 'digest') => {");
  });

  it('快捷键组经中央 registry 解析，shell 只声明 action 到 handler 的绑定', () => {
    const start = shell.indexOf('useActionShortcuts(');
    expect(start).toBeGreaterThan(-1);
    const region = shell.slice(start, start + 2200);
    const expectedBindings = new Map([
      [ACTION_IDS.TOGGLE_SIDE_PANEL, { key: 'b', ctrl: true, alt: true }],
      [ACTION_IDS.OPEN_REVIEW_TAB, { key: 'g', ctrl: true, shift: true }],
      [ACTION_IDS.OPEN_TERMINAL_TAB, { key: '`', ctrl: true }],
      [ACTION_IDS.OPEN_BROWSER_TAB, { key: 't', ctrl: true }],
      [ACTION_IDS.OPEN_FILES_TAB, { key: 'p', ctrl: true }],
      [ACTION_IDS.OPEN_SIDE_CHAT, { key: 's', ctrl: true, alt: true }],
    ]);

    for (const [actionId, binding] of expectedBindings) {
      expect(region).toContain(`actionId: '${actionId}'`);
      expect(getAction(actionId).defaultBinding).toEqual(binding);
    }

    expect(region).toContain('handler: () => handleToggleWorkspace()');
    expect(region).toContain("openSidePanelTab('changes')");
    expect(region).toContain("openSidePanelTab('terminal')");
    expect(region).toContain("openSidePanelTab('browser')");
    expect(region).toContain("openSidePanelTab('files')");
    expect(region).toContain("openSidePanelTab('side-chat')");
  });

  it('openNewTab 委托 openSidePanelTab（单入口）', () => {
    expect(shell).toMatch(
      /const openNewTab = \(kind: OriaCoreSidePanelAddKind\) => \{\s*openSidePanelTab\(kind\);\s*\};/
    );
  });

  it('useKeyboardShortcuts 支持 alt 组合（batch-3 扩展；matchAlt 参与判定）', () => {
    expect(hook).toContain('alt?: boolean');
    expect(hook).toContain('const matchAlt = shortcut.alt ? event.altKey : !event.altKey;');
    expect(hook).toContain('if (!matchCtrlOrMeta || !matchShift || !matchAlt) continue;');
    expect(hook).toContain('if (!matchKey) continue;');
  });

  it('空态页动作源：shortcut 字段 + 侧边提问快捷键', () => {
    expect(page).toContain('shortcut?: string;');
    expect(page).toContain("shortcut: '⌥⌘S'");
  });
});
