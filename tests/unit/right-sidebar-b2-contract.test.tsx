import { readFileSync } from 'node:fs';
import { readOriaCoreSource } from '../helpers/oria-core-source';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OriaCoreDesktopWorkspace } from '../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace';
import { OriaCoreWorkspaceTabStrip } from '../../src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip';
import type { OriaCoreDesktopWorkspaceSessionState } from '../../src/modules/oria-shell/model/desktop-workspace-state';
import type { OriaCoreWorkspaceTab } from '../../src/modules/oria-shell/model/oria-core-workspace-topology';

function matches(source: string, re: RegExp): RegExpMatchArray[] {
  return source.match(re) ?? [];
}

const chatTabs: OriaCoreWorkspaceTab[] = [
  {
    id: 'files',
    kind: 'files',
    title: 'Files',
    source: 'manual',
    closable: true,
    createdAt: 0,
    updatedAt: 0,
  },
];

const desktopState: OriaCoreDesktopWorkspaceSessionState = {
  activeView: 'preview',
  previewTabs: [],
  activePreviewId: null,
  agentTerminals: [],
  activeTerminalId: null,
};

function desktopWorkspaceProps(isFullWidth: boolean) {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    sessionId: 'b2-contract-session',
    cwd: null,
    language: 'zh' as const,
    state: desktopState,
    tabs: chatTabs as readonly OriaCoreWorkspaceTab[],
    activeTabId: chatTabs[0].id,
    width: 600,
    minWidth: 320,
    maxWidth: 600,
    closeThreshold: 200,
    isFullWidth,
    onToggleFullWidth: noop,
    onWidthChange: noop,
    onRequestClose: noop,
    onActivateTab: noop,
    onCloseTab: noop,
    onSelectTerminal: noop,
    onCloseTerminal: noop,
    onOpenPreview: asyncNoop,
    workspaceAvailable: true,
    workspaceReady: true,
    workspaceVisible: true,
  };
}

function stripProps(language: 'zh' | 'en' = 'zh') {
  const noop = () => {};
  return {
    language,
    tabs: chatTabs,
    activeTabId: chatTabs[0].id,
    onActivateTab: noop,
    onCloseTab: noop,
  };
}

const shellSource = readOriaCoreSource('src/modules/oria-shell/components/OriaCoreChatShell.tsx');
const stripSource = readFileSync(
  resolve(process.cwd(), 'src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip.tsx'),
  'utf8'
);
const headerSource = readFileSync(
  resolve(process.cwd(), 'src/widgets/codex-shell/ui/CodexHeader.tsx'),
  'utf8'
);

describe('right-sidebar b2 契约 · 全宽切换（用户 2026-08-25 裁示：窗口行右簇、贴面板开关左侧）', () => {
  it('shell 注册 right 槽动作：order 290（位于面板开关 300 左侧）、slotPosition right', () => {
    expect(shellSource).toContain("actionId: 'thread-right-panel-full-width-toggle'");
    expect(shellSource).toContain('order: 290,');
    expect(shellSource).toContain("slotPosition: 'right',");
    expect(shellSource).toContain('data-oria-core-right-panel-full-width-toggle');
  });

  it('R1 文案逐字：展开面板/恢复面板宽度 + en Expand/Restore（codex.rightPanel.*）', () => {
    expect(shellSource).toContain("expand: '展开面板', restore: '恢复面板宽度'");
    expect(shellSource).toContain("expand: 'Expand panel', restore: 'Restore panel width'");
  });

  it('tab 条不再含全宽按钮（已迁移窗口行），标签条约束保持', () => {
    expect(stripSource).not.toContain('data-oria-core-right-panel-full-width-toggle');
    expect(stripSource).not.toContain('Maximize2');
    expect(stripSource).not.toContain('onToggleFullWidth');
    expect(stripSource).not.toContain('isFullWidth');
    const html = renderToStaticMarkup(<OriaCoreWorkspaceTabStrip {...stripProps()} />);
    expect(html).toContain('isolate');
    expect(html).toContain('contain:layout_paint');
    expect(html).toContain('h-toolbar');
    // 2026-08-25 tab strip 简化（chip 增加 min/max-w + rounded-[7px] + overflow-hidden）
    expect(html).toContain('flex h-7 min-w-[90px] max-w-[160px] shrink-0 select-none items-center');
    expect(html).toContain('rounded-[7px] bg-surface');
    expect(html).not.toContain('flex-1 border');
  });

  it('Header 槽位分派：center 动作（摘要）与 right 动作（全宽/面板开关）分离渲染', () => {
    // 中心段 end 组（ms-auto）随主区收展缩进；right 槽按钮贴窗口最右（用户 2026-08-25 裁示）。
    expect(headerSource).toContain('data-thread-header-center-actions');
    expect(headerSource).toContain('ms-auto flex shrink-0 items-center gap-1');
    expect(headerSource).toContain('const centerHeaderActions');
    expect(headerSource).toContain("action.slotPosition === 'right'");
    expect(headerSource).toContain('rightHeaderActions');
  });
});

