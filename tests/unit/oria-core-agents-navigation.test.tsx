import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ThreadRow } from '../../src/widgets/codex-shell/ui/ThreadRow';
import { ProjectGroup } from '../../src/widgets/codex-shell/ui/ProjectGroup';
import { useSidebarStore } from '../../src/widgets/codex-shell/model/useSidebarStore';
import { buildSidebarProjection } from '../../src/widgets/codex-shell/model/sidebar-projection';
import { projectOriaCoreAgentWorkspace } from '../../src/modules/oria-shell/model/oriaCoreAgentWorkspace';
import type {
  ChatSession,
  ConversationProfileHandoffWorkflow,
  ProjectItem,
} from '../../src/entities/session';
import type { AppSettings } from '../../src/types';

const settings = { language: 'en' } as AppSettings;

function session(
  id: string,
  profile: string | null,
  overrides: Partial<ChatSession> = {}
): ChatSession {
  return {
    id,
    storedSessionId: `${id}-stored`,
    title: id,
    description: '',
    updatedAt: new Date('2026-08-17T00:00:00.000Z'),
    messages: [],
    mode: 'act',
    oriaCoreProfile: profile,
    oriaCoreProfileLabel:
      profile === null ? 'Default' : profile.charAt(0).toUpperCase() + profile.slice(1),
    workspaceKind: 'projectless',
    ...overrides,
  };
}

const project: ProjectItem = {
  id: 'research-project',
  name: 'Research project',
  rootPath: '/repo/research',
  profile: 'research',
  description: '',
  createdAt: new Date('2026-08-17T00:00:00.000Z'),
  updatedAt: new Date('2026-08-17T00:00:00.000Z'),
};

function SidebarHarness({ sessions }: { sessions: ChatSession[] }) {
  return (
    <>
      {sessions.slice(0, 2).map((item) => (
        <ThreadRow
          key={item.id}
          session={item}
          currentSessionId=""
          language="en"
          onSelect={vi.fn()}
          onContextMenu={vi.fn()}
        />
      ))}
      {sessions.slice(2, 4).map((item) => (
        <ThreadRow
          key={item.id}
          session={item}
          currentSessionId=""
          language="en"
          onSelect={vi.fn()}
          onContextMenu={vi.fn()}
        />
      ))}
      <ProjectGroup
        project={project}
        sessions={sessions.slice(4, 6)}
        currentSessionId=""
        settings={settings}
        onSelect={vi.fn()}
        onSelectProject={vi.fn()}
        onProjectContextMenu={vi.fn()}
        onContextMenu={vi.fn()}
      />
    </>
  );
}

function sidebarHtml(sessions: ChatSession[]) {
  return renderToStaticMarkup(<SidebarHarness sessions={sessions} />);
}

afterEach(() => {
  useSidebarStore.setState({
    organizeMode: 'projects',
    collapsedGroups: {},
    collapsedSections: {},
    chatSearchOpen: false,
  });
});

describe('Hermes Agents navigation', () => {
  it('does not invent Default Agent identity for sessions outside Hermes authority', () => {
    const html = sidebarHtml([
      session('legacy-session', null, {
        oriaCoreProfile: undefined,
        oriaCoreProfileLabel: undefined,
      }),
    ]);

    expect(html).not.toContain('data-sidebar-agent-badge');
    expect(html).not.toContain('Agent: Default');
  });

  it('shows immutable Agent identity in actual normal, pinned, and project rows', () => {
    const sessionsAcrossProfiles = [
      session('normal-research', 'research', { title: 'Normal research' }),
      session('normal-work', 'work', { title: 'Normal work' }),
      session('pinned-research', 'research', { title: 'Pinned research', pinned: true }),
      session('pinned-work', 'work', { title: 'Pinned work', pinned: true }),
      session('project-research', 'research', { title: 'Project research', projectId: project.id }),
      session('project-work', 'work', { title: 'Project work', projectId: project.id }),
    ];
    const normalHtml = sidebarHtml(sessionsAcrossProfiles);
    expect(normalHtml).not.toContain('data-sidebar-section=');
    expect(normalHtml).toContain('data-sidebar-project-children');
    expect(normalHtml.match(/aria-label="Agent: Research"/g)).toHaveLength(3);
    expect(normalHtml.match(/aria-label="Agent: Work"/g)).toHaveLength(3);
  });

  it('projects only selected Agent workflow stages and leaves All Agents renderer-only', () => {
    const root = session('default-stage', null, { storedSessionId: 'handoff-root' });
    const research = session('research-stage', 'research', { storedSessionId: 'handoff-research' });
    const workflow: ConversationProfileHandoffWorkflow = {
      workflowId: 'workflow-1',
      title: 'Research handoff',
      root: { profile: null, storedSessionId: root.storedSessionId! },
      archivedAt: null,
      segments: [
        {
          sessionId: root.id,
          durable: { profile: null, storedSessionId: root.storedSessionId! },
          handoffId: null,
          from: null,
          ordinal: 0,
          title: root.title,
          profileAvailable: true,
          deleted: false,
        },
        {
          sessionId: research.id,
          durable: { profile: 'research', storedSessionId: research.storedSessionId! },
          handoffId: 'handoff-research',
          from: { profile: null, storedSessionId: root.storedSessionId! },
          ordinal: 1,
          title: research.title,
          profileAvailable: true,
          deleted: false,
        },
      ],
    };

    const scoped = projectOriaCoreAgentWorkspace(
      [root, research],
      [project],
      { kind: 'profile', profile: 'research' },
      [workflow]
    );
    expect(scoped.sessions.map((item) => item.id)).toEqual(['research-stage']);
    expect(scoped.projects.map((item) => item.id)).toEqual(['research-project']);
    expect(scoped.workflows).toEqual([
      expect.objectContaining({
        workflowId: 'workflow-1',
        segments: [expect.objectContaining({ sessionId: 'research-stage' })],
      }),
    ]);
    const sidebarProjection = buildSidebarProjection({
      sessions: scoped.sessions,
      projects: scoped.projects,
      profileHandoffWorkflows: scoped.workflows,
    });
    expect(sidebarProjection.workflowGroups[0]?.segments).toEqual([
      expect.objectContaining({
        session: expect.objectContaining({ id: 'research-stage' }),
        segment: expect.objectContaining({ profileAvailable: true }),
      }),
    ]);

    const all = projectOriaCoreAgentWorkspace([root, research], [project], { kind: 'all' }, [
      workflow,
    ]);
    expect(all.sessions.map((item) => item.id)).toEqual(['default-stage', 'research-stage']);
    expect(all.workflows?.[0]?.segments.map((segment) => segment.sessionId)).toEqual([
      'default-stage',
      'research-stage',
    ]);
  });
});
