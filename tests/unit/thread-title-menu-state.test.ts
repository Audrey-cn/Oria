import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ChatSession, ProjectItem } from '../../src/entities/session';
import { resolveThreadTitleMoveMenuState } from '../../src/widgets/codex-shell/model/thread-title-menu-state';

function session(id: string, overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id,
    title: `${id} title`,
    description: '',
    updatedAt: new Date('2026-08-01T00:00:00.000Z'),
    messages: [],
    mode: 'act',
    workspaceKind: 'projectless',
    ...overrides,
  };
}

function project(
  id: string,
  overrides: Partial<ProjectItem> = {},
  oriaCoreProjectId?: string
): ProjectItem {
  return {
    id,
    name: id,
    rootPath: `/tmp/${id}`,
    description: '',
    createdAt: new Date('2026-08-01T00:00:00.000Z'),
    updatedAt: new Date('2026-08-01T00:00:00.000Z'),
    ...(oriaCoreProjectId ? { oriaCoreProjectId } : {}),
    ...overrides,
  };
}

describe('resolveThreadTitleMoveMenuState', () => {
  const projects = [
    project('a', { name: 'Alpha' }),
    project('b', {}, 'hermes-b'),
    project('c', { name: 'Cee' }),
  ];

  it('resolves the session project by project.id', () => {
    const state = resolveThreadTitleMoveMenuState(
      session('s1', { workspaceKind: 'project', projectId: 'a' }),
      projects,
      undefined
    );
    expect(state.sessionProject?.name).toBe('Alpha');
    expect(state.canRemoveFromProject).toBe(true);
  });

  it('resolves the session project by oriaCoreProjectId', () => {
    const state = resolveThreadTitleMoveMenuState(
      session('s1', { workspaceKind: 'project', projectId: 'hermes-b' }),
      projects,
      undefined
    );
    expect(state.sessionProject?.name).toBe('b');
  });

  it('collapses to undefined when the session has no project', () => {
    const state = resolveThreadTitleMoveMenuState(
      session('s1', { workspaceKind: 'projectless' }),
      projects,
      undefined
    );
    // projectless 会话可被指派到任意项目（与侧栏拖放语义一致）
    expect(state.sessionProject).toBeUndefined();
    expect(state.moveCandidates.map((p) => p.id)).toEqual(['a', 'b', 'c']);
    expect(state.canRemoveFromProject).toBe(false);
  });

  it('move candidates exclude the session current project', () => {
    const state = resolveThreadTitleMoveMenuState(
      session('s1', { workspaceKind: 'project', projectId: 'a' }),
      projects,
      undefined
    );
    expect(state.moveCandidates.map((p) => p.id)).toEqual(['b', 'c']);
  });

  it('move candidates are empty for pinned / subagent / worktree sessions', () => {
    const pinned = resolveThreadTitleMoveMenuState(
      session('s2', { workspaceKind: 'project', projectId: 'a', pinned: true }),
      projects,
      undefined
    );
    expect(pinned.moveCandidates).toEqual([]);
    expect(pinned.canRemoveFromProject).toBe(false);

    const worktree = resolveThreadTitleMoveMenuState(
      session('s3', { workspaceKind: 'project', projectId: 'a', worktreeBindingId: 'wt-1' }),
      projects,
      undefined
    );
    expect(worktree.moveCandidates).toEqual([]);
  });

  it('move candidates are empty while the session task is running', () => {
    const running = resolveThreadTitleMoveMenuState(
      session('s4', { workspaceKind: 'project', projectId: 'a' }),
      projects,
      { s4: 'running' }
    );
    expect(running.moveCandidates).toEqual([]);
    expect(running.canRemoveFromProject).toBe(false);
  });

  it('keeps candidates for idle / completed / failed task states', () => {
    for (const taskStatus of ['idle', 'completed', 'failed'] as const) {
      const state = resolveThreadTitleMoveMenuState(
        session('s5', { workspaceKind: 'project', projectId: 'a' }),
        projects,
        { s5: taskStatus }
      );
      expect(state.moveCandidates.map((p) => p.id)).toEqual(['b', 'c']);
      expect(state.canRemoveFromProject).toBe(true);
    }
  });

  it('returns empty candidates when projects list is empty', () => {
    const state = resolveThreadTitleMoveMenuState(
      session('s1', { workspaceKind: 'project', projectId: 'a' }),
      [],
      undefined
    );
    expect(state.sessionProject).toBeUndefined();
    expect(state.moveCandidates).toEqual([]);
    expect(state.canRemoveFromProject).toBe(false);
  });
});

