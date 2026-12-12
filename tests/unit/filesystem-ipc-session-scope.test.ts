import { EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  trashItem: vi.fn(),
  createWatch: vi.fn(),
  invalidate: vi.fn(),
  appData: '',
}));

vi.mock('electron', () => ({
  app: { getPath: () => harness.appData, on: vi.fn() },
  BrowserWindow: { fromWebContents: () => ({ isDestroyed: () => false }) },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      harness.handlers.set(channel, handler),
  },
  shell: { trashItem: harness.trashItem },
}));
vi.mock('chokidar', () => ({ watch: harness.createWatch }));
vi.mock('@electron/modules/git-panel/service', () => ({
  gitPanelService: { invalidateRootCaches: harness.invalidate },
}));

import { registerFilesystemIpcHandlers } from '@electron/ipc/filesystem.ipc';
import { closePreviewWatchers, registerPreviewWatchIpc } from '@electron/modules/preview-watch/ipc';
import { windowRegistryService } from '@electron/modules/window-registry';
import { bindSessionWorkspaceRoot } from '@electron/modules/workspace-fs/root-registry';

class Sender extends EventEmitter {
  destroyed = false;
  send = vi.fn();
  isDestroyed = () => this.destroyed;

  constructor(readonly id: number) {
    super();
  }

  destroy() {
    this.destroyed = true;
    this.emit('destroyed');
  }
}

let sandbox: string;
let project: string;
let active: string;
let primary: Sender;
let secondary: Sender;
let watcher: EventEmitter & { close: ReturnType<typeof vi.fn> };

async function invoke(channel: string, sender: Sender, ...args: unknown[]) {
  return harness.handlers.get(channel)!({ sender }, ...args);
}

beforeEach(async () => {
  vi.clearAllMocks();
  sandbox = await realpath(await mkdtemp(path.join(tmpdir(), 'oria-filesystem-scope-')));
  project = path.join(sandbox, 'project');
  active = path.join(sandbox, 'active');
  harness.appData = path.join(sandbox, 'app-data');
  await Promise.all([project, active, harness.appData].map((root) => mkdir(root)));
  primary = new Sender(701);
  secondary = new Sender(702);
  windowRegistryService.register('r1-primary', primary.id, 'main');
  windowRegistryService.register('r1-secondary', secondary.id, 'thread', 'other');
  await bindSessionWorkspaceRoot(primary as unknown as WebContents, 'project', project);
  await bindSessionWorkspaceRoot(primary as unknown as WebContents, 'active', active);
  await bindSessionWorkspaceRoot(secondary as unknown as WebContents, 'project', project);
  await bindSessionWorkspaceRoot(secondary as unknown as WebContents, 'other', active);
  watcher = Object.assign(new EventEmitter(), { close: vi.fn().mockResolvedValue(undefined) });
  harness.createWatch.mockReturnValue(watcher);
  registerFilesystemIpcHandlers();
  registerPreviewWatchIpc();
});

afterEach(async () => {
  primary.destroy();
  secondary.destroy();
  closePreviewWatchers();
  windowRegistryService.unregister('r1-primary');
  windowRegistryService.unregister('r1-secondary');
  vi.useRealTimers();
  await rm(sandbox, { recursive: true, force: true });
});

