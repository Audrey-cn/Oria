import { describe, expect, it } from 'vitest';

import type { ProjectItem } from '../../src/entities/session';
import type { OriaCoreProjectView } from '../../src/modules/oria-shell/model/types';
import {
  canonicalOriaCoreWorkspaceRoot,
  oriaCoreLogicalProjectKey,
  projectCachedOriaCoreLogicalProjects,
  projectOriaCoreLogicalProjects,
  resolveOriaCoreProjectBinding,
} from '../../src/modules/oria-shell/model/oriaCoreLogicalProjects';
import {
  projectOriaCoreProductSessions,
  selectOriaCoreProjectSession,
} from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';

function project(overrides: Partial<OriaCoreProjectView> = {}): OriaCoreProjectView {
  return {
    id: 'project-id',
    path: '/repo/app',
    profile: null,
    isAuto: false,
    name: 'App',
    sessionCount: 0,
    lastActive: null,
    ...overrides,
  };
}

function cachedProject(overrides: Partial<ProjectItem> = {}): ProjectItem {
  return {
    id: 'project-ui-id',
    oriaCoreProjectId: 'project-id',
    name: 'App',
    rootPath: '/repo/app',
    profile: null,
    isAuto: false,
    description: '',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  };
}

describe('Hermes logical projects', () => {
  it('aggregates one canonical root across Profile-scoped Hermes projects', () => {
    const result = projectOriaCoreLogicalProjects([
      project({ id: 'launch-id', path: '/repo/app/./', profile: null }),
      project({ id: 'work-id', path: '/repo/app', profile: 'work' }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ rootPath: '/repo/app' });
    expect(result[0]!.bindings).toEqual([
      expect.objectContaining({ projectId: 'launch-id', profile: null }),
      expect.objectContaining({ projectId: 'work-id', profile: 'work' }),
    ]);
    expect(resolveOriaCoreProjectBinding(result[0]!, 'work')?.projectId).toBe('work-id');
  });

  it('keeps different canonical roots as separate logical projects', () => {
    expect(
      projectOriaCoreLogicalProjects([
        project({ id: 'a', path: '/repo/a', profile: null }),
        project({ id: 'b', path: '/repo/b', profile: null }),
      ])
    ).toHaveLength(2);
  });

  it('reprojects the existing Profile-scoped bootstrap cache without a cache migration', () => {
    expect(
      projectCachedOriaCoreLogicalProjects([
        cachedProject({ id: 'launch-ui', oriaCoreProjectId: 'launch-id', profile: null }),
        cachedProject({ id: 'work-ui', oriaCoreProjectId: 'work-id', profile: 'work' }),
      ])
    ).toEqual([
      expect.objectContaining({
        rootPath: '/repo/app',
        bindings: [
          expect.objectContaining({ projectId: 'launch-id', profile: null }),
          expect.objectContaining({ projectId: 'work-id', profile: 'work' }),
        ],
      }),
    ]);
  });

  it('uses a DOM-safe host-and-root identity without case-folding POSIX paths', () => {
    expect(canonicalOriaCoreWorkspaceRoot('/Repo//App/../App/')).toBe('/Repo/App');
    expect(canonicalOriaCoreWorkspaceRoot('c:\\Repo\\.\\App\\')).toBe('C:/Repo/App');
    expect(canonicalOriaCoreWorkspaceRoot('\\\\server\\share\\..\\repo')).toBe(
      '//server/share/repo'
    );
    expect(oriaCoreLogicalProjectKey('/Repo/App', 'host-a')).toBe('host-a\0/Repo/App');
    expect(projectOriaCoreLogicalProjects([project({ path: '/Repo/App' })], 'host-a')[0]!.id).toBe(
      'oria-core-logical-project:host-a%00%2FRepo%2FApp'
    );
  });

  it('keeps canonical UNC roots idempotent without reclassifying non-UNC POSIX separators', () => {
    const canonical = canonicalOriaCoreWorkspaceRoot('\\\\server\\share\\repo');

    expect(canonical).toBe('//server/share/repo');
    expect(canonicalOriaCoreWorkspaceRoot(canonical)).toBe(canonical);
    expect(canonicalOriaCoreWorkspaceRoot('//server/share/../repo')).toBe('//server/share/repo');
    expect(canonicalOriaCoreWorkspaceRoot('//single')).toBe('/single');
    expect(canonicalOriaCoreWorkspaceRoot('///repo//app')).toBe('/repo/app');
  });

  it('uses the newest non-automatic binding as display metadata and preserves each binding', () => {
    const [result] = projectOriaCoreLogicalProjects([
      project({
        id: 'automatic',
        path: '/repo/app',
        profile: null,
        isAuto: true,
        name: 'Automatic',
        lastActive: '2026-08-20T12:00:00.000Z',
      }),
      project({
        id: 'work',
        path: '/repo/app/./',
        profile: 'work',
        isAuto: false,
        name: 'Workspace',
        lastActive: '2026-08-20T12:00:00.000Z',
      }),
    ]);

    expect(result).toMatchObject({ name: 'Workspace', oriaCoreProjectId: 'work', profile: 'work' });
    expect(result!.bindings.map((binding) => binding.projectId)).toEqual(['automatic', 'work']);
  });

  it('selects an actual projected session for a non-representative Profile binding', () => {
    const projects = [
      project({ id: 'launch-id', path: '/repo/app', profile: null, name: 'Launch' }),
      project({ id: 'work-id', path: '/repo/app', profile: 'work', name: 'Work' }),
    ];
    const [logicalProject] = projectOriaCoreLogicalProjects(projects);
    const [projectedSession] = projectOriaCoreProductSessions(
      {
        status: {
          state: 'ready',
          version: '0.20.0',
          commit: 'fafbdd25ad0e81758df8d30ef34aceb1a8add647',
        },
        sessions: [
          {
            sessionId: 'work-session',
            storedSessionId: 'stored-work-session',
            parentSessionId: null,
            title: 'Work session',
            workspaceKind: 'project',
            projectId: 'work-id',
            cwd: '/repo/app',
            profile: 'work',
            updatedAt: null,
            pinned: false,
            semanticArchive: null,
          },
        ],
        archivedSessions: [],
        profileHandoffCatalog: { workflows: [], handoffs: [], tombstones: [] },
        availableProfiles: [],
        activeSessionId: null,
        messages: [],
        streamingText: '',
        pendingPrompt: null,
        approvalsBySession: {},
        tools: [],
        activeTurnStatus: 'idle',
      },
      [],
      projects
    );

    expect(selectOriaCoreProjectSession([projectedSession!], logicalProject!)).toBe(
      projectedSession
    );
  });
});
