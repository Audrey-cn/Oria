import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  // Replaced per-test in the IPC suite's beforeEach before registration.
  userDataDir: '/tmp/binary-read-userdata-uninitialized',
}));

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((name: string) => {
      if (name !== 'userData') throw new Error(`unexpected getPath(${name})`);
      return harness.userDataDir;
    }),
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    }),
  },
}));

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function senderDouble(id = 1): { id: number; isDestroyed: () => boolean } {
  return { id, isDestroyed: () => false };
}

// ─── Pure helpers ─────────────────────────────────────────────────────────

describe('binary-read pure helpers', () => {
  it('clamps the max-MB setting with the official default/min/max bounds', async () => {
    const {
      clampDataUrlReadMaxMb,
      DATA_URL_READ_DEFAULT_MAX_MB,
      DATA_URL_READ_MIN_MAX_MB,
      DATA_URL_READ_MAX_MAX_MB,
    } = await import('@electron/modules/binary-read');

    // Official hardening.test.ts expectations.
    expect(DATA_URL_READ_DEFAULT_MAX_MB).toBe(16);
    expect(DATA_URL_READ_MIN_MAX_MB).toBe(1);
    expect(DATA_URL_READ_MAX_MAX_MB).toBe(4096);
    expect(clampDataUrlReadMaxMb(undefined)).toBe(DATA_URL_READ_DEFAULT_MAX_MB);
    expect(clampDataUrlReadMaxMb(0)).toBe(1);
    expect(clampDataUrlReadMaxMb(256)).toBe(256);
    expect(clampDataUrlReadMaxMb(99999)).toBe(4096);

    // Non-finite input falls back to the ship default; rounding to whole MB.
    expect(clampDataUrlReadMaxMb('not-a-number')).toBe(16);
    expect(clampDataUrlReadMaxMb(NaN)).toBe(16);
    expect(clampDataUrlReadMaxMb(Infinity)).toBe(16);
    // Official Number() coercion: null → 0 → clamps up to the floor.
    expect(clampDataUrlReadMaxMb(null)).toBe(1);
    expect(clampDataUrlReadMaxMb(16.4)).toBe(16);
    expect(clampDataUrlReadMaxMb('32')).toBe(32);
    expect(clampDataUrlReadMaxMb(-5)).toBe(1);
  });

  it('computes the byte budget from the clamped MB value', async () => {
    const { dataUrlReadMaxBytesFromMb } = await import('@electron/modules/binary-read');

    expect(dataUrlReadMaxBytesFromMb(16)).toBe(16 * 1024 * 1024);
    expect(dataUrlReadMaxBytesFromMb(1)).toBe(1024 * 1024);
    // Out-of-range input goes through the same clamp first.
    expect(dataUrlReadMaxBytesFromMb(0)).toBe(1024 * 1024);
    expect(dataUrlReadMaxBytesFromMb(99999)).toBe(4096 * 1024 * 1024);
    expect(dataUrlReadMaxBytesFromMb('garbage')).toBe(16 * 1024 * 1024);
  });

  it('maps extensions through the official MEDIA_MIME_TYPES table', async () => {
    const { mimeTypeForPath } = await import('@electron/modules/binary-read');

    expect(mimeTypeForPath('/workspace/photo.PNG')).toBe('image/png');
    expect(mimeTypeForPath('/workspace/photo.jpg')).toBe('image/jpeg');
    expect(mimeTypeForPath('/workspace/photo.jpeg')).toBe('image/jpeg');
    expect(mimeTypeForPath('/workspace/anim.gif')).toBe('image/gif');
    expect(mimeTypeForPath('/workspace/shot.webp')).toBe('image/webp');
    expect(mimeTypeForPath('/workspace/icon.bmp')).toBe('image/bmp');
    expect(mimeTypeForPath('/workspace/icon.ICO')).toBe('image/x-icon');
    expect(mimeTypeForPath('/workspace/photo.avif')).toBe('image/avif');
    expect(mimeTypeForPath('/workspace/diagram.svg')).toBe('image/svg+xml');
    expect(mimeTypeForPath('/workspace/doc.pdf')).toBe('application/pdf');
    expect(mimeTypeForPath('/workspace/movie.mp4')).toBe('video/mp4');
    expect(mimeTypeForPath('/workspace/unknown.xyz')).toBe('application/octet-stream');
    expect(mimeTypeForPath('/workspace/noext')).toBe('application/octet-stream');
    expect(mimeTypeForPath('')).toBe('application/octet-stream');
  });

  it('flags exactly the raster image preview extensions (svg excluded)', async () => {
    const { isImagePreviewPath } = await import('@electron/modules/binary-read');

    for (const candidate of [
      'a.png',
      'a.jpg',
      'a.jpeg',
      'a.gif',
      'a.webp',
      'a.bmp',
      'A.PNG',
      'a.ico',
      'A.AVIF',
    ]) {
      expect(isImagePreviewPath(`/workspace/${candidate}`)).toBe(true);
    }
    for (const candidate of ['a.svg', 'a.txt', 'a.pdf', 'a.mp4', 'a', 'a.png.bak']) {
      expect(isImagePreviewPath(`/workspace/${candidate}`)).toBe(false);
    }
  });

  it('assembles data URLs in the official wire format', async () => {
    const { buildDataUrl } = await import('@electron/modules/binary-read');

    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
    expect(buildDataUrl('image/png', bytes)).toBe(
      `data:image/png;base64,${bytes.toString('base64')}`
    );
    expect(buildDataUrl('application/octet-stream', new Uint8Array([]))).toBe(
      'data:application/octet-stream;base64,'
    );
  });

  it('builds the official fail-closed size-exceeded envelope naming the limit', async () => {
    const { sizeExceededEnvelope, invalidPathEnvelope } =
      await import('@electron/modules/binary-read');

    expect(sizeExceededEnvelope('File preview', 40, 8)).toEqual({
      ok: false,
      code: 'file-too-large',
      error: 'File preview failed: file is too large (40 bytes; limit 8 bytes).',
    });
    expect(invalidPathEnvelope('File preview')).toEqual({
      ok: false,
      code: 'invalid-path',
      error: 'File preview failed: file path is required.',
    });
  });

  it('rejects non-numeric max-MB set input and clamps numeric input', async () => {
    const { parseDataUrlReadMaxInput } = await import('@electron/modules/binary-read');

    expect(parseDataUrlReadMaxInput(32)).toEqual({ ok: true, maxMb: 32 });
    expect(parseDataUrlReadMaxInput('64')).toEqual({ ok: true, maxMb: 64 });
    expect(parseDataUrlReadMaxInput(0)).toEqual({ ok: true, maxMb: 1 });
    expect(parseDataUrlReadMaxInput(99999)).toEqual({ ok: true, maxMb: 4096 });

    for (const bad of [undefined, null, true, {}, [], 'abc', '', '  ', NaN, Infinity]) {
      const result = parseDataUrlReadMaxInput(bad);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('invalid-max-mb');
        expect(result.error).toBeTruthy();
      }
    }
  });

  it('loads the persisted cap with the official default on any failure', async () => {
    const { loadPersistedDataUrlReadMaxMb, serializeDataUrlReadMax } =
      await import('@electron/modules/binary-read');

    const storeWith = (text: string | null) => ({
      readText: () => text,
      writeAtomic: () => undefined,
    });

    expect(loadPersistedDataUrlReadMaxMb(storeWith(null))).toBe(16);
    expect(loadPersistedDataUrlReadMaxMb(storeWith('not json'))).toBe(16);
    expect(loadPersistedDataUrlReadMaxMb(storeWith('{}'))).toBe(16);
    expect(loadPersistedDataUrlReadMaxMb(storeWith('{"maxMb":"oops"}'))).toBe(16);
    expect(loadPersistedDataUrlReadMaxMb(storeWith('{"maxMb":64}'))).toBe(64);
    // A persisted out-of-range value is clamped on load (official behavior).
    expect(loadPersistedDataUrlReadMaxMb(storeWith('{"maxMb":99999}'))).toBe(4096);
    expect(loadPersistedDataUrlReadMaxMb(storeWith('{"maxMb":0}'))).toBe(1);

    expect(serializeDataUrlReadMax(24)).toBe(JSON.stringify({ maxMb: 24 }, null, 2));
  });
});

