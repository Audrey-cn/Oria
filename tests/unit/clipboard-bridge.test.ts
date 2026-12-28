import { crc32 } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
}));

vi.mock('electron', () => ({
  clipboard: {
    writeText: vi.fn(),
    readText: vi.fn(() => ''),
  },
  dialog: {
    showSaveDialog: vi.fn(),
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    }),
  },
}));

interface FakeClipboardPort {
  written: string[];
  port: { writeText(text: string): void; readText(): string };
}

function fakeClipboardPort(options: { text?: string; throwError?: Error } = {}): FakeClipboardPort {
  const written: string[] = [];
  return {
    written,
    port: {
      writeText(text: string) {
        if (options.throwError) throw options.throwError;
        written.push(text);
      },
      readText() {
        if (options.throwError) throw options.throwError;
        return options.text ?? '';
      },
    },
  };
}

interface FakeSaveImagePorts {
  calls: {
    fetch: string[];
    dialog: unknown[];
    write: Array<{ filePath: string; data: Uint8Array }>;
  };
  ports: {
    fetch: { fetch(url: string): Promise<{ buffer: Uint8Array; mimeType: string }> };
    saveDialog: {
      showSave(options: {
        title: string;
        defaultPath: string;
      }): Promise<{ canceled: boolean; filePath: string | null }>;
    };
    fileWrite: { writeAtomic(filePath: string, data: Uint8Array): Promise<void> };
  };
}

function fakeSaveImagePorts(
  options: {
    buffer?: Uint8Array;
    mimeType?: string;
    fetchError?: Error;
    dialog?: { canceled: boolean; filePath: string | null };
    dialogError?: Error;
    writeError?: Error;
  } = {}
): FakeSaveImagePorts {
  const calls: FakeSaveImagePorts['calls'] = { fetch: [], dialog: [], write: [] };
  return {
    calls,
    ports: {
      fetch: {
        async fetch(url: string) {
          calls.fetch.push(url);
          if (options.fetchError) throw options.fetchError;
          return {
            buffer: options.buffer ?? Buffer.from('img-bytes'),
            mimeType: options.mimeType ?? 'image/png',
          };
        },
      },
      saveDialog: {
        async showSave(dialogOptions) {
          calls.dialog.push(dialogOptions);
          if (options.dialogError) throw options.dialogError;
          return options.dialog ?? { canceled: false, filePath: '/tmp/saved/photo.png' };
        },
      },
      fileWrite: {
        async writeAtomic(filePath: string, data: Uint8Array) {
          if (options.writeError) throw options.writeError;
          calls.write.push({ filePath, data });
        },
      },
    },
  };
}

// ─── Pure helpers ─────────────────────────────────────────────────────────