describe('right-sidebar b2 契约 · OriaCoreDesktopWorkspace 全宽三件套（$6a !S &&）', () => {
  it('全宽态：border-l / resize 手柄 / 头发线全部隐藏，width:100%', () => {
    const html = renderToStaticMarkup(
      <OriaCoreDesktopWorkspace {...desktopWorkspaceProps(true)} />
    );
    expect(html).toContain('data-oria-core-right-panel-full-width="true"');
    expect(html).toContain('w-full');
    expect(html).toContain('z-[41]');
    expect(html).not.toContain('border-l border-border-default');
    expect(html).not.toContain('data-workspace-resize-handle');
    expect(html).not.toContain('w-px shadow-workspace');
  });

  it('窄态：占满画布并保留 resize 手柄', () => {
    const html = renderToStaticMarkup(
      <OriaCoreDesktopWorkspace {...desktopWorkspaceProps(false)} />
    );
    expect(html).toContain('w-full');
    expect(html).not.toContain('border-l border-border-default');
    expect(html).toContain('data-workspace-resize-handle');
    expect(html).not.toContain('w-px shadow-workspace');
    expect(html).not.toContain('data-oria-core-right-panel-full-width="true"');
  });
});

describe('right-sidebar b2 契约 · 静态断言（§1-3）', () => {
  const css = readFileSync('src/index.css', 'utf8');
  const config = readFileSync('tailwind.config.mjs', 'utf8');
  const primitives = readFileSync('src/widgets/codex-shell/ui/SummaryPanelPrimitives.tsx', 'utf8');

  it('--height-toolbar: 46px 三处定义（light / dark / dark-auto）+ tailwind 接线', () => {
    expect(matches(css, /--height-toolbar: 46px;/g)).toHaveLength(3);
    expect(config).toMatch(/height: \{\s*toolbar: 'var\(--height-toolbar\)'/s);
    expect(config).toMatch(/padding: \{\s*toolbar: 'var\(--height-toolbar\)'/s);
  });

  it('uses shared toolbar heights instead of fixed 46px layout offsets', () => {
    const files = [
      'src/widgets/codex-shell/ui/CodexHeader.tsx',
      'src/widgets/codex-shell/ui/WorkspaceTabStrip.tsx',
      'src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip.tsx',
      'src/widgets/side-chat/ui/SideChatPanel.tsx',
      'src/modules/oria-shell/components/OriaCoreChatShell.tsx',
      'src/widgets/codex-shell/ui/CodexSidebar.tsx',
    ];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).not.toMatch(/\[46px\]/);
    }
    expect(readFileSync('src/widgets/codex-shell/ui/WorkspaceTabStrip.tsx', 'utf8')).toContain(
      'h-toolbar pr-[48px]'
    );
    expect(readOriaCoreSource('src/modules/oria-shell/components/OriaCoreChatShell.tsx')).toContain(
      "marginTop: isMac ? undefined : 'var(--height-toolbar)'"
    );
  });

  it('i18n 逐字：展开面板 / 恢复面板宽度 / Expand panel / Restore panel width（窗口行动作侧）', () => {
    const shell = readOriaCoreSource('src/modules/oria-shell/components/OriaCoreChatShell.tsx');
    expect(shell).toContain("expand: '展开面板', restore: '恢复面板宽度'");
    expect(shell).toContain("expand: 'Expand panel', restore: 'Restore panel width'");
  });

  it('SummaryPanelPrimitives 分割线：border-default 档（暗 7.8% ≈ Codex 8%）', () => {
    expect(primitives).toContain('after:bg-border-default');
    expect(primitives).not.toContain('after:bg-border-subtle');
  });
});

