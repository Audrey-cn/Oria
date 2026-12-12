import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ArtifactsSettingsSection } from '../../src/modules/oria-shell/components/ArtifactsSettingsSection';
import {
  ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY,
  writeOriaCoreSidebarSessions,
} from '../../src/modules/oria-shell/model/oriaCoreSidebarBootstrapCache';
import { useArtifactRegistry } from '../../src/stores/useArtifactRegistry';

type ListedSession = Awaited<ReturnType<ElectronAPI['oriaCore']['listSessions']>>[number];

function session(
  sessionId: string,
  title: string | null,
  profile: string | null = null,
  archived = false
): ListedSession {
  return {
    sessionId,
    storedSessionId: sessionId,
    parentSessionId: null,
    title,
    workspaceKind: 'projectless',
    projectId: null,
    cwd: null,
    profile,
    updatedAt: null,
    pinned: false,
    source: 'desktop',
    archived,
    semanticArchive: null,
  };
}

function addArtifact(sessionId: string) {
  useArtifactRegistry
    .getState()
    .upsert(sessionId, { kind: 'code', language: 'python', title: 'Example' }, 'print(1)');
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.removeItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY);
  useArtifactRegistry.getState().clear();
});

describe('Hermes artifacts settings', () => {
  it('uses the negotiated default scope even when profile enumeration fails', async () => {
    addArtifact('title');
    const listSessions = vi.fn(async () => [session('title', 'Known title')]);
    const getIpcProtocol = vi.fn(async () => ({
      version: 1,
      capabilities: { nullableSessionListProfile: false },
    }));
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        getIpcProtocol,
        listProfiles: vi.fn().mockRejectedValue(new Error('offline')),
        listSessions,
      },
    });
    render(<ArtifactsSettingsSection language="en" />);
    expect(await screen.findByText('Known title')).toBeTruthy();
    expect(getIpcProtocol).toHaveBeenCalledOnce();
    expect(listSessions.mock.calls).toEqual([
      [{ profile: 'default', archived: 'exclude' }],
      [{ profile: 'default', archived: 'only' }],
    ]);
  });

  it('shows session titles across profiles and falls back for unresolved titles', async () => {
    const activeId = 'session-12345678';
    const archivedId = `hermes-profile:research:${activeId}`;
    const untitledId = 'session-87654321';
    const missingId = 'session-00000000';
    for (const id of [activeId, archivedId, untitledId, missingId]) addArtifact(id);

    const listSessions: ElectronAPI['oriaCore']['listSessions'] = async (options) => {
      if (options?.profile === 'research') {
        return options.archived === 'only'
          ? [session(activeId, 'Archived research', 'research', true)]
          : [];
      }
      if (options?.profile === 'offline') throw new Error('Profile unavailable');
      return options?.archived === 'exclude'
        ? [session(activeId, '  Launch analysis  '), session(untitledId, '  ')]
        : [];
    };
    vi.stubGlobal('electronAPI', {
      oriaCore: { listProfiles: async () => ['research', 'offline'], listSessions },
    });
    const { container } = render(<ArtifactsSettingsSection language="en" />);
    const group = (id: string) =>
      within(container.querySelector(`[data-artifact-session="${id}"]`)!);

    await group(activeId).findByText('Launch analysis');
    expect(group(archivedId).getByText('Archived research')).toBeTruthy();
    expect(group(untitledId).getByText('#87654321')).toBeTruthy();
    expect(group(missingId).getByText('#00000000')).toBeTruthy();
    expect(group(activeId).queryByText('#12345678')).toBeNull();
  });

  it('uses known sidebar metadata when the session service is unavailable', async () => {
    const id = 'session-12345678';
    addArtifact(id);
    writeOriaCoreSidebarSessions([session(id, 'Last known title')]);
    const listSessions = vi.fn().mockRejectedValue(new Error('Gateway unavailable'));
    vi.stubGlobal('electronAPI', { oriaCore: { listProfiles: async () => [], listSessions } });

    render(<ArtifactsSettingsSection language="en" />);

    expect(await screen.findByText('Last known title')).toBeTruthy();
  });
});