describe('clipboard-bridge pure helpers', () => {
  it('coerces write input exactly like the official String(text || ″″)', async () => {
    const { coerceClipboardText } = await import('@electron/modules/clipboard-bridge');

    expect(coerceClipboardText('hello')).toBe('hello');
    expect(coerceClipboardText(123)).toBe('123');
    expect(coerceClipboardText(true)).toBe('true');
    expect(coerceClipboardText({})).toBe('[object Object]');

    // Official falsy collapse: null/undefined/empty/0/false all write ''.
    expect(coerceClipboardText(null)).toBe('');
    expect(coerceClipboardText(undefined)).toBe('');
    expect(coerceClipboardText('')).toBe('');
    expect(coerceClipboardText(0)).toBe('');
    expect(coerceClipboardText(false)).toBe('');

    // Pathological inputs whose toString throws still never throw.
    expect(coerceClipboardText(Object.create(null))).toBe('');
  });

  it('writes through the clipboard port and fails closed on port errors', async () => {
    const { writeClipboardViaPort } = await import('@electron/modules/clipboard-bridge');

    const okPort = fakeClipboardPort();
    expect(writeClipboardViaPort('copy me', okPort.port)).toEqual({ ok: true });
    expect(writeClipboardViaPort(null, okPort.port)).toEqual({ ok: true });
    expect(okPort.written).toEqual(['copy me', '']);

    const badPort = fakeClipboardPort({ throwError: new Error('clipboard locked') });
    const result = writeClipboardViaPort('x', badPort.port);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('clipboard-write-failed');
      expect(result.error).toContain('clipboard locked');
    }
    expect(badPort.written).toHaveLength(0);
  });

  it('reads through the clipboard port and fails closed on port errors', async () => {
    const { readClipboardViaPort } = await import('@electron/modules/clipboard-bridge');

    const okPort = fakeClipboardPort({ text: 'pasted' });
    expect(await readClipboardViaPort(okPort.port)).toEqual({ ok: true, text: 'pasted' });

    const badPort = fakeClipboardPort({ throwError: new Error('clipboard busy') });
    const result = await readClipboardViaPort(badPort.port);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('clipboard-read-failed');
      expect(result.error).toContain('clipboard busy');
    }
  });

  it('maps MIME types through the official extension table', async () => {
    const { extensionForMimeType } = await import('@electron/modules/clipboard-bridge');

    expect(extensionForMimeType('image/png')).toBe('.png');
    expect(extensionForMimeType('image/jpeg')).toBe('.jpg');
    expect(extensionForMimeType('image/gif')).toBe('.gif');
    expect(extensionForMimeType('image/webp')).toBe('.webp');
    expect(extensionForMimeType('image/bmp')).toBe('.bmp');
    expect(extensionForMimeType('image/svg+xml')).toBe('.svg');
    // Official normalization strips parameters and lower-cases.
    expect(extensionForMimeType('image/png; charset=binary')).toBe('.png');
    expect(extensionForMimeType('IMAGE/JPEG')).toBe('.jpg');
    expect(extensionForMimeType('application/octet-stream')).toBe('');
    expect(extensionForMimeType(undefined)).toBe('');
    expect(extensionForMimeType(null)).toBe('');
  });

  it('derives the official default filename from the URL path', async () => {
    const { filenameFromUrl } = await import('@electron/modules/clipboard-bridge');

    expect(filenameFromUrl('https://cdn.example.com/assets/photo.png', 'image.png')).toBe(
      'photo.png'
    );
    // Query/fragment never reach the pathname.
    expect(filenameFromUrl('https://cdn.example.com/shot.jpg?token=abc', 'image.png')).toBe(
      'shot.jpg'
    );
    // Encoded pathnames are decoded.
    expect(filenameFromUrl('https://cdn.example.com/my%20pic.webp', 'image.png')).toBe(
      'my pic.webp'
    );
    // No dot in the basename → fallback.
    expect(filenameFromUrl('https://cdn.example.com/imagedata', 'image.gif')).toBe('image.gif');
    expect(filenameFromUrl('https://cdn.example.com/', 'image.png')).toBe('image.png');
    // Unparseable input → fallback (official default fallback is 'image').
    expect(filenameFromUrl('not a url', 'image.png')).toBe('image.png');
    expect(filenameFromUrl(null)).toBe('image');
  });

  it('fails closed on every URL that is not http/https', async () => {
    const { parseSavableImageUrl } = await import('@electron/modules/clipboard-bridge');

    for (const good of [
      'https://cdn.example.com/photo.png',
      'http://cdn.example.com/photo.png',
      '  https://cdn.example.com/photo.png  ',
    ]) {
      const result = parseSavableImageUrl(good);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.url.href).toBe(good.trim());
    }

    for (const bad of ['', '   ', null, undefined, 42, {}, 'not a url', '/relative/path']) {
      const result = parseSavableImageUrl(bad);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('invalid-url');
        expect(result.error).toBeTruthy();
      }
    }

    // Local-file and inline-payload exfiltration paths are refused.
    for (const blocked of [
      'file:///etc/passwd',
      'data:image/png;base64,aGVsbG8=',
      'ftp://cdn.example.com/photo.png',
      'javascript:alert(1)',
      'app://local/photo.png',
    ]) {
      const result = parseSavableImageUrl(blocked);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('blocked-url-scheme');
        expect(result.error).toContain('http/https only');
      }
    }
  });

  it('saves a fetched image through dialog + atomic write with the official name', async () => {
    const { saveImageFromUrlViaPort, SAVE_IMAGE_DIALOG_TITLE } =
      await import('@electron/modules/clipboard-bridge');
    const buffer = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const fake = fakeSaveImagePorts({ buffer, mimeType: 'image/png' });

    const result = await saveImageFromUrlViaPort('https://cdn.example.com/assets/photo.png', {
      fetch: fake.ports.fetch,
      saveDialog: fake.ports.saveDialog,
      fileWrite: fake.ports.fileWrite,
    });

    expect(result).toEqual({ ok: true, saved: true, filePath: '/tmp/saved/photo.png' });
    expect(fake.calls.fetch).toEqual(['https://cdn.example.com/assets/photo.png']);
    expect(fake.calls.dialog).toEqual([
      { title: SAVE_IMAGE_DIALOG_TITLE, defaultPath: 'photo.png' },
    ]);
    // The write port receives the exact buffer and the dialog's path.
    expect(fake.calls.write).toHaveLength(1);
    expect(fake.calls.write[0].filePath).toBe('/tmp/saved/photo.png');
    expect(Buffer.from(fake.calls.write[0].data)).toEqual(buffer);
  });

  it('derives the dialog default name from the MIME type when the URL has none', async () => {
    const { saveImageFromUrlViaPort } = await import('@electron/modules/clipboard-bridge');

    const jpeg = fakeSaveImagePorts({ mimeType: 'image/jpeg' });
    await saveImageFromUrlViaPort('https://cdn.example.com/imagedata', jpeg.ports);
    expect(jpeg.calls.dialog).toEqual([{ title: 'Save Image', defaultPath: 'image.jpg' }]);

    const unknown = fakeSaveImagePorts({ mimeType: 'application/octet-stream' });
    await saveImageFromUrlViaPort('https://cdn.example.com/imagedata', unknown.ports);
    expect(unknown.calls.dialog).toEqual([{ title: 'Save Image', defaultPath: 'image.png' }]);
  });

  it('refuses blocked schemes before any fetch, dialog, or write', async () => {
    const { saveImageFromUrlViaPort } = await import('@electron/modules/clipboard-bridge');
    const fake = fakeSaveImagePorts({});

    const result = await saveImageFromUrlViaPort('file:///etc/passwd', fake.ports);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('blocked-url-scheme');
    expect(fake.calls.fetch).toHaveLength(0);
    expect(fake.calls.dialog).toHaveLength(0);
    expect(fake.calls.write).toHaveLength(0);
  });

  it('fails closed on fetch errors and unreachable URLs', async () => {
    const { saveImageFromUrlViaPort } = await import('@electron/modules/clipboard-bridge');
    const fake = fakeSaveImagePorts({ fetchError: new Error('Failed to fetch https://x: 404') });

    const result = await saveImageFromUrlViaPort('https://cdn.example.com/gone.png', fake.ports);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('fetch-failed');
      expect(result.error).toContain('404');
    }
    expect(fake.calls.dialog).toHaveLength(0);
    expect(fake.calls.write).toHaveLength(0);
  });

  it('enforces the size cap and allows exactly the cap', async () => {
    const { saveImageFromUrlViaPort, SAVE_IMAGE_MAX_BYTES } =
      await import('@electron/modules/clipboard-bridge');

    expect(SAVE_IMAGE_MAX_BYTES).toBe(16 * 1024 * 1024);

    const oversized = fakeSaveImagePorts({ buffer: new Uint8Array(SAVE_IMAGE_MAX_BYTES + 1) });
    const result = await saveImageFromUrlViaPort(
      'https://cdn.example.com/huge.png',
      oversized.ports
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('image-too-large');
      expect(result.error).toContain(`limit ${SAVE_IMAGE_MAX_BYTES} bytes`);
    }
    // No dialog or write happens for an oversize download.
    expect(oversized.calls.dialog).toHaveLength(0);
    expect(oversized.calls.write).toHaveLength(0);

    // Exactly the cap is allowed.
    const exact = fakeSaveImagePorts({ buffer: new Uint8Array(SAVE_IMAGE_MAX_BYTES) });
    const exactResult = await saveImageFromUrlViaPort(
      'https://cdn.example.com/max.png',
      exact.ports
    );
    expect(exactResult).toEqual({ ok: true, saved: true, filePath: '/tmp/saved/photo.png' });
  });

  it('reports a canceled dialog as saved:false without writing', async () => {
    const { saveImageFromUrlViaPort } = await import('@electron/modules/clipboard-bridge');

    const canceled = fakeSaveImagePorts({ dialog: { canceled: true, filePath: null } });
    const result = await saveImageFromUrlViaPort(
      'https://cdn.example.com/photo.png',
      canceled.ports
    );
    expect(result).toEqual({ ok: true, saved: false });
    expect(canceled.calls.write).toHaveLength(0);

    // A dialog that returns no path is treated as canceled too.
    const noPath = fakeSaveImagePorts({ dialog: { canceled: false, filePath: null } });
    const noPathResult = await saveImageFromUrlViaPort(
      'https://cdn.example.com/photo.png',
      noPath.ports
    );
    expect(noPathResult).toEqual({ ok: true, saved: false });
    expect(noPath.calls.write).toHaveLength(0);
  });

  it('fails closed on dialog and write errors', async () => {
    const { saveImageFromUrlViaPort } = await import('@electron/modules/clipboard-bridge');

    const dialogError = fakeSaveImagePorts({ dialogError: new Error('no focused window') });
    const dialogResult = await saveImageFromUrlViaPort(
      'https://cdn.example.com/photo.png',
      dialogError.ports
    );
    expect(dialogResult.ok).toBe(false);
    if (!dialogResult.ok) {
      expect(dialogResult.code).toBe('dialog-failed');
      expect(dialogResult.error).toContain('no focused window');
    }

    const writeError = fakeSaveImagePorts({ writeError: new Error('ENOSPC') });
    const writeResult = await saveImageFromUrlViaPort(
      'https://cdn.example.com/photo.png',
      writeError.ports
    );
    expect(writeResult.ok).toBe(false);
    if (!writeResult.ok) {
      expect(writeResult.code).toBe('write-failed');
      expect(writeResult.error).toContain('ENOSPC');
    }
    expect(writeError.calls.write).toHaveLength(0);
  });
});

