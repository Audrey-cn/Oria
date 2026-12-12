import { describe, expect, it } from 'vitest';
import { readOriaCoreSource as readSource } from '../helpers/oria-core-source';

import {
  createBrowserEvidenceChip,
  withBrowserEvidenceNote,
  type BrowserEvidenceComposerItem,
} from '../../src/modules/chat-shell';

// barrel 公共入口加载整个 chat-shell 模块图；useDatabase 模块顶层读 window，node 环境需 mock。
vi.mock('../../src/hooks/useDatabase', () => ({
  useDatabase: () => ({ data: null, isLoading: false, error: null, refresh: () => {} }),
}));

/**
 * 浏览器证据 → 对话输入区 chip 回路（R1/R3 混合锚定，2026-08-27）。
 *
 * 链路（自下而上）：
 *   useOriaCoreAnnotation.saveAnnotation / useOriaCoreBrowserEvidence 各 handler
 *     → onBrowserEvidence(summary)（OriaCoreBrowserTab 透传）
 *     → OriaCoreDesktopWorkspace 透传
 *     → OriaCoreChatShell.addOriaCoreBrowserEvidence → chip 入列（≤6、最新在前）
 *     → InputArea contextChips + onRemove/onUpdate。
 *
 * 复用对账：chip 工厂/注记工具 = R1 逐字复用 chat-shell ChatShell.utils；
 * 状态收口 hermes 壳内 = R3 镜像 useComposerBridge 片段（差异：无 ownerSessionId
 * 守卫——右栏按 session key 重挂载消化迟到回调；会话切换 useEffect 清空）。
 */

const shellPath = 'src/modules/oria-shell/components/OriaCoreChatShell.tsx';
const workspacePath = 'src/modules/oria-shell/components/OriaCoreDesktopWorkspace.tsx';
const browserTabPath = 'src/modules/oria-shell/components/OriaCoreBrowserTab.tsx';

describe('浏览器证据 chip 回路 · 接线契约', () => {
  it('OriaCoreChatShell 收口 chip 状态并复用 chat-shell 工厂', () => {
    const shell = readSource(shellPath);
    expect(shell).toContain('createBrowserEvidenceChip'); // 经 chat-shell 公共入口导入
    expect(shell).toContain('setBrowserEvidenceChips((current) =>');
    // ≤6 条、最新在前（legacy addBrowserEvidence 同款截断）
    expect(shell).toContain('.slice(0, 6)');
    // 会话切换清空
    expect(shell).toContain('}, [projection.activeSessionId]);');
  });

  it('InputArea 的 contextChips 数组并入证据芯片并接通移除/更新回调', () => {
    const shell = readSource(shellPath);
    expect(shell).toContain('...browserEvidenceChips,');
    expect(shell).toContain('onRemoveContextChip={removeOriaCoreBrowserEvidenceChip}');
    expect(shell).toContain('onUpdateContextChip={updateOriaCoreBrowserEvidenceChip}');
  });

  it('OriaCoreDesktopWorkspace 不再吞掉 onBrowserEvidence 并转发给 browser tab', () => {
    const workspace = readSource(workspacePath);
    expect(workspace).toContain('onBrowserEvidence,\n}: OriaCoreDesktopWorkspaceProps) {');
    expect(workspace).toContain('onBrowserEvidence={onBrowserEvidence}');
    // 吞掉标记必须已移除
    expect(workspace).not.toContain('_onBrowserEvidence');
    // 命名冲突守卫：转发行必须只出现一次（OriaCoreBrowserTab 挂载点）
    expect(workspace.split('onBrowserEvidence={onBrowserEvidence}').length - 1).toBe(1);
    expect(workspace).not.toContain('addBrowserEvidence'); // 避免误接 legacy bridge
  });
});