// ─── Reader over an injected fs port (no real binary I/O timing) ──────────

describe('readFileDataUrlViaPort', () => {
  function fakeFsPort(
    options: {
      size?: number;
      file?: boolean;
      directory?: boolean;
      statError?: { code: string; message?: string };
      readError?: { code: string; message?: string };
      content?: Uint8Array;
    } = {}
  ) {
    const calls: { stat: string[]; readFile: string[] } = { stat: [], readFile: [] };
    const port = {
      calls,
      fs: {
        async stat(filePath: string) {
          calls.stat.push(filePath);
          if (options.statError) throw options.statError;
          return {
            size: options.size ?? 3,
            isFile: () => options.file ?? true,
            isDirectory: () => options.directory ?? false,
          };
        },
        async readFile(filePath: string) {
          calls.readFile.push(filePath);
          if (options.readError) throw options.readError;
          return options.content ?? Buffer.from('img');
        },
      },
    };
    return port;
  }

  it('reads a regular file into a base64 data URL with the mapped MIME', async () => {
    const { readFileDataUrlViaPort } = await import('@electron/modules/binary-read');
    const content = Buffer.from([1, 2, 3, 4, 5]);
    const { fs: port } = fakeFsPort({ size: content.length, content });

    const result = await readFileDataUrlViaPort('/workspace/photo.png', {
      fs: port,
      maxBytes: 1024,
      purpose: 'File preview',
    });

    expect(result).toEqual({
      ok: true,
      dataUrl: `data:image/png;base64,${content.toString('base64')}`,
      mimeType: 'image/png',
      byteSize: 5,
    });
  });

  it('honours an explicit MIME override', async () => {
    const { readFileDataUrlViaPort } = await import('@electron/modules/binary-read');
    const { fs: port } = fakeFsPort({});

    const result = await readFileDataUrlViaPort('/workspace/blob', {
      fs: port,
      maxBytes: 1024,
      purpose: 'File preview',
      mimeType: 'image/webp',
    });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.mimeType).toBe('image/webp');
  });

  it('fails closed on missing, empty, and non-string paths', async () => {
    const { readFileDataUrlViaPort } = await import('@electron/modules/binary-read');
    const { fs: port, calls } = fakeFsPort({});

    for (const bad of ['', '   ', 42, null, undefined]) {
      const result = await readFileDataUrlViaPort(bad, {
        fs: port,
        maxBytes: 1024,
        purpose: 'File preview',
      });
      expect(result).toEqual({
        ok: false,
        code: 'invalid-path',
        error: 'File preview failed: file path is required.',
      });
    }
    expect(calls.stat).toHaveLength(0);

    const missingPort = fakeFsPort({ statError: { code: 'ENOENT' } });
    const missing = await readFileDataUrlViaPort('/workspace/gone.png', {
      fs: missingPort.fs,
      maxBytes: 1024,
      purpose: 'File preview',
    });
    expect(missing).toMatchObject({
      ok: false,
      code: 'ENOENT',
      error: 'File preview failed: file does not exist.',
    });
  });

  it('fails closed on stat errors, directories, and non-regular files', async () => {
    const { readFileDataUrlViaPort } = await import('@electron/modules/binary-read');

    const denied = fakeFsPort({ statError: { code: 'EACCES' } });
    expect(
      await readFileDataUrlViaPort('/workspace/locked.png', {
        fs: denied.fs,
        maxBytes: 1024,
        purpose: 'File preview',
      })
    ).toMatchObject({
      ok: false,
      code: 'EACCES',
      error: 'File preview failed: file is not readable.',
    });

    const dir = fakeFsPort({ file: false, directory: true });
    expect(
      await readFileDataUrlViaPort('/workspace/dir', {
        fs: dir.fs,
        maxBytes: 1024,
        purpose: 'File preview',
      })
    ).toMatchObject({
      ok: false,
      code: 'EISDIR',
      error: 'File preview failed: path points to a directory.',
    });

    const special = fakeFsPort({ file: false, directory: false });
    expect(
      await readFileDataUrlViaPort('/workspace/special', {
        fs: special.fs,
        maxBytes: 1024,
        purpose: 'File preview',
      })
    ).toMatchObject({
      ok: false,
      code: 'EINVAL',
      error: 'File preview failed: only regular files can be read.',
    });
  });

  it('refuses oversize files with the official message and never reads them', async () => {
    const { readFileDataUrlViaPort } = await import('@electron/modules/binary-read');
    const { fs: port, calls } = fakeFsPort({ size: 40 });

    const result = await readFileDataUrlViaPort('/workspace/big.png', {
      fs: port,
      maxBytes: 8,
      purpose: 'File preview',
    });

    expect(result).toEqual({
      ok: false,
      code: 'file-too-large',
      error: 'File preview failed: file is too large (40 bytes; limit 8 bytes).',
    });
    expect(calls.readFile).toHaveLength(0);
  });

  it('fails closed when the read itself errors', async () => {
    const { readFileDataUrlViaPort } = await import('@electron/modules/binary-read');
    const { fs: port } = fakeFsPort({ readError: { code: 'EIO', message: 'disk fault' } });

    const result = await readFileDataUrlViaPort('/workspace/photo.png', {
      fs: port,
      maxBytes: 1024,
      purpose: 'Attachment upload',
    });

    expect(result).toMatchObject({ ok: false, code: 'EIO' });
    if (!result.ok) expect(result.error).toContain('Attachment upload failed');
  });
});

