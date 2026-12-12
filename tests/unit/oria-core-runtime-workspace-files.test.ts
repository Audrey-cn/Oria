import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  OriaCoreGatewayEvent,
  OriaCoreRuntimeStatus,
} from '../../electron/modules/oria-engine';
import { createOriaCoreRuntimeService } from '../../electron/modules/oria-engine/service';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function stubSupervisor() {
  const status: OriaCoreRuntimeStatus = {
    state: 'ready',
    version: 'fixture-version',
    commit: 'fixture-commit',
  };
  return {
    start: vi.fn(async () => status),
    getStatus: vi.fn(() => status),
    request: vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'session.create')
        return {
          session_id: 's1',
          stored_session_id: 's1',
          workspace_kind: params.workspace_kind,
          project_id: params.project_id,
          cwd: params.cwd,
          info: { cwd: params.cwd },
        };
      if (method === 'commands.catalog') {
        return {
          pairs: [
            ['/help', 'Show help'],
            ['/clean', 'Clean workspace'],
          ],
          categories: [{ name: 'Basics', pairs: [['/help', 'Show help']] }],
          skills: { '/clean': { usage: 3, origin: 'local' } },
        };
      }
      return { accepted: true };
    }),
    stop: vi.fn(async () => undefined),
    onGatewayEvent(_listener: (event: OriaCoreGatewayEvent) => void) {
      return () => undefined;
    },
    onStatus(_listener: (status: OriaCoreRuntimeStatus) => void) {
      return () => undefined;
    },
  };
}

async function seededWorkspace() {
  const root = await mkdtemp(path.join(tmpdir(), 'newcc-hub-files-'));
  tempDirs.push(root);
  await mkdir(path.join(root, 'src', 'widgets'), { recursive: true });
  await mkdir(path.join(root, '.git'), { recursive: true });
  await writeFile(path.join(root, 'src', 'main.ts'), 'export {};\n');
  await writeFile(path.join(root, 'src', 'widgets', 'InputArea.tsx'), 'export {};\n');
  await writeFile(path.join(root, 'package.json'), '{}\n');
  await writeFile(path.join(root, '.hidden'), 'secret\n');
  return root;
}

describe('OriaCoreRuntimeService slash catalog', () => {
  it('stops a catalog read when the active profile lookup was canceled during quit', async () => {
    const { OriaCoreShutdownError } =
      await import('../../electron/modules/oria-engine/shutdown-error');
    const supervisor = stubSupervisor();
    const cancellation = new OriaCoreShutdownError();
    supervisor.request.mockRejectedValueOnce(cancellation);
    const service = createOriaCoreRuntimeService(supervisor);
    await expect(service.listSlashCommands(1, { profile: null })).rejects.toBe(cancellation);
    expect(supervisor.request).toHaveBeenCalledOnce();
  });

  it('lists commands through the commands.catalog RPC', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor());
    const catalog = await service.listSlashCommands(1, { profile: null });
    expect(catalog.commands.map((entry) => entry.command)).toEqual(['/help', '/clean']);
    expect(catalog.commands[1]).toMatchObject({ kind: 'skill', usage: 3 });
  });
});

describe('OriaCoreRuntimeService workspace file listing', () => {
  it('requires session ownership', async () => {
    const root = await seededWorkspace();
    const supervisor = stubSupervisor();
    const service = createOriaCoreRuntimeService(supervisor);
    await service.createSession(1, { workspaceKind: 'project', projectId: root, cwd: root });
    await expect(service.listWorkspaceFiles(2, { sessionId: 's1', prefix: '' })).rejects.toThrow(
      /does not own/
    );
  });

  it('lists workspace root entries, hiding dotfiles and sorting folders first', async () => {
    const root = await seededWorkspace();
    const supervisor = stubSupervisor();
    const service = createOriaCoreRuntimeService(supervisor);
    await service.createSession(1, { workspaceKind: 'project', projectId: root, cwd: root });

    const rows = await service.listWorkspaceFiles(1, { sessionId: 's1', prefix: '' });
    expect(rows).toEqual([
      { relativePath: 'src', isDirectory: true },
      { relativePath: 'package.json', isDirectory: false },
    ]);
  });

  it('browses a folder with a trailing-slash prefix and filters a partial tail', async () => {
    const root = await seededWorkspace();
    const supervisor = stubSupervisor();
    const service = createOriaCoreRuntimeService(supervisor);
    await service.createSession(1, { workspaceKind: 'project', projectId: root, cwd: root });

    const browse = await service.listWorkspaceFiles(1, { sessionId: 's1', prefix: 'src/' });
    expect(browse.map((row) => row.relativePath)).toEqual(['src/widgets', 'src/main.ts']);

    const filtered = await service.listWorkspaceFiles(1, { sessionId: 's1', prefix: 'src/mai' });
    expect(filtered.map((row) => row.relativePath)).toEqual(['src/main.ts']);
  });

  it('refuses traversal segments', async () => {
    const root = await seededWorkspace();
    const supervisor = stubSupervisor();
    const service = createOriaCoreRuntimeService(supervisor);
    await service.createSession(1, { workspaceKind: 'project', projectId: root, cwd: root });

    await expect(
      service.listWorkspaceFiles(1, { sessionId: 's1', prefix: '../' })
    ).resolves.toEqual([]);
    await expect(
      service.listWorkspaceFiles(1, { sessionId: 's1', prefix: 'src/../../' })
    ).resolves.toEqual([]);
  });
});
