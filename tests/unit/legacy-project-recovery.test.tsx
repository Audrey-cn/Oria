import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectItem } from '../../src/entities/session';
import { useProjectController } from '../../src/modules/chat-shell/hooks/useProjectController';

describe('legacy project recovery', () => {
  let renderer: RenderedTree | undefined;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.unstubAllGlobals();
  });

  function mountController({ selectedPath }: { selectedPath?: string }) {
    const created: ProjectItem = {
      id: 'created-project',
      name: 'recovered',
      rootPath: '/repo/recovered',
      description: 'Workspace folder',
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    const selectWorkspace = vi.fn().mockResolvedValue(selectedPath);
    vi.stubGlobal('window', { electronAPI: { filesystem: { selectWorkspace } } });
    const db = {
      getProjects: vi.fn().mockResolvedValue([]),
      createProject: vi.fn().mockImplementation(async (input: { rootPath: string }) => ({
        ...created,
        rootPath: input.rootPath,
      })),
      touchProject: vi.fn(),
      deleteProject: vi.fn(),
    };
    const createSession = vi.fn();
    let latest!: ReturnType<typeof useProjectController>;
    function Harness() {
      latest = useProjectController({
        db: db as Parameters<typeof useProjectController>[0]['db'],
        sessions: [],
        createSession,
        onSessionChange: vi.fn(),
      });
      return null;
    }
    act(() => {
      renderer = create(<Harness />);
    });
    return {
      db,
      createSession,
      selectWorkspace,
      get latest() {
        return latest;
      },
    };
  }

  it('re-adds an exact recovered root without picker or empty conversation', async () => {
    const harness = mountController({});
    await act(async () => {
      await harness.latest.handleCreateProject({ rootPath: '/repo/recovered', profile: null });
    });

    expect(harness.selectWorkspace).not.toHaveBeenCalled();
    expect(harness.db.createProject).toHaveBeenCalledWith(
      expect.objectContaining({ rootPath: '/repo/recovered', name: 'recovered' })
    );
    expect(harness.createSession).not.toHaveBeenCalled();
    expect(harness.latest.selectedProjectId).toBe('created-project');
  });

  it('keeps generic legacy add-project picker and new-conversation behavior', async () => {
    const harness = mountController({ selectedPath: '/repo/recovered' });
    await act(async () => {
      await harness.latest.handleCreateProject();
    });

    expect(harness.selectWorkspace).toHaveBeenCalledOnce();
    expect(harness.db.createProject).toHaveBeenCalledWith(
      expect.objectContaining({ rootPath: '/repo/recovered' })
    );
    expect(harness.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'created-project', workspaceKind: 'project' })
    );
  });
});