describe('filesystem IPC session scope', () => {
  it('scopes reads, mkdir, rename, delete and trash to the explicit session', async () => {
    const file = path.join(project, 'notes.txt');
    await writeFile(file, 'project text');
    await expect(invoke('filesystem:readFile', primary, file)).resolves.toMatchObject({
      success: false,
    });
    await expect(invoke('filesystem:readFile', primary, file, 'project')).resolves.toEqual({
      success: true,
      content: 'project text',
    });
    for (const [name, ...args] of [
      ['readFile', file],
      ['createDirectory', path.join(project, 'new')],
      ['renamePath', file, 'changed.txt'],
      ['deleteFile', file],
      ['trashPath', file],
    ]) {
      await expect(
        invoke(`filesystem:${name}`, secondary, ...args, 'project')
      ).resolves.toMatchObject({ success: false });
    }
    await expect(
      invoke('filesystem:createDirectory', primary, path.join(project, 'new'), 'project')
    ).resolves.toEqual({ success: true });
    const renamed = path.join(project, 'changed.txt');
    await expect(
      invoke('filesystem:renamePath', primary, file, 'changed.txt', 'project')
    ).resolves.toEqual({ success: true, path: renamed });
    await expect(invoke('filesystem:trashPath', primary, renamed, 'project')).resolves.toEqual({
      success: true,
    });
    expect(harness.trashItem).toHaveBeenCalledExactlyOnceWith(renamed);
    await expect(invoke('filesystem:deleteFile', primary, renamed, 'project')).resolves.toEqual({
      success: true,
    });
    await expect(readFile(renamed)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects move escapes, collisions and recursive moves and permits files and directories', async () => {
    const folder = path.join(project, 'folder');
    const child = path.join(folder, 'child');
    const destination = path.join(project, 'destination');
    const file = path.join(project, 'notes.txt');
    const destinationFile = path.join(destination, 'notes.txt');
    const escape = path.join(project, 'escape');
    await mkdir(child, { recursive: true });
    await mkdir(destination);
    await symlink(active, escape, 'dir');
    await writeFile(file, 'original');
    await writeFile(destinationFile, 'existing');
    for (const [source, target] of [
      [file, destination],
      [file, active],
      [file, escape],
      [folder, child],
      [folder, folder],
      [project, destination],
    ]) {
      await expect(
        invoke('filesystem:movePath', primary, source, target, 'project')
      ).resolves.toMatchObject({ ok: false });
    }
    expect(await readFile(destinationFile, 'utf8')).toBe('existing');
    await rm(destinationFile);
    await symlink(path.join(sandbox, 'missing'), destinationFile);
    await expect(
      invoke('filesystem:movePath', primary, file, destination, 'project')
    ).resolves.toMatchObject({ ok: false });
    await rm(destinationFile);
    await expect(
      invoke('filesystem:movePath', secondary, file, destination, 'project')
    ).resolves.toMatchObject({ ok: false });
    await expect(
      invoke('filesystem:movePath', primary, file, destination, 'project')
    ).resolves.toEqual({ ok: true, newPath: destinationFile });
    await expect(
      invoke('filesystem:movePath', primary, folder, destination, 'project')
    ).resolves.toEqual({ ok: true, newPath: path.join(destination, 'folder') });
    expect(await readFile(destinationFile, 'utf8')).toBe('original');
  });

  it('authorizes content search and rejects a replaced session root', async () => {
    await writeFile(path.join(project, 'data'), 'workspace needle');
    await expect(
      invoke('filesystem:searchContent', primary, project, 'needle', undefined, 'project')
    ).resolves.toMatchObject({ ok: true, matches: [{ relativePath: 'data' }] });
    await expect(
      invoke('filesystem:searchContent', secondary, project, 'needle', undefined, 'project')
    ).resolves.toMatchObject({ ok: false, matches: [] });
    await expect(
      invoke('filesystem:searchContent', primary, project, 'needle', { sessionId: 'project' })
    ).resolves.toMatchObject({ ok: true, matches: [{ relativePath: 'data' }] });
    await expect(
      invoke(
        'filesystem:searchContent',
        primary,
        project,
        'needle',
        { sessionId: 'project' },
        'active'
      )
    ).resolves.toMatchObject({ ok: false, matches: [] });
    await rm(project, { recursive: true });
    await symlink(active, project, 'dir');
    await expect(
      invoke('filesystem:searchContent', primary, project, 'needle', undefined, 'project')
    ).resolves.toMatchObject({ ok: false, matches: [] });
  });

  it('batches and bounds watcher events, invalidates Git caches, and isolates window ownership', async () => {
    vi.useFakeTimers();
    await expect(
      invoke('filesystem:watchWorkspace', secondary, project, 'project')
    ).resolves.toMatchObject({ ok: false });
    const result = (await invoke('filesystem:watchWorkspace', primary, project, 'project')) as {
      watchId: string;
    };
    expect(result.watchId).toEqual(expect.any(String));
    expect(harness.createWatch).toHaveBeenCalledWith(
      project,
      expect.objectContaining({
        ignoreInitial: true,
        followSymlinks: false,
      })
    );
    await expect(invoke('filesystem:unwatchWorkspace', secondary, result.watchId)).resolves.toEqual(
      { ok: false }
    );
    watcher.emit('all', 'change', path.join(project, 'node_modules', 'ignored'));
    const paths = Array.from({ length: 53 }, (_, index) => path.join(project, `file-${index}`));
    for (const changed of [paths[0], ...paths]) watcher.emit('all', 'change', changed);
    await vi.advanceTimersByTimeAsync(249);
    expect(primary.send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.invalidate).toHaveBeenCalledExactlyOnceWith(project);
    expect(primary.send).toHaveBeenCalledExactlyOnceWith('filesystem:workspace-changed', {
      watchId: result.watchId,
      rootPath: project,
      paths: paths.slice(0, 50),
    });
    expect(secondary.send).not.toHaveBeenCalled();
    watcher.emit('all', 'change', paths[0]);
    primary.destroy();
    await vi.advanceTimersByTimeAsync(250);
    expect(watcher.close).toHaveBeenCalledTimes(1);
    expect(primary.send).toHaveBeenCalledTimes(1);
  });

  it('watches nested file changes through chokidar polling and stops an owned watch', async () => {
    const { watch } = await vi.importActual<typeof import('chokidar')>('chokidar');
    const nested = path.join(project, 'nested');
    await mkdir(nested);
    const file = path.join(nested, 'notes.txt');
    await writeFile(file, 'first');
    harness.createWatch.mockImplementationOnce((root, options) =>
      watch(root, { ...options, usePolling: true, interval: 20 })
    );
    const started = (await invoke('filesystem:watchWorkspace', primary, project, 'project')) as {
      watchId: string;
    };
    const backend = harness.createWatch.mock.results[0].value;
    await once(backend, 'ready');
    await writeFile(file, 'second');
    await vi.waitFor(() =>
      expect(primary.send).toHaveBeenCalledWith('filesystem:workspace-changed', {
        watchId: started.watchId,
        rootPath: project,
        paths: [file],
      })
    );
    await expect(invoke('filesystem:unwatchWorkspace', primary, started.watchId)).resolves.toEqual({
      ok: true,
    });
    await expect(invoke('filesystem:unwatchWorkspace', primary, started.watchId)).resolves.toEqual({
      ok: false,
    });
  });

  it('invalidates the known workspace on tool completion even after the session loses its owner', async () => {
    const { registerOriaCoreGatewayEvents } =
      await import('@electron/modules/oria-engine/service-gateway-events');
    type Inputs = Parameters<typeof registerOriaCoreGatewayEvents>[0];
    type GatewayListener = Parameters<Inputs['supervisor']['onGatewayEvent']>[0];
    let receive: GatewayListener | undefined;
    registerOriaCoreGatewayEvents({
      supervisor: {
        onGatewayEvent: (listener: GatewayListener) => {
          receive = listener;
        },
        onStatus: vi.fn(),
      } as unknown as Inputs['supervisor'],
      vault: undefined,
      listeners: new Map(),
      liveSessionTargets: new Map(),
      sessionWorkspaceKinds: new Map(),
      sessionCwds: new Map([['public', project]]),
      owners: new Map(),
      liveSessionProfileParams: () => ({}),
      liveToPublicSessions: new Map([['live', new Set(['public'])]]),
      getActiveSemanticOperation: () => null,
      publicToLiveSession: new Map([['public', 'live']]),
      modelConfirmations: new Map(),
      executionGenerations: new Map(),
      activeTurns: new Set(),
      listedManagedOwners: new Map(),
      sessionProfiles: new Map(),
      createdPublicToStoredSession: new Map(),
      invalidateProfileHandoff: vi.fn(),
    });
    receive!({ type: 'tool.complete', session_id: 'unknown', payload: {} });
    expect(harness.invalidate).not.toHaveBeenCalled();
    receive!({ type: 'tool.complete', session_id: 'live', payload: {} });
    expect(harness.invalidate).toHaveBeenCalledExactlyOnceWith(project);
  });

  it('forwards session arguments and subscribes to workspace changes through preload', async () => {
    const { createFilesystemApi } = await import('@electron/preload-api/filesystem');
    const bridge = Object.assign(new EventEmitter(), {
      invoke: vi.fn().mockResolvedValue({ ok: true }),
    });
    const api = createFilesystemApi(bridge as never);
    await api.readFile('/project/file', 'project');
    await api.createDirectory('/project/new-dir', 'project');
    await api.renamePath('/project/file', 'new-name', 'project');
    await api.deleteFile('/project/file', 'project');
    await api.trashPath('/project/file', 'project');
    await api.movePath('/project/file', '/project/new-dir', 'project');
    await api.searchContent('/project', 'needle', { sessionId: 'project' });
    await api.watchWorkspace('/project', 'project');
    await api.unwatchWorkspace('watch');
    expect(bridge.invoke.mock.calls).toEqual([
      ['filesystem:readFile', '/project/file', 'project'],
      ['filesystem:createDirectory', '/project/new-dir', 'project'],
      ['filesystem:renamePath', '/project/file', 'new-name', 'project'],
      ['filesystem:deleteFile', '/project/file', 'project'],
      ['filesystem:trashPath', '/project/file', 'project'],
      ['filesystem:movePath', '/project/file', '/project/new-dir', 'project'],
      ['filesystem:searchContent', '/project', 'needle', { sessionId: 'project' }, undefined],
      ['filesystem:watchWorkspace', '/project', 'project'],
      ['filesystem:unwatchWorkspace', 'watch'],
    ]);
    const callback = vi.fn();
    const unsubscribe = api.onWorkspaceFsChanged(callback);
    const payload = { watchId: 'watch', rootPath: '/project', paths: ['/project/file'] };
    bridge.emit('filesystem:workspace-changed', {}, payload);
    unsubscribe();
    bridge.emit('filesystem:workspace-changed', {}, payload);
    expect(callback).toHaveBeenCalledExactlyOnceWith(payload);
  });

  it('limits preview watches to workspace, app data, and paths authorized for the sender session', async () => {
    const projectFile = path.join(project, 'notes.txt');
    const appFile = path.join(harness.appData, 'preview.txt');
    const outside = path.join(sandbox, 'outside.txt');
    const escape = path.join(active, 'link.txt');
    await Promise.all([projectFile, appFile, outside].map((file) => writeFile(file, 'preview')));
    await symlink(outside, escape);
    await expect(
      invoke('preview-watch:file', primary, pathToFileURL(appFile).href)
    ).resolves.toMatchObject({ ok: true });
    await expect(
      invoke('preview-watch:file', primary, projectFile, 'project')
    ).resolves.toMatchObject({ ok: true });
    await expect(
      invoke('preview-watch:file', secondary, projectFile, 'project')
    ).resolves.toMatchObject({ ok: false });
    await expect(invoke('preview-watch:file', primary, escape)).resolves.toMatchObject({
      ok: false,
    });
    await expect(invoke('preview-watch:directory', primary, '/')).resolves.toMatchObject({
      ok: false,
    });
    await expect(invoke('preview-watch:directory', primary, active)).resolves.toMatchObject({
      ok: true,
    });
  });
});