// ─── IPC routing ──────────────────────────────────────────────────────────

describe('binary-read IPC handlers', () => {
  const tempDirs: string[] = [];

  function trackTempDir(prefix: string): string {
    const dir = makeTempDir(prefix);
    tempDirs.push(dir);
    return dir;
  }

  beforeEach(async () => {
    harness.handlers.clear();
    harness.userDataDir = trackTempDir('binary-read-userdata-');
    const { resetBinaryReadIpcForTesting } = await import('@electron/modules/binary-read/ipc');
    resetBinaryReadIpcForTesting();
    const { registerBinaryReadIpc } = await import('@electron/modules/binary-read/ipc');
    registerBinaryReadIpc();
  });

  afterEach(async () => {
    const { setBinaryReadFsForTesting, setBinaryReadMaxStoreForTesting } =
      await import('@electron/modules/binary-read/ipc');
    setBinaryReadFsForTesting(null);
    setBinaryReadMaxStoreForTesting(null);
    const { releaseWorkspaceRoots } = await import('@electron/modules/workspace-fs/root-registry');
    // Plain-object senders are WeakMap keys; nothing to release explicitly,
    // but keep the import exercised for the module contract.
    void releaseWorkspaceRoots;
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('registers exactly the four F6 invoke channels', () => {
    expect([...harness.handlers.keys()].sort()).toEqual([
      'filesystem:dataUrlReadMax:get',
      'filesystem:dataUrlReadMax:set',
      'filesystem:readFileDataUrl',
      'filesystem:readFileDataUrlForAttach',
    ]);
  });

  it('serves the official default cap and byte budget on get', async () => {
    const result = (await harness.handlers.get('filesystem:dataUrlReadMax:get')!(
      { sender: senderDouble() },
      undefined
    )) as { ok: boolean; maxMb?: number; defaultMaxMb?: number; maxBytes?: number };

    expect(result).toEqual({
      ok: true,
      maxMb: 16,
      defaultMaxMb: 16,
      maxBytes: 16 * 1024 * 1024,
    });
  });

  it('clamps set input to the official bounds and persists atomically under userData', async () => {
    const set = harness.handlers.get('filesystem:dataUrlReadMax:set')!;
    const get = harness.handlers.get('filesystem:dataUrlReadMax:get')!;

    const result = (await set({ sender: senderDouble() }, 24)) as {
      ok: boolean;
      maxMb?: number;
      maxBytes?: number;
    };
    expect(result.ok).toBe(true);
    expect(result.maxMb).toBe(24);
    expect(result.maxBytes).toBe(24 * 1024 * 1024);

    // Persisted with the official file name and shape; no temp litter.
    const configPath = path.join(harness.userDataDir, 'data-url-read-max.json');
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toEqual({ maxMb: 24 });
    expect(fs.readdirSync(harness.userDataDir)).toEqual(['data-url-read-max.json']);

    const reread = (await get({ sender: senderDouble() }, undefined)) as { maxMb?: number };
    expect(reread.maxMb).toBe(24);

    // Out-of-range input clamps (official bounds), still persisted clamped.
    const clamped = (await set({ sender: senderDouble() }, 99999)) as { maxMb?: number };
    expect(clamped.maxMb).toBe(4096);
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toEqual({ maxMb: 4096 });
  });

  it('loads a previously persisted cap on registration', async () => {
    fs.writeFileSync(
      path.join(harness.userDataDir, 'data-url-read-max.json'),
      JSON.stringify({ maxMb: 64 }),
      'utf8'
    );
    const { resetBinaryReadIpcForTesting, registerBinaryReadIpc } =
      await import('@electron/modules/binary-read/ipc');
    resetBinaryReadIpcForTesting();
    registerBinaryReadIpc();

    const result = (await harness.handlers.get('filesystem:dataUrlReadMax:get')!(
      { sender: senderDouble() },
      undefined
    )) as { maxMb?: number };
    expect(result.maxMb).toBe(64);
  });

  it('rejects non-numeric set input without persisting', async () => {
    const set = harness.handlers.get('filesystem:dataUrlReadMax:set')!;

    for (const bad of [undefined, null, 'abc', {}, true]) {
      const result = (await set({ sender: senderDouble() }, bad)) as {
        ok: boolean;
        code?: string;
        error?: string;
      };
      expect(result.ok).toBe(false);
      expect(result.code).toBe('invalid-max-mb');
      expect(result.error).toBeTruthy();
    }

    expect(fs.existsSync(path.join(harness.userDataDir, 'data-url-read-max.json'))).toBe(false);
    const get = (await harness.handlers.get('filesystem:dataUrlReadMax:get')!(
      { sender: senderDouble() },
      undefined
    )) as { maxMb?: number };
    expect(get.maxMb).toBe(16);
  });

  it('keeps the previous cap and reports an error when persistence fails', async () => {
    const { setBinaryReadMaxStoreForTesting } = await import('@electron/modules/binary-read/ipc');
    const writes: string[] = [];
    setBinaryReadMaxStoreForTesting({
      readText: () => JSON.stringify({ maxMb: 32 }),
      writeAtomic: (json) => {
        writes.push(json);
        throw new Error('disk full');
      },
    });

    const result = (await harness.handlers.get('filesystem:dataUrlReadMax:set')!(
      { sender: senderDouble() },
      48
    )) as { ok: boolean; code?: string; error?: string };
    expect(result.ok).toBe(false);
    expect(result.code).toBe('persist-failed');
    expect(result.error).toContain('disk full');
    expect(writes).toHaveLength(1);

    // The in-memory cap stays at the last persisted value.
    const get = (await harness.handlers.get('filesystem:dataUrlReadMax:get')!(
      { sender: senderDouble() },
      undefined
    )) as { maxMb?: number };
    expect(get.maxMb).toBe(32);
  });

  it('refuses paths outside any bound workspace without touching the fs port', async () => {
    const { setBinaryReadFsForTesting } = await import('@electron/modules/binary-read/ipc');
    const readFiles: string[] = [];
    setBinaryReadFsForTesting({
      stat: async () => ({ size: 3, isFile: () => true, isDirectory: () => false }),
      readFile: async (filePath) => {
        readFiles.push(filePath);
        return Buffer.from('x');
      },
    });

    const sender = senderDouble();
    const result = (await harness.handlers.get('filesystem:readFileDataUrl')!(
      { sender },
      '/etc/passwd'
    )) as { ok: boolean; code?: string; error?: string };

    expect(result.ok).toBe(false);
    expect(result.code).toBe('outside-workspace');
    expect(result.error).toBe('File path is outside the workspace.');
    expect(readFiles).toHaveLength(0);

    // Same refusal for the attach reader and for empty/non-string paths.
    const attach = (await harness.handlers.get('filesystem:readFileDataUrlForAttach')!(
      { sender },
      '/etc/passwd'
    )) as { ok: boolean };
    expect(attach.ok).toBe(false);
    const empty = (await harness.handlers.get('filesystem:readFileDataUrl')!({ sender }, '')) as {
      ok: boolean;
    };
    expect(empty.ok).toBe(false);
    expect(readFiles).toHaveLength(0);
  });

  it('reads inside a session-bound workspace root with the session cap budget', async () => {
    const workspace = trackTempDir('binary-read-workspace-');
    const imagePath = path.join(workspace, 'photo.png');
    fs.writeFileSync(imagePath, 'png-bytes');

    const { bindSessionWorkspaceRoot } =
      await import('@electron/modules/workspace-fs/root-registry');
    const sender = senderDouble(11);
    await bindSessionWorkspaceRoot(sender as never, 'sess-1', workspace);

    const { setBinaryReadFsForTesting } = await import('@electron/modules/binary-read/ipc');
    const stats: string[] = [];
    setBinaryReadFsForTesting({
      stat: async (filePath) => {
        stats.push(filePath);
        return { size: 9, isFile: () => true, isDirectory: () => false };
      },
      readFile: async () => Buffer.from('png-bytes'),
    });

    const result = (await harness.handlers.get('filesystem:readFileDataUrl')!(
      { sender },
      imagePath,
      'sess-1'
    )) as { ok: boolean; dataUrl?: string; mimeType?: string; byteSize?: number };

    expect(result.ok).toBe(true);
    expect(result.mimeType).toBe('image/png');
    expect(result.byteSize).toBe(9);
    expect(result.dataUrl).toBe(
      `data:image/png;base64,${Buffer.from('png-bytes').toString('base64')}`
    );
    expect(stats[0]).toBe(fs.realpathSync(imagePath));

    // A path outside the session root is still refused (no path escapes).
    const outsideDir = trackTempDir('binary-read-outside-');
    const outsidePath = path.join(outsideDir, 'other.png');
    fs.writeFileSync(outsidePath, 'nope');
    const escape = (await harness.handlers.get('filesystem:readFileDataUrl')!(
      { sender },
      outsidePath,
      'sess-1'
    )) as { ok: boolean; code?: string };
    expect(escape.ok).toBe(false);
    expect(escape.code).toBe('outside-workspace');
  });

  it('reads through an active workspace root when no session id is given', async () => {
    const workspace = trackTempDir('binary-read-active-');
    const imagePath = path.join(workspace, 'shot.jpg');
    fs.writeFileSync(imagePath, 'jpg-bytes');

    const { bindActiveWorkspaceRoot } =
      await import('@electron/modules/workspace-fs/root-registry');
    const sender = senderDouble(12);
    await bindActiveWorkspaceRoot(sender as never, workspace);

    const { setBinaryReadFsForTesting } = await import('@electron/modules/binary-read/ipc');
    setBinaryReadFsForTesting({
      stat: async () => ({ size: 9, isFile: () => true, isDirectory: () => false }),
      readFile: async () => Buffer.from('jpg-bytes'),
    });

    const result = (await harness.handlers.get('filesystem:readFileDataUrl')!(
      { sender },
      imagePath
    )) as { ok: boolean; mimeType?: string };
    expect(result.ok).toBe(true);
    expect(result.mimeType).toBe('image/jpeg');
  });

  it('applies the preview cap to readFileDataUrl and the 256 MiB cap to attach', async () => {
    const workspace = trackTempDir('binary-read-budgets-');
    const bigPath = path.join(workspace, 'big.png');
    fs.writeFileSync(bigPath, 'placeholder');

    const { bindSessionWorkspaceRoot } =
      await import('@electron/modules/workspace-fs/root-registry');
    const sender = senderDouble(13);
    await bindSessionWorkspaceRoot(sender as never, 'sess-2', workspace);

    const { setBinaryReadFsForTesting } = await import('@electron/modules/binary-read/ipc');
    const bigSize = 17 * 1024 * 1024; // over the 16 MB default preview cap
    setBinaryReadFsForTesting({
      stat: async () => ({ size: bigSize, isFile: () => true, isDirectory: () => false }),
      readFile: async () => Buffer.alloc(0),
    });

    const preview = (await harness.handlers.get('filesystem:readFileDataUrl')!(
      { sender },
      bigPath,
      'sess-2'
    )) as { ok: boolean; code?: string; error?: string };
    expect(preview.ok).toBe(false);
    expect(preview.code).toBe('file-too-large');
    expect(preview.error).toContain(`limit ${16 * 1024 * 1024} bytes`);

    const attach = (await harness.handlers.get('filesystem:readFileDataUrlForAttach')!(
      { sender },
      bigPath,
      'sess-2'
    )) as { ok: boolean; byteSize?: number };
    expect(attach.ok).toBe(true);
    expect(attach.byteSize).toBe(bigSize);

    // Raising the persisted cap reopens the preview path (24 MB > 17 MB).
    await harness.handlers.get('filesystem:dataUrlReadMax:set')!({ sender }, 24);
    const previewAgain = (await harness.handlers.get('filesystem:readFileDataUrl')!(
      { sender },
      bigPath,
      'sess-2'
    )) as { ok: boolean };
    expect(previewAgain.ok).toBe(true);
  });
});

// ─── Preload surface ──────────────────────────────────────────────────────

describe('binary-read preload surface', () => {
  it('invokes the exact F6 channels with positional args in the filesystem namespace', async () => {
    const { createFilesystemApi } = await import('@electron/preload-api/filesystem');

    const invoke = vi.fn().mockResolvedValue({ ok: true });
    const api = createFilesystemApi({ invoke } as never);

    await api.readFileDataUrl('/workspace/photo.png', 'sess-1');
    await api.readFileDataUrl('/workspace/photo.png');
    await api.readFileDataUrlForAttach('/workspace/archive.zip', 'sess-1');
    await api.dataUrlReadMax.get();
    await api.dataUrlReadMax.set(32);

    expect(invoke.mock.calls).toEqual([
      ['filesystem:readFileDataUrl', '/workspace/photo.png', 'sess-1'],
      ['filesystem:readFileDataUrl', '/workspace/photo.png', undefined],
      ['filesystem:readFileDataUrlForAttach', '/workspace/archive.zip', 'sess-1'],
      ['filesystem:dataUrlReadMax:get'],
      ['filesystem:dataUrlReadMax:set', 32],
    ]);
  });
});
