import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '../../src/types';
import type { ChatSession } from '../../src/entities/session';
import { useSidebarStore } from '../../src/widgets/codex-shell/model/useSidebarStore';
import { SidebarContent } from '../../src/widgets/codex-shell/ui/SidebarContent';
import { SidebarActivityResults } from '../../src/widgets/codex-shell/ui/SidebarActivityResults';
import { buildSidebarProjection } from '../../src/widgets/codex-shell/model/sidebar-projection';

const settings = { language: 'en' } as AppSettings;

const idleSession: ChatSession = {
  id: 'idle',
  title: 'Idle task',
  description: '',
  updatedAt: new Date('2026-07-28T00:00:00Z'),
  messages: [],
  mode: 'act',
  workspaceKind: 'projectless',
};

function renderSidebar({
  sessions = [idleSession],
  taskStatusBySessionId = { idle: 'idle' as const },
}: {
  sessions?: ChatSession[];
  taskStatusBySessionId?: Record<string, 'idle' | 'running' | 'failed'>;
} = {}) {
  return renderToStaticMarkup(
    <SidebarContent
      sessions={sessions}
      projects={[]}
      currentSessionId="idle"
      settings={settings}
      taskStatusBySessionId={taskStatusBySessionId}
      onSelect={vi.fn()}
      onNew={vi.fn()}
      onContextMenu={vi.fn()}
      onProjectContextMenu={vi.fn()}
      onSelectProject={vi.fn()}
      onCreateProject={vi.fn()}
    />
  );
}

describe('sidebar task filter UI', () => {
  afterEach(() => {
    useSidebarStore.setState({
      activityFilter: 'all',
      isActivityMode: false,
      chatSearchOpen: false,
    });
  });

  // Compatibility guard: task-status dots remain useful on ordinary rows, but task status must
  // never resurrect the retired segmented control or permanent live section.
  it('keeps ordinary task status without rendering a permanent filter surface', () => {
    const idleHtml = renderSidebar();
    const runningHtml = renderSidebar({ taskStatusBySessionId: { idle: 'running' } });

    expect(idleHtml).not.toContain('data-sidebar-task-filter');
    expect(runningHtml).not.toContain('data-sidebar-task-filter');
    expect(runningHtml).not.toContain('data-sidebar-section="live"');
    expect(runningHtml).toContain('data-thread-task-status="running"');
  });

  it('renders failed status only inside dedicated Activity results', () => {
    const failedSession = { ...idleSession, id: 'failed', title: 'Failed task' };

    const ordinaryHtml = renderSidebar({
      sessions: [idleSession, failedSession],
      taskStatusBySessionId: { idle: 'idle', failed: 'failed' },
    });
    useSidebarStore.setState({ isActivityMode: true, activityFilter: 'needs-attention' });
    const projection = buildSidebarProjection({
      sessions: [idleSession, failedSession],
      projects: [],
      activityFilter: 'needs-attention',
      taskStatusBySessionId: { idle: 'idle', failed: 'failed' },
    });
    const activityHtml = renderToStaticMarkup(
      <SidebarActivityResults
        items={projection.activityItems}
        activeFilter="needs-attention"
        currentSessionId="idle"
        settings={settings}
        onBack={vi.fn()}
        onSelect={vi.fn()}
        onContextMenu={vi.fn()}
      />
    );

    expect(ordinaryHtml).not.toContain('data-sidebar-activity-results');
    expect(activityHtml).toContain('data-sidebar-activity-results');
    expect(activityHtml).toContain('data-thread-task-status="failed"');
    expect(activityHtml).not.toContain('Idle task');
  });
});
