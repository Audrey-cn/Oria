import { act, create, type HostNode, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppSettings } from '../../src/types';
import { useSidebarStore } from '../../src/widgets/codex-shell/model/useSidebarStore';
import { SidebarContent } from '../../src/widgets/codex-shell/ui/SidebarContent';

/**
 * R12-D03: the early history-page sidebar rendered the raw IPC cause under
 * "Projects could not be loaded" (`Error invoking remote method
 * 'oria-engine:list-profiles': Error: Hermes Gateway is not ready
 * (starting)`). The detail line must go through the same friendly mapping as
 * the composer rail — the starting-state example shows the starting-lifecycle
 * copy, never the raw invoke/handler string or the channel name.
 */
const LIST_PROFILES_STARTING_ENVELOPE =
  "Error invoking remote method 'oria-engine:list-profiles': Error: Hermes Gateway is not ready (starting)";

function contentProps(
  overrides: Partial<React.ComponentProps<typeof SidebarContent>> = {}
): React.ComponentProps<typeof SidebarContent> {
  return {
    sessions: [],
    profileHandoffWorkflows: [],
    projects: [],
    automations: [],
    connectionGroups: [],
    taskStatusBySessionId: {},
    subagentSummaryBySessionId: {},
    queuedTurnCountBySessionId: {},
    pausedTurnQueueBySessionId: {},
    currentSessionId: '',
    settings: { language: 'en' } as AppSettings,
    projectListState: { loadState: 'ready', error: null },
    onSelect: vi.fn(),
    onNew: vi.fn(),
    onContextMenu: vi.fn(),
    onProjectContextMenu: vi.fn(),
    onSelectProject: vi.fn(),
    onCreateProject: vi.fn(),
    ...overrides,
  };
}

function text(node: HostNode): string {
  return node.children.map((child) => (typeof child === 'string' ? child : text(child))).join('');
}

function renderErrorCard(
  language: 'en' | 'zh',
  error: string | null
): { card: HostNode; renderer: RenderedTree } {
  let renderer!: RenderedTree;
  act(() => {
    renderer = create(
      <SidebarContent
        {...contentProps({
          settings: { language } as AppSettings,
          projectListState: { loadState: 'error', error, onRetry: vi.fn() },
        })}
      />
    );
  });
  return {
    card: renderer.root.findByProps({ 'data-sidebar-project-list-state': 'error' }),
    renderer,
  };
}

let renderer: RenderedTree | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useSidebarStore.setState({
    organizeMode: 'projects',
    collapsedGroups: {},
    collapsedSections: {},
    isActivityMode: false,
    activityFilter: 'all',
    chatSearchOpen: false,
    threadSortKey: 'updated_at',
  });
});

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  vi.unstubAllGlobals();
});

describe('sidebar project load error detail (R12-D03)', () => {
  it('shows the friendly starting copy for the r12 list-profiles envelope, never raw IPC (en)', () => {
    const { card, renderer: rendered } = renderErrorCard('en', LIST_PROFILES_STARTING_ENVELOPE);
    renderer = rendered;
    const detail = text(card);

    expect(detail).toContain('Oria Core is starting. Please wait.');
    expect(detail).not.toContain('Error invoking remote method');
    expect(detail).not.toContain('oria-engine:list-profiles');
    expect(detail).not.toContain('oria-engine:');
    expect(detail).not.toContain('list-profiles');
    expect(detail).not.toContain('is not ready');
  });

  it('shows the friendly starting copy in zh too (R12-D03)', () => {
    const { card, renderer: rendered } = renderErrorCard('zh', LIST_PROFILES_STARTING_ENVELOPE);
    renderer = rendered;
    const detail = text(card);

    expect(detail).toContain('Oria Core 正在启动，请稍候。');
    expect(detail).not.toContain('Error invoking remote method');
    expect(detail).not.toContain('oria-engine:');
    expect(detail).not.toContain('list-profiles');
  });

  it('keeps authored business details readable with only the wrapper stripped', () => {
    const { card, renderer: rendered } = renderErrorCard(
      'en',
      "Error invoking remote method 'oria-engine:send-message': Error: Renderer 3 is not authorized for Hermes session abc"
    );
    renderer = rendered;
    const detail = text(card);

    expect(detail).toContain('Renderer 3 is not authorized for Hermes session abc');
    expect(detail).not.toContain('Error invoking remote method');
    expect(detail).not.toContain('oria-engine:');
  });
});
