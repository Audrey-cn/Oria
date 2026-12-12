import { describe, expect, it } from 'vitest';
import { readOriaCoreSource as readSource } from '../helpers/oria-core-source';

/**
 * 摘要弹窗子智能体数据源 + 最近分区（projectless）环境信息 契约锚定（只读 source-contract）。
 * 契约：docs/codex-alignment/2026-08-25-summary-popup-subagents-projectless.md
 *   §2   数据契约（A · hermes 子智能体摘要行：适配器 + props 流 + 投影切换重置）
 *   §3   数据契约（B · git-panel cwd 回退链 + 解析器注册）
 *   §5   验收测试（本文件）
 * 复核对账：§0 —— 行模型 R1 / 映射 R3 镜像重写 / 停止按钮为显式缺口（不假绑定）。
 */

describe('摘要弹窗子智能体 · hermes 数据流 props（契约 §2.1）', () => {
  it('ProgressInspectorContent accepts a subagents feed and prefers it over the legacy hook', () => {
    const content = readSource('src/widgets/codex-shell/ui/ProgressInspectorContent.tsx');
    expect(content).toContain('subagents?: ProgressSubagentSummary[];');
    expect(content).toContain('subagents: subagentsFeed,');
    expect(content).toContain('const subagents = subagentsFeed ?? storedSubagents;');
  });

  it('CodexProgressPopover and CodexProgressDock forward the subagents prop', () => {
    const popover = readSource('src/widgets/codex-shell/ui/CodexProgressPopover.tsx');
    expect(popover).toContain('subagents?: ProgressSubagentSummary[];');
    expect(popover).toMatch(/subagents=\{subagents\}/);
    const dock = readSource('src/widgets/codex-shell/ui/CodexProgressDock.tsx');
    expect(dock).toContain('subagents?: ProgressSubagentSummary[];');
    expect(dock).toMatch(/subagents=\{subagents\}/);
  });

  it('Workbench keeps run history in its log modal without mounting radar surfaces', () => {
    const shell = readSource('src/modules/oria-shell/components/OriaCoreChatShell.tsx');
    expect(shell).toContain('<CodexRunLogModal');
    expect(shell).toContain('runEvents={sessionRadarEvents}');
    expect(shell).not.toContain('<CodexProgressPopover');
    expect(shell).not.toContain('<CodexProgressDock');
  });

  it('ProgressInspectorContent omits the cancel surface when a feed is present（勘误三 A2）', () => {
    // Hermes 无单子代理取消通道（契约 §2.5）：feed 存在时 legacy 取消面整体关闭，
    // 行不渲染停止钮、详情页无取消 —— 不假绑定（点击静默 no-op 即假绑定）。
    const content = readSource('src/widgets/codex-shell/ui/ProgressInspectorContent.tsx');
    expect(content).toContain('const hasSubagentsFeed = Boolean(subagentsFeed);');
    expect(content).toContain('useSummarySubagents(sessionId, !hasSubagentsFeed);');
    expect(content).toContain(
      'const resolvedCancellingTaskId = hasSubagentsFeed ? undefined : cancellingTaskId;'
    );
    expect(content).toContain(
      'const resolvedCancelTask = hasSubagentsFeed ? undefined : cancelTask;'
    );
    expect(content).toContain('cancellingTaskId={resolvedCancellingTaskId}');
    expect(content).toContain('onCancelSubagent={resolvedCancelTask}');
    // 停止钮仅在 onCancel 存在时渲染（ProgressPopoverSectionView 行渲染门）。
    const section = readSource('src/widgets/codex-shell/ui/ProgressPopoverSectionView.tsx');
    expect(section).toContain('{onCancel ? (');
  });

  it('legacy poll channel is skipped when a feed is present（勘误三 D2）', () => {
    const hook = readSource('src/widgets/codex-shell/model/useSummarySubagents.ts');
    expect(hook).toContain(
      'export function useSummarySubagents(sessionId: string, enabled = true)'
    );
    expect(hook).toContain('if (!enabled) {');
  });

  it('OriaCoreSubagentsPanel 已退役（勘误三 A3：子智能体仅在弹窗馈送）', () => {
    expect(() =>
      readSource('src/modules/oria-shell/components/OriaCoreSubagentsPanel.tsx')
    ).toThrow();
  });

  it('OriaCoreDesktopWorkspace no longer declares subagents prop (moved to popover)', () => {
    const workspace = readSource('src/modules/oria-shell/components/OriaCoreDesktopWorkspace.tsx');
    expect(workspace).not.toContain('subagents?: ProgressSubagentSummary[];');
  });
});

