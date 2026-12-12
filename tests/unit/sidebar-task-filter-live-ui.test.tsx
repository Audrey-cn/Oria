import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '../../src/types';
import type { SidebarActivityFilter } from '../../src/widgets/codex-shell/model/sidebar-types';
import { buildSidebarProjection } from '../../src/widgets/codex-shell/model/sidebar-projection';
import { buildSidebarSessionSelectionOptions } from '../../src/widgets/codex-shell/ui/SidebarContent';
import { SidebarActivityResults } from '../../src/widgets/codex-shell/ui/SidebarActivityResults';

const settings = { language: 'en' } as AppSettings;
const runningAutomation = {
  id: 'automation-running',
  name: 'Running automation',
  schedule: 'Every hour',
  status: 'running' as const,
  threadId: 'running-thread',
};

function renderActivity(filter: SidebarActivityFilter) {
  const projection = buildSidebarProjection({
    sessions: [],
    projects: [],
    automations: [runningAutomation],
    activityFilter: filter,
  });
  return renderToStaticMarkup(
    <SidebarActivityResults
      items={projection.activityItems}
      activeFilter={filter}
      currentSessionId=""
      settings={settings}
      onBack={vi.fn()}
      onSelect={vi.fn()}
      onContextMenu={vi.fn()}
    />
  );
}

describe('sidebar Activity automation empty state', () => {
  it('does not show an empty state when a running automation matches', () => {
    const html = renderActivity('running');

    expect(html).toContain('Running automation');
    expect(html).not.toContain('data-sidebar-activity-empty');
  });

  it('shows a concise empty state when the automation does not need attention', () => {
    const html = renderActivity('needs-attention');

    expect(html).not.toContain('Running automation');
    expect(html).toContain('data-sidebar-activity-empty');
    expect(html).toContain('No activity needs attention');
  });

  it('adds a one-shot inspection intent only to needs-attention task selections', () => {
    expect(buildSidebarSessionSelectionOptions('all')).toBeUndefined();
    expect(buildSidebarSessionSelectionOptions('running')).toBeUndefined();
    expect(buildSidebarSessionSelectionOptions('all', { messageId: 'message-1' })).toEqual({
      messageId: 'message-1',
    });
    expect(
      buildSidebarSessionSelectionOptions('needs-attention', { messageId: 'message-1' })
    ).toEqual({
      messageId: 'message-1',
      inspectAttention: true,
    });
  });
});