// ─── IPC routing ──────────────────────────────────────────────────────────

describe('clipboard-bridge IPC handlers', () => {
  beforeEach(async () => {
    harness.handlers.clear();
    const { setClipboardBridgePortsForTesting, registerClipboardBridgeIpc } =
      await import('@electron/modules/clipboard-bridge/ipc');
    setClipboardBridgePortsForTesting(null);
    registerClipboardBridgeIpc();
  });

  it('registers exactly the clipboard invoke channels', () => {
    expect([...harness.handlers.keys()].sort()).toEqual([
      'clipboard:read',
      'clipboard:saveImageFromUrl',
      'clipboard:savePngDataUrl',
      'clipboard:write',
    ]);
  });

  it('coerces write input like the official and wraps port errors', async () => {
    const { setClipboardBridgePortsForTesting } =
      await import('@electron/modules/clipboard-bridge/ipc');
    const fake = fakeClipboardPort();
    setClipboardBridgePortsForTesting({ clipboard: fake.port });

    const write = harness.handlers.get('clipboard:write')!;
    expect(await write({ sender: {} }, 'from ipc')).toEqual({ ok: true });
    // Official coercion: null writes ''.
    expect(await write({ sender: {} }, null)).toEqual({ ok: true });
    expect(fake.written).toEqual(['from ipc', '']);

    const bad = fakeClipboardPort({ throwError: new Error('locked') });
    setClipboardBridgePortsForTesting({ clipboard: bad.port });
    const result = (await write({ sender: {} }, 'x')) as {
      ok: boolean;
      code?: string;
      error?: string;
    };
    expect(result.ok).toBe(false);
    expect(result.code).toBe('clipboard-write-failed');
    expect(result.error).toContain('locked');
  });

  it('returns clipboard text in an envelope and never rejects', async () => {
    const { setClipboardBridgePortsForTesting } =
      await import('@electron/modules/clipboard-bridge/ipc');
    setClipboardBridgePortsForTesting({ clipboard: fakeClipboardPort({ text: 'ipc-text' }).port });

    const read = harness.handlers.get('clipboard:read')!;
    expect(await read({ sender: {} })).toEqual({ ok: true, text: 'ipc-text' });

    setClipboardBridgePortsForTesting({
      clipboard: fakeClipboardPort({ throwError: new Error('busy') }).port,
    });
    const result = (await read({ sender: {} })) as { ok: boolean; code?: string };
    expect(result.ok).toBe(false);
    expect(result.code).toBe('clipboard-read-failed');
  });

  it('routes saveImageFromUrl through the injected ports', async () => {
    const { setClipboardBridgePortsForTesting } =
      await import('@electron/modules/clipboard-bridge/ipc');
    const buffer = Buffer.from('remote-image');
    const fake = fakeSaveImagePorts({ buffer, mimeType: 'image/webp' });
    setClipboardBridgePortsForTesting({
      fetch: fake.ports.fetch,
      saveDialog: fake.ports.saveDialog,
      fileWrite: fake.ports.fileWrite,
    });

    const save = harness.handlers.get('clipboard:saveImageFromUrl')!;

    const result = (await save({ sender: {} }, 'https://cdn.example.com/banner')) as {
      ok: boolean;
      saved?: boolean;
      filePath?: string;
    };
    expect(result).toEqual({ ok: true, saved: true, filePath: '/tmp/saved/photo.png' });
    // URL basename has no dot → MIME-derived default name.
    expect(fake.calls.dialog).toEqual([{ title: 'Save Image', defaultPath: 'image.webp' }]);
    expect(Buffer.from(fake.calls.write[0].data)).toEqual(buffer);

    // Blocked schemes never reach the fetch port.
    const blocked = (await save({ sender: {} }, 'file:///etc/passwd')) as {
      ok: boolean;
      code?: string;
    };
    expect(blocked.ok).toBe(false);
    expect(blocked.code).toBe('blocked-url-scheme');
    expect(fake.calls.fetch).toEqual(['https://cdn.example.com/banner']);
  });
});