describe('浏览器证据 chip 回路 · 终点接线', () => {
  it('OriaCoreBrowserTab 向两个 hook 同时传递 onBrowserEvidence', () => {
    const tab = readSource(browserTabPath);
    expect(tab).toContain(
      'onBrowserEvidence?(summary: string, attachmentPaths?: string[], thumbnailUrl?: string): void;'
    );
    // 注释 hook 与 evidence hook 各一处传参
    expect(tab.split('onBrowserEvidence,').length - 1).toBeGreaterThanOrEqual(2);
  });

  it('评论模式使用 scoped 页面快照承载 DOM 编辑器，并接通 hitTest 元素探测', () => {
    const tab = readSource(browserTabPath);
    // 模式段可达：activePreview 由组件状态就地合成（不得写死 undefined）
    expect(tab).toContain('activePreview={activePreviewItem}');
    expect(tab).not.toContain('activePreview={undefined}');
    // Native WebContents has no setIgnoreMouseEvents API. A captured page keeps
    // the target visible while shared occlusion lets the DOM editor receive input.
    // Occlusion is gated on comment mode and a live same-URL snapshot.
    expect(tab).toContain('!!annotationSnapshot && annotationSnapshot.url === currentUrl');
    expect(tab).toMatch(
      /useBrowserViewOcclusion\(\s*isSurfaceVisible &&\s*previewVisible &&\s*\(isAnyPopoverOpen \|\| \(annotationCommentMode && hasSelectionSnapshot\)\)/
    );
    expect(tab).toContain('annotationSnapshot.dataUrl');
    // 勘误 #4：注释携带被点击的真实元素（main 进程 elementFromPoint 探测）
    const annotationOptions = tab.split('useOriaCoreAnnotation({')[1]?.split('});')[0];
    expect(annotationOptions).toMatch(/\bresolveElement,/);
    expect(tab).toContain('browserView.hitTest({ scopeId, x, y })');
    // 勘误 #2：tab 内导航带 origin 让镜像层原地改写
    const workspace = readSource(workspacePath);
    expect(workspace).toContain("origin: 'tab-nav'");
  });

  it('AnnotationOverlay 全屏根层不得带 data-annotation-ui（否则点击守卫吞掉钉点，2026-08-27 真机勘误）', () => {
    const overlay = readSource('src/modules/oria-shell/components/AnnotationOverlay.tsx');
    expect(overlay).toContain('pointer-events-auto absolute inset-0');
    expect(overlay.split('data-annotation-ui').length - 1).toBeGreaterThanOrEqual(2);
    expect(overlay).not.toMatch(
      /return\s*\(\s*<div data-annotation-ui className="pointer-events-auto absolute inset-0/
    );
  });

  it('浏览器 tab 渲染分支统一：不再按字面 id 分流、无遗产 Pane、浏览器先于工作区 gate（2026-08-27 勘误 #5/#6）', () => {
    const workspace = readSource(workspacePath).replace(/\s+/g, ' ');
    // 分支条件不再要求 id === 'preview'（url payload 的 tab 走同一只全功能浏览器）
    expect(workspace).toContain("activeKind === 'preview' && !surfaceError");
    expect(workspace).not.toContain("activeTab?.id === 'preview' && !surfaceError");
    // 遗产双轨组件已退役（注释中的历史提法不计）
    expect(workspace).not.toContain('<OriaCoreUrlPreviewPane');
    // 渲染取数以 topology 激活 tab 为准，删除 at(-1) 兜底（点 + 不再继承旧地址）
    expect(workspace).toContain('state.previewTabs.find((tab) => tab.id === activeTabId)');
    expect(workspace).not.toContain('?? state.previewTabs.at(-1)');
    // 浏览器分支先于 workspaceAvailable gate（projectless 也能开浏览器）
    expect(workspace.indexOf("activeKind === 'preview' && !surfaceError")).toBeLessThan(
      workspace.indexOf('!workspaceAvailable')
    );
  });

  it('B1 宿主化：per-tab scope + detach-not-close + 定点销毁（契约 2026-08-28 §2）', () => {
    const tab = readSource(browserTabPath);
    // scope 按 tab 隔离（host 与主组件两处）
    expect(tab.split('`oria-core-preview:${sessionId}:${tabId}`').length - 1).toBe(2);
    // unmount 只 detach —— close 调用必须已从组件移除（销毁责任移交 closeTab/sweep）
    expect(tab).toContain('setBounds({ scopeId, bounds: null })');
    expect(tab).not.toContain('browserView?.close({ scopeId })');
    const surface = readSource('src/modules/oria-shell/hooks/useOriaCoreDesktopSurface.ts');
    // 定点销毁在 close 动作（reducer preview.close）而非卸载路径
    expect(surface).toContain('closeScope(action.tabId)');
    expect(surface).toContain('closeScope(shown.id)');
    // 会话释放逐 tab 销毁
    expect(surface).toContain('for (const tabId of releasedTabIds)');
    // agent 读页按 tab 寻址
    expect(surface).toContain('scopeId(scopedSessionId, tabId)');
  });

  it('批注摘要格式命中 chip 工厂 annotation 类型（zh/en 行为验证）', () => {
    // 真实函数链：evidenceText(annotation item) → createBrowserEvidenceChip
    const zhSummary =
      '[证据: 注释] example.com\nURL: https://example.com/page\nViewport: Responsive\nNote: 点这里';
    const enSummary =
      '[Evidence: Annotation] example.com\nURL: https://example.com/page\nViewport: Responsive\nNote: note here';
    const zhChip = createBrowserEvidenceChip(zhSummary);
    const enChip = createBrowserEvidenceChip(enSummary);
    expect(zhChip.kind).toBe('annotation');
    expect(enChip.kind).toBe('annotation');
    expect(zhChip.canEditNote).toBe(true);
    expect(enChip.canEditNote).toBe(true);
  });

  it('注记编辑用 withBrowserEvidenceNote 回写 summary/detail（与 legacy 逐字同源）', () => {
    const summary = '[证据: 注释] t\nURL: u\nViewport: v\nNote: old';
    const next = withBrowserEvidenceNote(summary, 'new');
    expect(next).toContain('Note: new');
    expect(next).not.toContain('old');
    const chip: BrowserEvidenceComposerItem = { ...createBrowserEvidenceChip(summary), id: 'x' };
    const updated = withBrowserEvidenceNote(chip.summary, 'n2');
    expect(updated).toContain('Note: n2');
  });
});
