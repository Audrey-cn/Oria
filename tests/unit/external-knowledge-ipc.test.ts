// @vitest-environment node
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { registerKnowledgeIpcHandlers } from '../../electron/ipc/knowledge.ipc';
import { createKnowledgeSourcesApi } from '../../electron/preload-api/knowledge-sources';

const desktop = vi.hoisted(() => {
  const windows = [1, 2, 3].map((id) => ({
    isDestroyed: () => false,
    webContents: { id, isDestroyed: () => false, send: vi.fn() },
  }));
  return {
    handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
    getPath: vi.fn(),
    showOpenDialog: vi.fn(),
    windows,
  };
});

vi.mock('electron', () => ({
  app: { getPath: desktop.getPath },
  ipcMain: { handle: (name: string, fn: never) => desktop.handlers.set(name, fn) },
  BrowserWindow: {
    getAllWindows: () => desktop.windows,
    fromWebContents: () => desktop.windows[0],
  },
  dialog: { showOpenDialog: desktop.showOpenDialog },
}));
vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: (id: number) => ({ type: id === 3 ? 'thread' : 'main' }),
  },
}));

let base: string;
let data: string;
let root: string;
let allowed = true;
const makeApi = (id: number) =>
  createKnowledgeSourcesApi({
    invoke: (channel: string, ...args: unknown[]) =>
      desktop.handlers.get(channel)!({ sender: { id } }, ...args),
  } as never);

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'oria-knowledge-ipc-')));
  data = path.join(base, 'userData');
  const home = path.join(data, 'home');
  vi.stubEnv('ORIA_ENGINE_HOME', home);
  await mkdir(path.join(home, 'profiles', 'work'), { recursive: true });
  root = path.join(base, 'My Notes');
  await mkdir(root);
  await writeFile(path.join(root, 'example.md'), 'hello');
  desktop.getPath.mockReturnValue(data);
  desktop.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [root] });
  allowed = true;
  registerKnowledgeIpcHandlers(() => {
    if (!allowed) throw new Error('Main window required');
  });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  await rm(base, { recursive: true, force: true });
});

it('checks main-window authorization for all knowledge operations and again after the native picker', async () => {
  allowed = false;
  for (const handler of desktop.handlers.values()) {
    await expect(handler({ sender: { id: 3 } }, null)).rejects.toThrow('Main window required');
  }
  expect(desktop.showOpenDialog).not.toHaveBeenCalled();
  allowed = true;
  desktop.showOpenDialog.mockImplementationOnce(async () => {
    allowed = false;
    return { canceled: false, filePaths: [root] };
  });
  await expect(makeApi(1).preview('work')).rejects.toThrow('request rejected');
});

it('round-trips the preload contract, notifies only main windows and never broadcasts paths or text', async () => {
  const api = makeApi(1);
  const canceled = (await api.preview('work'))!;
  await api.discard(canceled.token);
  await expect(api.attach('work', canceled.token, false)).rejects.toThrow();
  const draft = (await api.preview('work'))!;
  await makeApi(2).discard(draft.token);
  expect(desktop.showOpenDialog).toHaveBeenCalledWith(
    desktop.windows[0],
    expect.objectContaining({ properties: expect.arrayContaining(['openDirectory']) })
  );
  expect(await api.list('work')).toEqual([]);
  await expect(makeApi(2).attach('work', draft.token, false)).rejects.toThrow();
  const source = await api.attach('work', draft.token, true);
  expect(await makeApi(2).list('work')).toEqual([source]);
  expect(await api.search('work', source.id, 'hello')).toMatchObject({ paths: ['example.md'] });
  expect((await api.read('work', source.id, 'example.md')).text).toBe('hello');
  expect(await api.create('work', source.id, 'next', 'next note')).toBe('next.md');
  await api.detach('work', source.id);
  expect(await api.list('work')).toEqual([]);
  expect(await readFile(path.join(root, 'next.md'), 'utf8')).toBe('next note');
  for (const win of desktop.windows.slice(0, 2)) {
    expect(win.webContents.send.mock.calls).toEqual(Array(3).fill(['knowledge:changed', 'work']));
  }
  expect(desktop.windows[2].webContents.send).not.toHaveBeenCalled();
  const on = vi.fn();
  const removeListener = vi.fn();
  const listener = vi.fn();
  const off = createKnowledgeSourcesApi({ on, removeListener } as never).onChanged(listener);
  const [name, notify] = on.mock.calls[0];
  notify({}, 'work');
  expect(listener).toHaveBeenCalledWith('work');
  off();
  expect(removeListener).toHaveBeenCalledWith('knowledge:changed', notify);
  expect(name).toBe('knowledge:changed');
});

it('logs only fixed knowledge failure categories, with no folder or token data', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    for (const [code, reason] of [
      ['EACCES', 'permission'],
      ['SQLITE_CORRUPT', 'index-corrupt'],
      ['private', 'unavailable'],
    ]) {
      desktop.showOpenDialog.mockRejectedValueOnce(
        Object.assign(new Error(root), { code, name: root })
      );
      await expect(makeApi(1).preview('work')).rejects.toThrow('request rejected');
      expect(warn).toHaveBeenLastCalledWith('[knowledge] request failed', {
        action: 'preview',
        reason,
      });
    }
    await expect(makeApi(1).attach('work', 'secret-token', false)).rejects.toThrow(
      'request rejected'
    );
    expect(warn).toHaveBeenLastCalledWith('[knowledge] request failed', {
      action: 'attach',
      reason: 'selection-expired',
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(root);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-token');
  } finally {
    warn.mockRestore();
  }
});