// ─── Oria-native PNG save ─────────────────────────────────────────────────

function minimalPng(): Buffer {
  // Real 1x1 grayscale + alpha PNG, including the CRC after IEND.
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  );
}

function pngDataUrl(bytes: Uint8Array = minimalPng()): string {
  return `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`;
}

function fakeSavePngPorts(
  options: {
    dialog?: { canceled: boolean; filePath: string | null };
    dialogError?: Error;
    writeError?: Error;
  } = {}
): {
  calls: { dialog: unknown[]; write: Array<{ filePath: string; data: Uint8Array }> };
  ports: {
    saveDialog: {
      showSave(o: {
        title: string;
        defaultPath: string;
      }): Promise<{ canceled: boolean; filePath: string | null }>;
    };
    fileWrite: { writeAtomic(filePath: string, data: Uint8Array): Promise<void> };
  };
} {
  const calls: { dialog: unknown[]; write: Array<{ filePath: string; data: Uint8Array }> } = {
    dialog: [],
    write: [],
  };
  return {
    calls,
    ports: {
      saveDialog: {
        async showSave(dialogOptions: { title: string; defaultPath: string }) {
          calls.dialog.push(dialogOptions);
          if (options.dialogError) throw options.dialogError;
          return options.dialog ?? { canceled: false, filePath: '/tmp/saved/shot.png' };
        },
      },
      fileWrite: {
        async writeAtomic(filePath: string, data: Uint8Array) {
          if (options.writeError) throw options.writeError;
          calls.write.push({ filePath, data });
        },
      },
    },
  };
}

