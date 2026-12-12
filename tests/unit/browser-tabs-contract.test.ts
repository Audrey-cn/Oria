import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveRepoRoot } from '../helpers/repo-root';

/**
 * D/E 批（浏览器标签页 + 文案修正）契约锚定（只读 source-contract）。
 * 契约：docs/codex-alignment/2026-08-25-env-summary-tier1.md §3.4/§3.5
 * 复核对账：§0 —— 未采用 chromeTabs.title 'Chrome' 作 section 标题（数据源 = workspace
 * 预览标签，非真实 Chrome；沿用既有 browser:'浏览器'）；untitledTab 新标签页 R1 采用；
 * usage.title/activeLabel/折叠组计数逐字 R1。行点击激活为泛化映射（activateWorkspaceTab）。
 */

const REPO_ROOT = resolveRepoRoot(import.meta.url);

function readSource(relativePath: string): string {
  return readFileSync(resolve(REPO_ROOT, relativePath), 'utf8');
}

describe('D 批 · 浏览器标签数据契约与馈送（契约 §3.4）', () => {
  it('SummaryBrowserTab shape is exported from the model file', () => {
    const model = readSource('src/widgets/codex-shell/model/summary-browser-tabs.ts');
    expect(model).toContain('export interface SummaryBrowserTab');
    expect(model).toContain('id: string;');
    expect(model).toContain('title: string;');
    expect(model).toContain('url?: string;');
  });

  it('buildBrowserTabRows is exported from ProgressSteps with the fallback copy', () => {
    const steps = readSource('src/widgets/codex-shell/ui/ProgressSteps.tsx');
    expect(steps).toContain('export function buildBrowserTabRows(');
    expect(steps).toContain('tab.title || (copy.untitledTab as string)');
    expect(steps).toContain('browserTabId: tab.id,');
  });

  it('the browser section is pushed only when tabs exist, using the existing 浏览器 title', () => {
    const steps = readSource('src/widgets/codex-shell/ui/ProgressSteps.tsx');
    expect(steps).toContain('if (browserTabs && browserTabs.length > 0) {');
    expect(steps).toContain('title: copy.browser as string,');
    expect(steps).toContain('browserTabs?: SummaryBrowserTab[];');
    // 不假绑定：数据源是 workspace 预览标签而非真实 Chrome —— 不复用 'Chrome' 标题
    expect(steps).not.toContain("title: 'Chrome'");
    expect(steps).toContain("untitledTab: '新标签页'");
  });

  it('Workbench owns browser tabs in the single right-panel workspace', () => {
    const shell = readSource('src/modules/oria-shell/components/OriaCoreChatShell.tsx');
    const workspace = readSource('src/modules/oria-shell/hooks/useOriaCoreShellWorkspace.ts');
    const panel = readSource('src/modules/oria-shell/hooks/useOriaCoreWorkspacePanel.ts');
    const frame = readSource('src/modules/oria-shell/components/renderOriaCoreShellFrame.tsx');
    expect(shell).toContain('useOriaCoreShellWorkspace({');
    expect(workspace).toContain('useOriaCoreWorkspacePanel({');
    expect(panel).toContain('const summaryBrowserTabs = useMemo<SummaryBrowserTab[]>');
    expect(panel).toContain("tab.kind === 'preview'");
    expect(frame).toContain('tabs={workspaceTabs}');
    expect(frame).toContain('onActivateTab={activateWorkspaceTab}');
    expect(frame).not.toContain('browserTabs={summaryBrowserTabs}');
    expect(frame).not.toContain('<CodexProgressDock');
  });

  it('the dock and popover pass both props through to the inspector', () => {
    const dock = readSource('src/widgets/codex-shell/ui/CodexProgressDock.tsx');
    expect(dock).toContain('browserTabs?: SummaryBrowserTab[];');
    expect(dock).toContain('browserTabs={browserTabs}');
    const popover = readSource('src/widgets/codex-shell/ui/CodexProgressPopover.tsx');
    expect(popover).toContain('onActivateWorkspaceTab?: (tabId: string) => void;');
    expect(popover).toContain('browserTabs={browserTabs}');
  });

  it('the inspector wires browser tab activation through the section view with onActionClose', () => {
    const inspector = readSource('src/widgets/codex-shell/ui/ProgressInspectorContent.tsx');
    expect(inspector).toContain('browserTabs?: SummaryBrowserTab[];');
    expect(inspector).toContain('onActivateWorkspaceTab?: (tabId: string) => void;');
    expect(inspector).toContain(
      'browserTabs,\n    sideChats,\n    createdTasks,\n    computerUse: computerUseState,'
    );
    const sectionView = readSource('src/widgets/codex-shell/ui/ProgressPopoverSectionView.tsx');
    expect(sectionView).toContain('row.browserTabId && onActivateBrowserTab');
    expect(sectionView).toContain("'browser-tab'");
  });
});

describe('E 批 · 文案修正逐字锚定（契约 §3.5 / §2.1）', () => {
  it('usage.title / agentStatus.running / collapsed counts use the R1 values', () => {
    const steps = readSource('src/widgets/codex-shell/ui/ProgressSteps.tsx');
    expect(steps).toContain("usage: '当前任务使用情况'");
    expect(steps).toContain("running: '运行中'");
    expect(steps).toContain('`${working} 个运行中`');
    expect(steps).toContain('`${done} 完成`');
    expect(steps).toContain("running: 'Running'");
    expect(steps).toContain('`${working} running`');
    // 旧值不得残留
    expect(steps).not.toContain('当前任务用量');
    expect(steps).not.toContain("running: '工作中'");
  });

  it('环境区折叠：头部 toggle + 折叠态 diff chips + 持久化助手', () => {
    const store = readSource('src/widgets/codex-shell/model/summary-panel-state.ts');
    expect(store).toContain('export function readEnvironmentSummaryCollapsed(');
    expect(store).toContain('export function writeEnvironmentSummaryCollapsed(');
    expect(store).toContain('.env === true');

    const env = readSource('src/widgets/codex-shell/ui/EnvironmentSummarySection.tsx');
    expect(env).toContain('data-status-inspector-section-toggle="env"');
    expect(env).toContain('collapsed && snapshot.isRepository ? (');
    expect(env).toContain('collapsed ? null : (');
    expect(env).toContain('readEnvironmentSummaryCollapsed(sessionId)');
    expect(env).toContain('writeEnvironmentSummaryCollapsed(sessionId, next)');
    expect(env).toContain('aria-expanded={!collapsed}');
  });
});