// 生产形态（勘误批）：OriaCoreLogicalProject 带 bindings；会话侧 projectId 为复合 id
// `oria-core-project:{profile ?? 'launch'}:{encodeURIComponent(rawId)}`（projectOriaCoreProductSessions
// 构造）。旧实现直比 project.id / oriaCoreProjectId（raw 与 logical key 形式）永不相等 →
// sessionProject 恒 undefined → 「移至项目」「从 {项目} 中移除」两项在 Hermes 会话上全部隐身。
function logicalProject(
  id: string,
  rawProjectId: string,
  overrides: Partial<ProjectItem> = {},
  profile: string | null = null
): ProjectItem {
  return {
    id,
    name: id,
    rootPath: `/tmp/${id}`,
    description: '',
    createdAt: new Date('2026-08-01T00:00:00.000Z'),
    updatedAt: new Date('2026-08-01T00:00:00.000Z'),
    oriaCoreProjectId: rawProjectId,
    bindings: [
      {
        projectId: rawProjectId,
        profile,
        rootPath: `/tmp/${id}`,
        name: id,
        isAuto: false,
        lastActive: null,
      },
    ],
    ...overrides,
  } as ProjectItem;
}

function oriaCoreSession(overrides: Partial<ChatSession> = {}): ChatSession {
  return session('hermes-s1', {
    workspaceKind: 'project',
    projectId: 'oria-core-project:launch:p_f5bc91d6', // 生产复合 id（profile NULL → launch）
    ...overrides,
  });
}

function oriaCoreLogicalProjects(): ProjectItem[] {
  return [
    logicalProject('oria-core-logical-project:local%0Anew-cc', 'p_f5bc91d6', {
      name: 'New-cc',
    }),
    logicalProject('oria-core-logical-project:local%0Aother', 'p_other', { name: 'Other' }),
  ];
}

describe('resolveThreadTitleMoveMenuState · 生产复合 id 形态', () => {
  it('按复合 id 解析会话归属项目（修复前恒 undefined）', () => {
    const state = resolveThreadTitleMoveMenuState(
      oriaCoreSession(),
      oriaCoreLogicalProjects(),
      undefined
    );
    expect(state.sessionProject?.name).toBe('New-cc');
    expect(state.canRemoveFromProject).toBe(true);
  });

  it('move 候选排除会话自身项目（复合 id 下旧实现误含自身）', () => {
    const state = resolveThreadTitleMoveMenuState(
      oriaCoreSession(),
      oriaCoreLogicalProjects(),
      undefined
    );
    expect(state.moveCandidates.map((p) => p.name)).toEqual(['Other']);
  });

  it('projectless 会话：候选 = 全部可指派项目，移除项不可用（Codex d==null 语义）', () => {
    const state = resolveThreadTitleMoveMenuState(
      oriaCoreSession({ workspaceKind: 'projectless', projectId: undefined }),
      oriaCoreLogicalProjects(),
      undefined
    );
    expect(state.sessionProject).toBeUndefined();
    expect(state.moveCandidates.map((p) => p.name).sort()).toEqual(['New-cc', 'Other']);
    expect(state.canRemoveFromProject).toBe(false);
  });

  it('profile 编码在复合 id 内：跨 profile 绑定按会话 profile 精确匹配', () => {
    const projects = [
      logicalProject('lg-a', 'p_a', undefined, null),
      logicalProject('lg-a', 'p_a', undefined, 'codex'),
    ];
    const state = resolveThreadTitleMoveMenuState(
      session('s1', {
        workspaceKind: 'project',
        projectId: 'oria-core-project:codex:p_a',
      }),
      projects,
      undefined
    );
    expect(state.sessionProject?.id).toBe('lg-a');
    expect(state.canRemoveFromProject).toBe(true);
  });

  it('运行中会话：两项均不可用（NC 同源门控，任务状态门保留）', () => {
    const state = resolveThreadTitleMoveMenuState(oriaCoreSession(), oriaCoreLogicalProjects(), {
      'hermes-s1': 'running',
    });
    expect(state.moveCandidates).toEqual([]);
    expect(state.canRemoveFromProject).toBe(false);
  });
});

describe('resolveThreadTitleMoveMenuState · OriaCoreChatShell 接线静态断言', () => {
  // 53965bed6 extracted the menu gates into useOriaCoreThreadHeader.
  const shell = readFileSync('src/modules/oria-shell/hooks/useOriaCoreThreadHeader.tsx', 'utf8');

  it('⋯ 菜单两项仍由 threadMenuProjectState 门控（移至项目候选>0 / 移除需会话项目）', () => {
    expect(shell).toContain('if (moveSession != null && moveCandidates.length > 0) {');
    expect(shell).toContain('if (moveSession != null && canRemoveFromProject && sessionProject) {');
  });

  it('i18n 键值逐字（zh：移至项目 / 从 {projectName} 中移除）', () => {
    const zh = readFileSync('src/shared/i18n/locales/zh.ts', 'utf8');
    const en = readFileSync('src/shared/i18n/locales/en.ts', 'utf8');
    expect(zh).toContain("'shell.threadHeader.moveToProject': '移至项目'");
    expect(zh).toContain("'shell.threadHeader.removeFromProject': '从 {projectName} 中移除'");
    expect(en).toContain("'shell.threadHeader.moveToProject': 'Move to project'");
    expect(en).toContain("'shell.threadHeader.removeFromProject': 'Remove from {projectName}'");
  });
});