describe('clipboard-bridge PNG save (savePngDataUrlViaPort)', () => {
  it('accepts only a real, size-bounded PNG payload', async () => {
    const { decodePngDataUrl, isValidPngBuffer, SAVE_PNG_MAX_BYTES } =
      await import('@electron/modules/clipboard-bridge');

    expect(SAVE_PNG_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(isValidPngBuffer(minimalPng())).toBe(true);

    const corrupt = minimalPng();
    corrupt[43] ^= 1;
    expect(isValidPngBuffer(corrupt)).toBe(false);
    expect(isValidPngBuffer(minimalPng().subarray(0, -4))).toBe(false);
    // Wrong magic, truncated tail, or non-byte input all fail closed.
    expect(isValidPngBuffer(Buffer.from('not a png at all........'))).toBe(false);
    expect(isValidPngBuffer(minimalPng().subarray(0, minimalPng().length - 8))).toBe(false);

    expect(decodePngDataUrl(pngDataUrl())).not.toBeNull();
    for (const bad of [
      '',
      null,
      undefined,
      42,
      'data:image/jpeg;base64,aGVsbG8=',
      'data:image/png;base64,%%%%',
      'data:image/png;base64,',
      `data:image/png;base64,${Buffer.from('plain text not png!').toString('base64')}`,
    ]) {
      expect(decodePngDataUrl(bad)).toBeNull();
    }
  });

  it('accepts a valid PNG at the byte limit and rejects one extra byte even at the same encoded length', async () => {
    const { decodePngDataUrl, SAVE_PNG_MAX_BYTES } =
      await import('@electron/modules/clipboard-bridge');
    function withTextChunk(size: number) {
      const base = minimalPng();
      const chunk = Buffer.alloc(size - base.length, 65);
      chunk.writeUInt32BE(chunk.length - 12, 0);
      chunk.write('tEXtNote\0', 4, 'ascii');
      chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
      return pngDataUrl(Buffer.concat([base.subarray(0, -12), chunk, base.subarray(-12)]));
    }
    const exact = withTextChunk(SAVE_PNG_MAX_BYTES);
    const over = withTextChunk(SAVE_PNG_MAX_BYTES + 1);
    expect(over.length).toBe(exact.length);
    expect(decodePngDataUrl(exact)?.byteLength).toBe(SAVE_PNG_MAX_BYTES);
    expect(decodePngDataUrl(over)).toBeNull();
  });

  it('keeps optional padding and MIME case support without ignoring internal junk', async () => {
    const { decodePngDataUrl } = await import('@electron/modules/clipboard-bridge');
    const plain = pngDataUrl().replace(/=+$/, '');
    expect(decodePngDataUrl(plain.replace('image/png', 'IMAGE/PNG'))).toEqual(minimalPng());
    for (const bad of [plain + '===', plain + '!', plain.replace('iVB', 'i VB'), plain + '=A']) {
      expect(decodePngDataUrl(bad)).toBeNull();
    }
  });

  it('saves a PNG through the dialog + atomic write without any caller path', async () => {
    const { savePngDataUrlViaPort, SAVE_PNG_DIALOG_TITLE } =
      await import('@electron/modules/clipboard-bridge');
    const fake = fakeSavePngPorts();
    const png = minimalPng();

    const result = await savePngDataUrlViaPort(pngDataUrl(png), 'Checkout — hero', fake.ports);

    expect(result).toEqual({ ok: true, saved: true, filePath: '/tmp/saved/shot.png' });
    expect(fake.calls.dialog).toEqual([
      { title: SAVE_PNG_DIALOG_TITLE, defaultPath: 'Checkout-hero.png' },
    ]);
    expect(fake.calls.write).toHaveLength(1);
    expect(fake.calls.write[0].filePath).toBe('/tmp/saved/shot.png');
    expect(Buffer.from(fake.calls.write[0].data)).toEqual(png);
  });

  it('refuses invalid or oversized payloads before the dialog opens', async () => {
    const { savePngDataUrlViaPort, SAVE_PNG_MAX_BYTES } =
      await import('@electron/modules/clipboard-bridge');

    const notPng = fakeSavePngPorts();
    const bad = await savePngDataUrlViaPort(
      'data:image/png;base64,aGVsbG8=',
      'title',
      notPng.ports
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.code).toBe('invalid-png');
    expect(notPng.calls.dialog).toHaveLength(0);
    expect(notPng.calls.write).toHaveLength(0);

    const huge = fakeSavePngPorts();
    const hugeData = `data:image/png;base64,${Buffer.from('x'.repeat(SAVE_PNG_MAX_BYTES)).toString('base64')}`;
    const oversize = await savePngDataUrlViaPort(hugeData, 'title', huge.ports);
    expect(oversize.ok).toBe(false);
    if (!oversize.ok) expect(oversize.code).toBe('invalid-png');
    expect(huge.calls.dialog).toHaveLength(0);
    expect(huge.calls.write).toHaveLength(0);
  });

  it('reports a canceled dialog as saved:false and never writes', async () => {
    const { savePngDataUrlViaPort } = await import('@electron/modules/clipboard-bridge');

    const canceled = fakeSavePngPorts({ dialog: { canceled: true, filePath: null } });
    const result = await savePngDataUrlViaPort(pngDataUrl(), 'shot', canceled.ports);
    expect(result).toEqual({ ok: true, saved: false });
    expect(canceled.calls.write).toHaveLength(0);

    const noPath = fakeSavePngPorts({ dialog: { canceled: false, filePath: null } });
    const noPathResult = await savePngDataUrlViaPort(pngDataUrl(), 'shot', noPath.ports);
    expect(noPathResult).toEqual({ ok: true, saved: false });
    expect(noPath.calls.write).toHaveLength(0);
  });

  it('fails closed on dialog and write errors', async () => {
    const { savePngDataUrlViaPort } = await import('@electron/modules/clipboard-bridge');

    const dialogError = fakeSavePngPorts({ dialogError: new Error('no focused window') });
    const dialogResult = await savePngDataUrlViaPort(pngDataUrl(), 'shot', dialogError.ports);
    expect(dialogResult.ok).toBe(false);
    if (!dialogResult.ok) {
      expect(dialogResult.code).toBe('dialog-failed');
      expect(dialogResult.error).toContain('no focused window');
    }

    const writeError = fakeSavePngPorts({ writeError: new Error('ENOSPC') });
    const writeResult = await savePngDataUrlViaPort(pngDataUrl(), 'shot', writeError.ports);
    expect(writeResult.ok).toBe(false);
    if (!writeResult.ok) {
      expect(writeResult.code).toBe('write-failed');
      expect(writeResult.error).toContain('ENOSPC');
    }
    expect(writeError.calls.write).toHaveLength(0);
  });

  it('validates the PNG in the main process over IPC and never accepts a write path', async () => {
    const { setClipboardBridgePortsForTesting } =
      await import('@electron/modules/clipboard-bridge/ipc');
    const fake = fakeSavePngPorts();
    setClipboardBridgePortsForTesting({
      saveDialog: fake.ports.saveDialog,
      fileWrite: fake.ports.fileWrite,
    });

    const save = harness.handlers.get('clipboard:savePngDataUrl')!;

    const result = (await save({ sender: {} }, pngDataUrl(), 'Page title')) as {
      ok: boolean;
      saved?: boolean;
      filePath?: string;
    };
    expect(result).toEqual({ ok: true, saved: true, filePath: '/tmp/saved/shot.png' });
    // Title hint only drives the default name — the path comes from the dialog.
    expect(fake.calls.dialog).toEqual([{ title: 'Save Image', defaultPath: 'Page-title.png' }]);
    expect(fake.calls.write[0].filePath).toBe('/tmp/saved/shot.png');

    // Main-process validation rejects non-PNG input regardless of the caller.
    const rejected = (await save({ sender: {} }, 'data:image/png;base64,aGVsbG8=', 'x')) as {
      ok: boolean;
      code?: string;
    };
    expect(rejected.ok).toBe(false);
    expect(rejected.code).toBe('invalid-png');
    expect(fake.calls.write).toHaveLength(1);
    // There is no path argument at all — only data URL + title.
    expect(save.length).toBeLessThanOrEqual(3);
  });

  it('exposes the PNG save on the preload surface next to the untouched URL save', async () => {
    const { createClipboardApi } = await import('@electron/preload-api/clipboard');

    const invoke = vi.fn().mockResolvedValue({ ok: true, saved: false });
    const api = createClipboardApi({ invoke } as never);

    await api.savePngDataUrl(pngDataUrl(), 'My shot');
    await api.saveImageFromUrl('https://cdn.example.com/photo.png');

    expect(invoke.mock.calls).toEqual([
      ['clipboard:savePngDataUrl', pngDataUrl(), 'My shot'],
      ['clipboard:saveImageFromUrl', 'https://cdn.example.com/photo.png'],
    ]);
  });
});

// ─── Preload surface ──────────────────────────────────────────────────────

describe('clipboard-bridge preload surface', () => {
  it('invokes the exact F8 channels with the official flat trio shape', async () => {
    const { createClipboardApi } = await import('@electron/preload-api/clipboard');

    const invoke = vi.fn().mockResolvedValue({ ok: true });
    const api = createClipboardApi({ invoke } as never);

    await api.writeClipboard('copy me');
    await api.readClipboard();
    await api.saveImageFromUrl('https://cdn.example.com/photo.png');

    expect(invoke.mock.calls).toEqual([
      ['clipboard:write', 'copy me'],
      ['clipboard:read'],
      ['clipboard:saveImageFromUrl', 'https://cdn.example.com/photo.png'],
    ]);
  });

  it('spreads the flat trio into the top-level electronAPI shape', async () => {
    const { createElectronApi } = await import('@electron/preload-api/index');

    const invoke = vi.fn().mockResolvedValue({ ok: true });
    const api = createElectronApi({ invoke, on: vi.fn() } as never) as Record<string, unknown>;

    expect(typeof api.writeClipboard).toBe('function');
    expect(typeof api.readClipboard).toBe('function');
    expect(typeof api.saveImageFromUrl).toBe('function');

    await (api.writeClipboard as (text: string) => Promise<unknown>)('flat');
    expect(invoke.mock.calls.at(-1)).toEqual(['clipboard:write', 'flat']);
  });
});
