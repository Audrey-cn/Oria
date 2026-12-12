import { afterEach, describe, expect, it } from 'vitest';
import {
  buildSidebarPersistedState,
  migrateSidebarPersistedState,
  useSidebarStore,
} from '../../src/widgets/codex-shell/model/useSidebarStore';

describe('sidebar task filter store', () => {
  afterEach(() => {
    useSidebarStore.setState({
      activityFilter: 'all',
      isActivityMode: false,
      agentDisplayMode: 'all',
    });
  });

  // Production break caught: restoring the old filter as ordinary sidebar state can reopen a
  // filtered sidebar instead of the pinned/project/Recent presentation after launch.
  it('defaults Activity to closed with all selected and changes it only in memory', () => {
    expect(useSidebarStore.getState().activityFilter).toBe('all');
    expect(useSidebarStore.getState().isActivityMode).toBe(false);
    expect(useSidebarStore.getState().agentDisplayMode).toBe('all');

    useSidebarStore.getState().openActivity('needs-attention');

    expect(useSidebarStore.getState().activityFilter).toBe('needs-attention');
    expect(useSidebarStore.getState().isActivityMode).toBe(true);

    useSidebarStore.getState().closeActivity();

    expect(useSidebarStore.getState().activityFilter).toBe('needs-attention');
    expect(useSidebarStore.getState().isActivityMode).toBe(false);
  });

  it('updates and persists the Agent sidebar display mode', () => {
    useSidebarStore.getState().setAgentDisplayMode('filter');
    expect(useSidebarStore.getState().agentDisplayMode).toBe('filter');

    const persisted = buildSidebarPersistedState(useSidebarStore.getState());
    expect(persisted).toHaveProperty('agentDisplayMode', 'filter');
  });

  it('does not persist transient Activity mode or its filter selection', () => {
    const persisted = buildSidebarPersistedState({
      ...useSidebarStore.getState(),
      activityFilter: 'needs-attention',
      isActivityMode: true,
    });

    expect(persisted).not.toHaveProperty('activityFilter');
    expect(persisted).not.toHaveProperty('isActivityMode');
    expect(persisted).not.toHaveProperty('taskFilter');
  });

  it('drops every stale Activity or task filter field left by older sidebar state', () => {
    const migrated = migrateSidebarPersistedState(
      {
        organizeMode: 'projects',
        taskFilter: 'needs-attention',
        activityFilter: 'running',
        isActivityMode: true,
        collapsedGroups: { project: true },
      },
      0
    );

    expect(migrated).toMatchObject({
      organizeMode: 'projects',
      collapsedGroups: { project: true },
    });
    expect(migrated).not.toHaveProperty('taskFilter');
    expect(migrated).not.toHaveProperty('activityFilter');
    expect(migrated).not.toHaveProperty('isActivityMode');
  });

  it('normalizes an invalid persisted Agent display mode to all', () => {
    const migrated = migrateSidebarPersistedState(
      {
        organizeMode: 'projects',
        agentDisplayMode: 'invalid',
        collapsedGroups: {},
      },
      2
    );

    expect(migrated).toMatchObject({ agentDisplayMode: 'all' });
  });

  it('migrates the retired Connections organization mode back to Projects', () => {
    expect(
      migrateSidebarPersistedState(
        {
          organizeMode: 'connections',
          collapsedGroups: {},
        },
        1
      )
    ).toMatchObject({ organizeMode: 'projects' });
  });
});
