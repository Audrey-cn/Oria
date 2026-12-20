import { EventEmitter } from 'node:events';
import type { FSWatcher, WatchListener, WatchOptions } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type TestContext } from 'vitest';
import { createOriaCoreProfilesWatcher } from '../../electron/modules/oria-engine/profiles-watcher';
import { createOriaCoreRuntimeService } from '../../electron/modules/oria-engine/service';
import type { OriaCoreSupervisorPort } from '../../electron/modules/oria-engine/service-types';

const { watchMock } = vi.hoisted(() => ({ watchMock: vi.fn() }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, watch: watchMock, default: { ...actual, watch: watchMock } };
});

class WatchedDirectory extends EventEmitter {
  closed = false;
  constructor(
    readonly directory: string,
    readonly options: WatchOptions,
    private readonly listener: WatchListener<string>
  ) {
    super();
  }
  close = vi.fn(() => {
    this.closed = true;
  });
  change(filename: string | null, event: 'change' | 'rename' = 'change') {
    this.listener(event, filename);
  }
}

const roots: string[] = [];
const disposables: Array<{ dispose(): void }> = [];
let watched: WatchedDirectory[];

beforeEach(() => {
  watched = [];
  watchMock.mockReset().mockImplementation((directory, options, listener) => {
    const watcher = new WatchedDirectory(String(directory), options, listener);
    watched.push(watcher);
    return watcher as unknown as FSWatcher;
  });
});

afterEach(async () => {
  for (const disposable of disposables.splice(0)) disposable.dispose();
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function home(profiles = true) {
  const root = await mkdtemp(path.join(tmpdir(), 'newcc-profiles-watch-'));
  roots.push(root);
  if (profiles) await mkdir(path.join(root, 'profiles'));
  return root;
}

function current(directory: string) {
  const watcher = [...watched]
    .reverse()
    .find((candidate) => candidate.directory === directory && !candidate.closed);
  expect(watcher, `active watcher for ${directory}`).toBeDefined();
  return watcher!;
}

function createWatcher(root: string) {
  const watcher = createOriaCoreProfilesWatcher(root);
  disposables.push(watcher);
  return watcher;
}

async function enableNativeWatch(root: string, context: TestContext) {
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
  let failure: NodeJS.ErrnoException | undefined;
  let probe: FSWatcher | undefined;
  try {
    probe = fs.watch(root, { recursive: true, persistent: false }, () => undefined);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 50);
      probe!.once('error', (cause) => {
        failure = cause;
        clearTimeout(timer);
        resolve();
      });
    });
  } catch (cause) {
    failure = cause as NodeJS.ErrnoException;
  } finally {
    probe?.close();
  }
  if (failure) {
    expect([
      'EMFILE',
      'ENOSPC',
      'EPERM',
      'EACCES',
      'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM',
    ]).toContain(failure.code);
    context.skip(`Native fs.watch unavailable on this host: ${failure.code}`);
  }
  watchMock.mockImplementation(fs.watch);
}

function supervisor(): OriaCoreSupervisorPort {
  return {
    start: vi.fn(async () => ({
      state: 'stopped' as const,
      version: 'fixture',
      commit: 'fixture',
    })),
    getStatus: () => ({ state: 'stopped' as const, version: 'fixture', commit: 'fixture' }),
    request: vi.fn(async () => ({})) as OriaCoreSupervisorPort['request'],
    authorizeManagedWorktree: vi.fn(async () => ({})),
    stop: vi.fn(async () => undefined),
    onGatewayEvent: () => () => undefined,
    onStatus: () => () => undefined,
  };
}