describe('摘要弹窗子智能体 · 投影作用域重置（契约 §2.4）', () => {
  it('hydrate commit resets subagentActivity when switching sessions', () => {
    const hook = readSource('src/modules/oria-shell/hooks/useOriaCoreChat.ts');
    expect(hook).toContain(
      "import { emptyOriaCoreSubagentActivityProjection } from '../model/projectOriaCoreSubagentActivity';"
    );
    expect(hook).toContain('subagentActivity:');
    expect(hook).toContain('current.activeSessionId === sessionId');
    expect(hook).toContain('emptyOriaCoreSubagentActivityProjection()');
  });

  it('refresh re-key commit also clears the projection when the active session drops out of the catalog', () => {
    const hook = readSource('src/modules/oria-shell/hooks/useOriaCoreChat.ts');
    const dropOutBranch = hook.slice(hook.indexOf('activeSessionId: null,'));
    expect(dropOutBranch).toContain('subagentActivity: emptyOriaCoreSubagentActivityProjection(),');
  });
});

describe('最近分区环境信息 · Codex 对齐门控 + git-panel cwd 回退（契约 §3）', () => {
  it('withAuthorizedGitWorkspace resolves the hermes session cwd between the bound root and the legacy lease', () => {
    const ipc = readSource('electron/modules/git-panel/ipc.ts');
    expect(ipc).toContain(
      "import { resolveOriaCoreSessionCwd } from '../oria-engine/session-cwd-resolver';"
    );
    const boundRoot = ipc.indexOf('resolveSessionWorkspaceRoot(sender as WebContents, sessionId)');
    const oriaCoreCwd = ipc.indexOf('resolveOriaCoreSessionCwd(sender as WebContents, sessionId)');
    const legacyLease = ipc.indexOf('withAuthorizedSessionWorkspace(event, sessionId, operation)');
    expect(boundRoot).toBeGreaterThanOrEqual(0);
    expect(oriaCoreCwd).toBeGreaterThan(boundRoot);
    expect(legacyLease).toBeGreaterThan(oriaCoreCwd);
  });

  it('resolves via a resolver registered by registerOriaCoreRuntimeIpc (owner = sender id)', () => {
    const ipc = readSource('electron/modules/oria-engine/ipc.ts');
    expect(ipc).toContain(
      "import { registerOriaCoreSessionCwdResolver } from './session-cwd-resolver';"
    );
    expect(ipc).toContain('registerOriaCoreSessionCwdResolver(async (ownerId, sessionId) => {');
    expect(ipc).toContain('return await service.getOwnedSessionCwd(ownerId, sessionId);');
  });

  it('normalizes the stored id in getOwnedSessionCwd before the ownership and cwd lookups', () => {
    const service = readSource('electron/modules/oria-engine/service.ts');
    const cwdMethod = service.slice(service.indexOf('getOwnedSessionCwd(ownerId, sessionId) {'));
    expect(cwdMethod).toContain('createdStoredToPublicSession.get(sessionId) ?? sessionId');
    expect(cwdMethod).toContain('requireOwner(ownerId, key)');
    expect(cwdMethod).toContain('sessionCwds.get(key)');
  });

  it('resolver module is a pass-through registry (no binding, no legacy lease inside)', () => {
    const resolver = readSource('electron/modules/oria-engine/session-cwd-resolver.ts');
    expect(resolver).toContain('export function registerOriaCoreSessionCwdResolver');
    expect(resolver).toContain('export async function resolveOriaCoreSessionCwd');
    expect(resolver).toContain('resolver(sender.id, sessionId)');
    expect(resolver).not.toContain('bindSessionWorkspaceRoot');
    expect(resolver).not.toContain('OriaCoreSessionKnownResolver');
  });

  it('hides the environment summary section for projectless sessions (Codex Sw/bw gate)', () => {
    const content = readSource('src/widgets/codex-shell/ui/ProgressInspectorContent.tsx');
    expect(content).toContain("workspaceKind?: 'project' | 'projectless';");
    const gate = content.indexOf("workspaceKind !== 'projectless' ? (");
    const mount = content.indexOf('<EnvironmentSummarySection');
    expect(gate).toBeGreaterThanOrEqual(0);
    expect(mount).toBeGreaterThan(gate);
    expect(content).toContain('projectless（最近分区，无 git 工作区）会话不渲染环境信息节');
  });

  it('popover and dock (波 2 后仅 legacy-dev) forward the workspaceKind prop into the inspector', () => {
    const popover = readSource('src/widgets/codex-shell/ui/CodexProgressPopover.tsx');
    expect(popover).toContain("workspaceKind?: 'project' | 'projectless';");
    expect(popover).toContain('workspaceKind={workspaceKind}');
    const dock = readSource('src/widgets/codex-shell/ui/CodexProgressDock.tsx');
    expect(dock).toContain("workspaceKind?: 'project' | 'projectless';");
    expect(dock).toContain('workspaceKind={workspaceKind}');
  });

  it('Workbench keeps project availability separate from previews', () => {
    const shell = readSource('src/modules/oria-shell/components/OriaCoreChatShell.tsx');
    expect(shell).toContain('desktop.projectAvailable');
    expect(shell).toContain('desktop.workspaceAvailable');
  });
});