describe('right-sidebar b2 契约 · 勘误批 2026-08-25（对角按钮折叠态隐藏 + tab 条提升头行齐平 Top Bar）', () => {
  it('Fix 1：全宽切换仅展开态注册——def 级剔除（render-null 会留 0x0 包裹 span 参与 flex gap → 摘要右 12px 洞）', () => {
    const start = shellSource.indexOf("actionId: 'thread-right-panel-full-width-toggle'");
    expect(start).toBeGreaterThan(-1);
    const region = shellSource.slice(start - 120, start + 60);
    expect(region).toContain('...(isRightPanelOpen');
    expect(shellSource).not.toContain('if (!isRightPanelOpen) return null;');
  });

  it('Fix 2：strip 增 window 形态——保留 tablist/layout_paint，无 aside 面板皮肤（border-b / pl-2 pr-[48px]）', () => {
    expect(stripSource).toContain("variant?: 'panel' | 'window'");
    expect(stripSource).toContain("variant = 'panel'");
    const html = renderToStaticMarkup(
      <OriaCoreWorkspaceTabStrip {...stripProps()} variant="window" showAddButton />
    );
    expect(html).toContain('data-oria-core-workspace-tab-strip-controller="right"');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('flex h-toolbar min-w-0 flex-1 items-center');
    expect(html).toContain('[contain:layout_paint]');
    expect(html).not.toContain('border-b border-border-subtle');
    expect(html).not.toContain('pl-2 pr-[48px]');
  });

  it('Fix 2：add 菜单开合集中 useOriaCoreWorkspaceAddMenu；window 形态菜单 fixed 锚（按钮实测 rect）', () => {
    expect(stripSource).toContain('export function useOriaCoreWorkspaceAddMenu()');
    expect(stripSource).toContain('anchor={menuAnchor}');
    expect(stripSource).toContain('createPortal(');
  });

  it('Fix 2：头行右槽接线——CodexHeader 右槽首子 self-stretch + rightSurfaceTabs 渲染条件 + Layer 透传', () => {
    expect(headerSource).toContain('rightSurfaceTabs');
    expect(headerSource).toContain('self-stretch');
    expect(headerSource).toContain('rightSurfaceTabs &&');
    const layer = readFileSync(
      'src/modules/chat-shell/components/ChatShellHeaderLayer.tsx',
      'utf8'
    );
    expect(layer).toContain('rightSurfaceTabs');
  });

  it('Fix 2：shell 接线——mac header 形态 / 非 mac panell 形态，stripPlacement 同步 aside', () => {
    expect(shellSource).toContain('variant="window"');
    expect(shellSource).toContain(
      'rightSurfaceTabs={isMac && !isRightPanelFullWidth ? headerWorkspaceTabStrip : undefined}'
    );
    expect(shellSource).toContain('leftSurfaceTabs={isMac ? headerWorkspaceTabStrip : undefined}');
    expect(shellSource).toContain("stripPlacement={isMac ? 'header' : 'panel'}");
  });
});

describe('right-sidebar b2 契约 · 批2（全宽态头行重构：对角 R1 图标 + 左格 tab 条 + 主头段消失）', () => {
  const glyphSource = readFileSync(
    resolve(process.cwd(), 'src/widgets/codex-shell/ui/CodexSidePanelFullWidthGlyphs.tsx'),
    'utf8'
  );

  it('R1 图标逐字：展开=Codex gna（20x20 viewBox 单 path）/ 全宽=Codex m0a（16x16 双 path）；无 rotate-180', () => {
    expect(glyphSource).toContain('镜像自 Codex v26.818.41509');
    expect(glyphSource).toContain('viewBox="0 0 20 20"');
    expect(glyphSource).toContain('viewBox="0 0 16 16"');
    expect(glyphSource).toContain('M4.33496 11C4.33496 10.6327 4.63273 10.335 5 10.335');
    expect(glyphSource).toContain('M6.1664 8.80845C6.7325 8.80845 7.1918 9.26774 7.1918 9.83384');
    expect(glyphSource).toContain(
      'M13.2943 1.96274C13.4989 1.75743 13.8311 1.75731 14.0365 1.96177'
    );
    expect(glyphSource).not.toContain('className="rotate-180"');
  });

  it('uses 16px Lucide expand and restore icons in a 32px chrome button', () => {
    expect(shellSource).toContain('<Maximize2 size={16} aria-hidden="true" />');
    expect(shellSource).toContain('<Minimize2 size={16} aria-hidden="true" />');
    expect(shellSource).toContain('flex h-8 w-8 items-center justify-center rounded-[10px]');
  });

  it('全宽态：头行左格渲染 leftSurfaceTabs；右槽 tab 条门控 !isRightPanelFullWidth（两态互斥）', () => {
    expect(headerSource).toContain('{isRightPanelFullWidth ? (');
    expect(headerSource).toContain('leftSurfaceTabs');
    expect(headerSource).toContain('!isRightPanelFullWidth');
    const layer = readFileSync(
      'src/modules/chat-shell/components/ChatShellHeaderLayer.tsx',
      'utf8'
    );
    expect(layer).toContain('leftSurfaceTabs');
    expect(layer).toContain('isRightPanelFullWidth');
  });

  it('全宽态左格 paddingLeft：侧栏开 → 0（strip 齐侧栏右缘，Codex f spacer 当量）', () => {
    expect(headerSource).toContain("? '0px'");
  });
});