describe('Hermes profiles watcher', () => {
  it('keeps startup database and scheduler writes out of profile invalidations', async () => {
    const root = await home();
    vi.useFakeTimers();
    const listener = vi.fn();
    createWatcher(root).onChange(listener);
    const profiles = current(path.join(root, 'profiles'));
    for (const file of [
      'state.db',
      'state.db-wal',
      'state.db-shm',
      'projects.db-journal',
      'cron',
      'cron/executions.db-wal',
      'cron/ticker_heartbeat',
      'cron/ticker_last_success',
      'cron/output',
      'runtime/bot_live_delivery',
      'audio_cache',
      'skills',
      'hooks',
      'image_cache',
      'pairing',
      'memories',
      'logs/curator',
      'cache/model_catalog.json',
    ]) {
      profiles.change('writer/' + file, 'rename');
      profiles.change(('writer/' + file).replaceAll('/', '\\'));
    }
    await vi.advanceTimersByTimeAsync(800);
    expect(listener).not.toHaveBeenCalled();
    for (const file of [
      'logs',
      'logs/config.yaml',
      'cache/SOUL.md',
      'writer/profile.yaml',
      'writer/.env',
      'writer/cron/jobs.json',
      'writer/hooks/custom.py',
      null,
    ]) {
      profiles.change(file, 'rename');
      await vi.advanceTimersByTimeAsync(400);
      expect(listener).toHaveBeenCalledTimes(1);
      listener.mockClear();
    }
  });

  it('debounces nested config and SOUL changes for 400ms after the last edit', async () => {
    const root = await home();
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const watcher = createWatcher(root);
    const listener = vi.fn();
    watcher.onChange(listener);
    const profiles = current(path.join(root, 'profiles'));
    expect(profiles.options).toMatchObject({ persistent: false, recursive: true });
    profiles.change('writer/config.yaml');
    await vi.advanceTimersByTimeAsync(300);
    profiles.change('writer/SOUL.md');
    await vi.advanceTimersByTimeAsync(399);
    expect(listener).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(listener.mock.calls).toEqual([[{ reason: 'fs-watch', timestamp: 1_700 }]]);
  });

  it('emits immediate mutation invalidations and respects unsubscribe', async () => {
    const root = await home();
    vi.useFakeTimers();
    vi.setSystemTime(2_000);
    const watcher = createWatcher(root);
    const listener = vi.fn();
    const unsubscribe = watcher.onChange(listener);
    watcher.notifyMutation();
    expect(listener.mock.calls).toEqual([[{ reason: 'mutation', timestamp: 2_000 }]]);
    unsubscribe();
    watcher.notifyMutation();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('discovers profiles created later and reattaches after directory replacement', async () => {
    const root = await home(false);
    vi.useFakeTimers();
    const watcher = createWatcher(root);
    const listener = vi.fn();
    watcher.onChange(listener);
    expect(watched).toHaveLength(1);
    const profilesPath = path.join(root, 'profiles');
    await mkdir(profilesPath);
    current(root).change('profiles', 'rename');
    const original = current(profilesPath);
    await rm(profilesPath, { recursive: true });
    current(root).change('profiles', 'rename');
    expect(original.closed).toBe(true);
    await mkdir(profilesPath);
    current(root).change('profiles', 'rename');
    expect(current(profilesPath)).not.toBe(original);
    current(profilesPath).change('writer/SOUL.md');
    await vi.advanceTimersByTimeAsync(400);
    expect(listener).toHaveBeenCalledWith({ reason: 'fs-watch', timestamp: expect.any(Number) });
    expect(watched.filter((candidate) => !candidate.closed)).toHaveLength(2);
  });

  it('follows late Hermes home creation from the closest existing ancestor', async () => {
    const root = await home(false);
    const nestedHome = path.join(root, 'new-home');
    createWatcher(nestedHome);
    expect(watched.map((candidate) => candidate.directory)).toEqual([root]);
    await mkdir(path.join(nestedHome, 'profiles'), { recursive: true });
    current(root).change('new-home', 'rename');
    expect(current(nestedHome)).toBeDefined();
    expect(current(path.join(nestedHome, 'profiles'))).toBeDefined();
    expect(watched[0].closed).toBe(true);
  });

  it('attaches profiles created immediately before the home guard registers', async () => {
    const root = await home(false);
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
    const profilesPath = path.join(root, 'profiles');
    const workingWatch = watchMock.getMockImplementation()!;
    watchMock.mockImplementation((directory, options, listener) => {
      if (directory === root) fs.mkdirSync(profilesPath);
      return workingWatch(directory, options, listener);
    });
    vi.useFakeTimers();
    const watcher = createWatcher(root);
    const listener = vi.fn();
    watcher.onChange(listener);
    current(profilesPath).change('writer/SOUL.md');
    await vi.advanceTimersByTimeAsync(400);
    expect(listener).toHaveBeenCalledWith({ reason: 'fs-watch', timestamp: expect.any(Number) });
  });

  it('reconciles home and profiles created in successive guard attachment gaps', async () => {
    const root = await home(false);
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
    const nestedHome = path.join(root, 'new-home');
    const profilesPath = path.join(nestedHome, 'profiles');
    const workingWatch = watchMock.getMockImplementation()!;
    watchMock.mockImplementation((directory, options, listener) => {
      if (directory === root) fs.mkdirSync(nestedHome);
      if (directory === nestedHome) fs.mkdirSync(profilesPath);
      return workingWatch(directory, options, listener);
    });
    vi.useFakeTimers();
    const watcher = createWatcher(nestedHome);
    const listener = vi.fn();
    watcher.onChange(listener);
    expect(current(nestedHome)).toBeDefined();
    current(profilesPath).change('writer/config.yaml');
    await vi.advanceTimersByTimeAsync(400);
    expect(listener).toHaveBeenCalledWith({ reason: 'fs-watch', timestamp: expect.any(Number) });
    expect(watched.filter((candidate) => !candidate.closed)).toHaveLength(2);
  });

  it.each(['ENOENT', 'EPERM', 'EMFILE'])(
    'contains synchronous %s failures and retries on parent events',
    async (code) => {
      const root = await home();
      const profilesPath = path.join(root, 'profiles');
      const workingWatch = watchMock.getMockImplementation()!;
      watchMock.mockImplementation((directory, options, listener) => {
        if (directory === profilesPath) throw Object.assign(new Error('watch failed'), { code });
        return workingWatch(directory, options, listener);
      });
      const watcher = createWatcher(root);
      const listener = vi.fn();
      watcher.onChange(listener);
      expect(() => watcher.notifyMutation()).not.toThrow();
      expect(listener).toHaveBeenCalledWith({ reason: 'mutation', timestamp: expect.any(Number) });
      watchMock.mockImplementation(workingWatch);
      current(root).change('profiles', 'rename');
      expect(current(profilesPath)).toBeDefined();
    }
  );

  it.each(['ENOENT', 'EPERM', 'EMFILE'])(
    'contains asynchronous %s failures and keeps parent recovery available',
    async (code) => {
      const root = await home();
      const profilesPath = path.join(root, 'profiles');
      createWatcher(root);
      const original = current(profilesPath);
      expect(() =>
        original.emit('error', Object.assign(new Error('watch failed'), { code }))
      ).not.toThrow();
      expect(original.closed).toBe(true);
      current(root).change('profiles', 'rename');
      expect(current(profilesPath)).not.toBe(original);
    }
  );

  it('recovers a failed home watcher through a temporary ancestor guard', async () => {
    const root = await home();
    createWatcher(root);
    const original = current(root);
    original.emit('error', Object.assign(new Error('directory unavailable'), { code: 'EPERM' }));
    expect(original.closed).toBe(true);
    const fallback = current(path.dirname(root));
    fallback.change(path.basename(root), 'rename');
    expect(current(root)).not.toBe(original);
    expect(fallback.closed).toBe(true);
    expect(watched.filter((candidate) => !candidate.closed)).toHaveLength(2);
  });

  it('closes all handles and cancels pending callbacks when disposed', async () => {
    const root = await home();
    vi.useFakeTimers();
    const watcher = createWatcher(root);
    const listener = vi.fn();
    watcher.onChange(listener);
    const profiles = current(path.join(root, 'profiles'));
    profiles.change('writer/config.yaml');
    watcher.dispose();
    watcher.dispose();
    watcher.notifyMutation();
    profiles.change('writer/SOUL.md');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(listener).not.toHaveBeenCalled();
    expect(watched.every((candidate) => candidate.close.mock.calls.length === 1)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('recovers missing macOS notifications after startup and coalesces delayed events', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
    try {
      const root = await home();
      const profiles = path.join(root, 'profiles');
      const profile = path.join(profiles, 'writer');
      await mkdir(profile);
      const config = path.join(profile, 'config.yaml');
      await writeFile(config, 'model: before');
      const watcher = createWatcher(root);
      const listener = vi.fn();
      const unsubscribe = watcher.onChange(listener);
      const waitForCount = (count: number) =>
        vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(count), { timeout: 3000 });

      // No native events until after both the initial and a later edit are recovered.
      await writeFile(config, 'model: after');
      await waitForCount(1);
      const soul = path.join(profile, 'SOUL.md');
      await writeFile(soul, 'first');
      await waitForCount(2);
      const original = current(profiles);
      original.change(path.join('writer', 'SOUL.md'));
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(listener).toHaveBeenCalledTimes(2);

      await writeFile(soul, 'second');
      original.change(path.join('writer', 'SOUL.md'));
      await waitForCount(3);
      await rename(profiles, path.join(root, 'old'));
      await mkdir(profiles);
      await waitForCount(4);
      expect(original.closed).toBe(true);
      expect(current(profiles)).not.toBe(original);
      unsubscribe();
      watcher.dispose();
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  }, 15000);

  it('stops macOS reconciliation only after the last subscriber leaves', async () => {
    const root = await home();
    vi.useFakeTimers();
    const watcher = createWatcher(root);
    const first = watcher.onChange(vi.fn());
    const second = watcher.onChange(vi.fn());
    first();
    expect(vi.getTimerCount()).toBe(process.platform === 'darwin' ? 1 : 0);
    second();
    expect(vi.getTimerCount()).toBe(0);
    watcher.onChange(vi.fn());
    watcher.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a late snapshot from replaying a native edit without hiding a later missed edit', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
    try {
      const root = await home();
      const profiles = path.join(root, 'profiles');
      const profile = path.join(profiles, 'writer');
      await mkdir(profile);
      const soul = path.join(profile, 'SOUL.md');
      vi.useFakeTimers();
      const listener = vi.fn();
      createWatcher(root).onChange(listener);
      await writeFile(soul, 'one');
      current(profiles).change(path.join('writer', 'SOUL.md'));
      // Synchronous advancement leaves the metadata read in flight at delivery.
      vi.advanceTimersByTime(400);
      expect(listener).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
      vi.advanceTimersByTime(400);
      expect(listener).toHaveBeenCalledTimes(1);
      await writeFile(soul, 'second edit without an event');
      await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(2), {
        timeout: 3000,
        interval: 100,
      });
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  it('does not emit a startup invalidation for ignored noise or duplicate a native event', async () => {
    const root = await home();
    const profile = path.join(root, 'profiles', 'writer');
    await mkdir(profile);
    vi.useFakeTimers();
    const listener = vi.fn();
    const watcher = createWatcher(root);
    watcher.onChange(listener);
    await writeFile(path.join(profile, 'gateway_state.json'), '{}');
    await vi.advanceTimersByTimeAsync(800);
    expect(listener).not.toHaveBeenCalled();
    watcher.dispose();

    createWatcher(root).onChange(listener);
    await writeFile(path.join(profile, 'SOUL.md'), 'Edited');
    current(path.join(root, 'profiles')).change('writer/SOUL.md');
    await vi.advanceTimersByTimeAsync(400);
    expect(listener).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(800);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('observes actual nested file edits in an existing profiles directory', async (context) => {
    const root = await home();
    await enableNativeWatch(root, context);
    const profile = path.join(root, 'profiles', 'writer');
    await mkdir(profile);
    await writeFile(path.join(profile, 'config.yaml'), 'model: before');
    const watcher = createWatcher(root);
    const listener = vi.fn();
    watcher.onChange(listener);
    await writeFile(path.join(profile, 'config.yaml'), 'model: after');
    await vi.waitFor(
      () =>
        expect(listener).toHaveBeenCalledWith({
          reason: 'fs-watch',
          timestamp: expect.any(Number),
        }),
      { timeout: 3_000 }
    );
    listener.mockClear();
    await writeFile(path.join(profile, 'SOUL.md'), 'A revised soul');
    await vi.waitFor(
      () =>
        expect(listener).toHaveBeenCalledWith({
          reason: 'fs-watch',
          timestamp: expect.any(Number),
        }),
      { timeout: 3_000 }
    );
  });

  it('observes actual late directory creation and subsequent nested edits', async (context) => {
    const root = await home(false);
    await enableNativeWatch(root, context);
    const watcher = createWatcher(root);
    const listener = vi.fn();
    watcher.onChange(listener);
    const profile = path.join(root, 'profiles', 'writer');
    await mkdir(profile, { recursive: true });
    await writeFile(path.join(profile, 'config.yaml'), 'model: before');
    await vi.waitFor(() => expect(listener).toHaveBeenCalled(), { timeout: 3_000 });
    listener.mockClear();
    await writeFile(path.join(profile, 'SOUL.md'), 'Late soul edit');
    await vi.waitFor(
      () =>
        expect(listener).toHaveBeenCalledWith({
          reason: 'fs-watch',
          timestamp: expect.any(Number),
        }),
      { timeout: 3_000 }
    );
  });
});

describe('Hermes runtime profiles watcher lifecycle', () => {
  it('opens no filesystem watches when Hermes home was not supplied', async () => {
    const service = createOriaCoreRuntimeService(supervisor());
    const unsubscribe = service.onProfilesChanged(vi.fn());
    expect(watchMock).not.toHaveBeenCalled();
    unsubscribe();
    await service.shutdown();
  });

  it.each([false, true])(
    'forwards successful mutations with a configured home of %s',
    async (configuredHome) => {
      const root = configuredHome ? await home() : undefined;
      const runtime = supervisor();
      runtime.request = vi.fn(async () => ({
        name: 'writer',
        path: '/profiles/writer',
      })) as OriaCoreSupervisorPort['request'];
      const service = createOriaCoreRuntimeService(runtime, undefined, undefined, root);
      vi.useFakeTimers();
      vi.setSystemTime(3_000);
      const listener = vi.fn();
      const unsubscribe = service.onProfilesChanged(listener);
      await service.deleteProfile(7, { profile: 'writer' });
      expect(listener.mock.calls).toEqual([[{ reason: 'mutation', timestamp: 3_000 }]]);
      unsubscribe();
      await service.deleteProfile(7, { profile: 'writer' });
      expect(listener).toHaveBeenCalledTimes(1);
      await service.shutdown();
    }
  );

  it('forwards disk invalidations and disposes before a failed runtime shutdown', async () => {
    const root = await home();
    vi.useFakeTimers();
    const runtime = supervisor();
    runtime.stop = vi.fn(async () => {
      expect(watched.every((candidate) => candidate.closed)).toBe(true);
      throw new Error('stop failed');
    });
    const service = createOriaCoreRuntimeService(runtime, undefined, undefined, root);
    const listener = vi.fn();
    service.onProfilesChanged(listener);
    current(path.join(root, 'profiles')).change('writer/SOUL.md');
    await vi.advanceTimersByTimeAsync(400);
    expect(listener).toHaveBeenCalledWith({ reason: 'fs-watch', timestamp: expect.any(Number) });
    listener.mockClear();
    current(path.join(root, 'profiles')).change('writer/config.yaml');
    await expect(service.shutdown()).rejects.toThrow('stop failed');
    await vi.advanceTimersByTimeAsync(400);
    expect(listener).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
