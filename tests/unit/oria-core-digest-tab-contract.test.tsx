import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sidePanelAddItems } from '../../src/modules/oria-shell/components/NewTabPage';
import {
  ORIA_CORE_WORKSPACE_TAB_KINDS,
  oriaCoreWorkspaceTabKindFromId,
  isOriaCoreSingletonTabKind,
} from '../../src/modules/oria-shell/model/oria-core-workspace-topology';

/**
 * 摘要/子智能体已从右侧边栏 tab 系统移除（2026-08-27 用户确认）。
 * 它们应通过环境状态按钮以弹出方式触发，而非作为工作区 tab。
 */

describe('摘要/子智能体已从 tab 系统移除', () => {
  it('ORIA_CORE_WORKSPACE_TAB_KINDS 不包含 digest 和 subagents', () => {
    expect(ORIA_CORE_WORKSPACE_TAB_KINDS).not.toContain('digest');
    expect(ORIA_CORE_WORKSPACE_TAB_KINDS).not.toContain('subagents');
  });

  it('isOriaCoreSingletonTabKind 对 digest/subagents 返回 false', () => {
    expect(isOriaCoreSingletonTabKind('digest' as any)).toBe(false);
    expect(isOriaCoreSingletonTabKind('subagents' as any)).toBe(false);
  });

  it('oriaCoreWorkspaceTabKindFromId 对 digest/subagents 返回 null', () => {
    expect(oriaCoreWorkspaceTabKindFromId('digest')).toBeNull();
    expect(oriaCoreWorkspaceTabKindFromId('subagents')).toBeNull();
  });

  it('＋ 菜单不包含 digest 和 subagents', () => {
    const kindsZh = sidePanelAddItems('zh').map((item) => item.kind);
    const kindsEn = sidePanelAddItems('en').map((item) => item.kind);
    expect(kindsZh).not.toContain('digest');
    expect(kindsZh).not.toContain('subagents');
    expect(kindsEn).not.toContain('digest');
    expect(kindsEn).not.toContain('subagents');
  });

  it('useOriaCoreDesktopSurface 不再导出 ensureDigestTab / ensureSubagentsTab', () => {
    const surface = readFileSync(
      'src/modules/oria-shell/hooks/useOriaCoreDesktopSurface.ts',
      'utf8'
    );
    expect(surface).not.toContain('const ensureDigestTab = useCallback(');
    expect(surface).not.toContain('const ensureSubagentsTab = useCallback(');
  });

  it('openSidePanelTab 不再包含 digest/subagents 分支', () => {
    // 53965bed6 moved the callback into the workspace panel hook.
    const shell = readFileSync('src/modules/oria-shell/hooks/useOriaCoreWorkspacePanel.ts', 'utf8');
    const start = shell.indexOf('const openSidePanelTab = useCallback(');
    expect(start).toBeGreaterThan(-1);
    const region = shell.slice(start, shell.indexOf('  return {', start));
    for (const kind of ['files', 'changes', 'terminal', 'preview', 'side-chat']) {
      expect(region).toContain(`kind === '${kind}'`);
    }
    expect(region).not.toContain("kind === 'digest'");
    expect(region).not.toContain("kind === 'subagents'");
    expect(region).not.toContain('desktopEnsureDigestTab');
    expect(region).not.toContain('desktopEnsureSubagentsTab');
  });
});
