import { access, mkdir, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { redactString } from '../../electron/shared/sentry-pii-scrubber';

vi.mock('fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  return { ...actual, readFile: vi.fn(actual.readFile) };
});

import { readFile as mockedReadFile } from 'fs/promises';

const handlers = new Map<string, (...args: unknown[]) => unknown>();
const tempDirs: string[] = [];

const electronMock = vi.hoisted(() => ({
  userDataPath: '',
  tempPath: '',
  selectedWorkspacePath: '',
  selectedFilePaths: [] as string[],
}));

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((name: string) =>
      name === 'temp' ? electronMock.tempPath : electronMock.userDataPath
    ),
  },
  dialog: {
    showOpenDialog: vi.fn(async (options: { properties?: string[] }) => {
      if (options.properties?.includes('openFile')) {
        return electronMock.selectedFilePaths.length > 0
          ? { canceled: false, filePaths: electronMock.selectedFilePaths }
          : { canceled: true, filePaths: [] };
      }
      return electronMock.selectedWorkspacePath
        ? { canceled: false, filePaths: [electronMock.selectedWorkspacePath] }
        : { canceled: true, filePaths: [] };
    }),
    showSaveDialog: vi.fn(async () => ({ canceled: true, filePath: undefined })),
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    }),
  },
}));

function ipcEvent(senderId: number) {
  return {
    sender: {
      id: senderId,
      once: vi.fn(),
    },
  };
}

function buf(length: number, patches: Record<number, number[]>): Uint8Array {
  const b = new Uint8Array(length);
  for (const [offset, bytes] of Object.entries(patches)) {
    b.set(bytes, Number(offset));
  }
  return b;
}

const PNG = buf(24, {
  0: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  12: [0x49, 0x48, 0x44, 0x52],
  16: [0x00, 0x00, 0x03, 0x20],
  20: [0x00, 0x00, 0x02, 0x58],
});
const PDF = new TextEncoder().encode('%PDF-1.4\n%%EOF');

beforeEach(async () => {
  handlers.clear();
  vi.clearAllMocks();
  electronMock.userDataPath = await mkdtemp(join(tmpdir(), 'newcc-filesystem-attachment-user-'));
  electronMock.tempPath = await mkdtemp(join(tmpdir(), 'newcc-filesystem-attachment-temp-'));
  electronMock.selectedWorkspacePath = '';
  electronMock.selectedFilePaths = [];
  tempDirs.push(electronMock.userDataPath, electronMock.tempPath);
  const { resetLocalAttachmentStoreForTests } = await import('../../electron/modules/attachments');
  resetLocalAttachmentStoreForTests();
  const { loggerService } = await import('../../electron/modules/logger');
  loggerService.clear();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('filesystem attachment IPC', () => {
  it('uses an explicitly owned isolated attachment store only for the E2E process', async () => {
    const isolatedRoot = join(electronMock.tempPath, 'owned-attachment-store');
    vi.stubEnv('NEW_CC_E2E', '1');
    vi.stubEnv('NEW_CC_E2E_ATTACHMENT_STORE_ROOT', isolatedRoot);
    const { getLocalAttachmentStoreRoot } = await import('../../electron/modules/attachments');

    expect(getLocalAttachmentStoreRoot()).toBe(isolatedRoot);

    vi.stubEnv('NEW_CC_E2E', '0');
    expect(getLocalAttachmentStoreRoot()).toBe(join(electronMock.userDataPath, 'attachments'));
  });

  it('rejects HOME file access when the sender has no bound workspace', async () => {
    const homeFile = join(electronMock.userDataPath, 'private.txt');
    await writeFile(homeFile, 'private');
    const event = ipcEvent(101);

    const { registerFilesystemIpcHandlers } = await import('../../electron/ipc/filesystem.ipc');
    registerFilesystemIpcHandlers();

    await handlers.get('filesystem:closeWorkspace')?.(event);
    const result = (await handlers.get('filesystem:readFile')?.(event, homeFile)) as {
      success: boolean;
      content?: string;
    };

    expect(result).toEqual({
      success: false,
      error: 'File path is outside the workspace.',
    });
  });

  it('keeps workspace capabilities isolated between renderer windows', async () => {
    const workspaceA = await mkdtemp(join(tmpdir(), 'newcc-filesystem-window-a-'));
    const workspaceB = await mkdtemp(join(tmpdir(), 'newcc-filesystem-window-b-'));
    tempDirs.push(workspaceA, workspaceB);
    const fileA = join(workspaceA, 'a.txt');
    const fileB = join(workspaceB, 'b.txt');
    await writeFile(fileA, 'window-a');
    await writeFile(fileB, 'window-b');
    const eventA = ipcEvent(201);
    const eventB = ipcEvent(202);

    const { registerFilesystemIpcHandlers } = await import('../../electron/ipc/filesystem.ipc');
    registerFilesystemIpcHandlers();

    electronMock.selectedWorkspacePath = workspaceA;
    await handlers.get('filesystem:selectWorkspace')?.(eventA);
    electronMock.selectedWorkspacePath = workspaceB;
    await handlers.get('filesystem:selectWorkspace')?.(eventB);

    await expect(handlers.get('filesystem:readFile')?.(eventA, fileA)).resolves.toEqual({
      success: true,
      content: 'window-a',
    });
    await expect(handlers.get('filesystem:readFile')?.(eventA, fileB)).resolves.toEqual({
      success: false,
      error: 'File path is outside the workspace.',
    });
    await expect(handlers.get('filesystem:readFile')?.(eventB, fileB)).resolves.toEqual({
      success: true,
      content: 'window-b',
    });
  });

  it('reads the selected workspace root itself', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'newcc-filesystem-root-'));
    tempDirs.push(workspace);
    await writeFile(join(workspace, 'visible.txt'), 'hello');
    electronMock.selectedWorkspacePath = workspace;

    const { registerFilesystemIpcHandlers } = await import('../../electron/ipc/filesystem.ipc');
    registerFilesystemIpcHandlers();

    const event = ipcEvent(301);
    await handlers.get('filesystem:selectWorkspace')?.(event);
    const nodes = (await handlers.get('filesystem:readDirectory')?.(event, workspace)) as Array<{
      name: string;
    }>;

    expect(nodes.map((node) => node.name)).toContain('visible.txt');
  });

  it('rejects creating a file through a symlinked directory outside the workspace', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'newcc-filesystem-workspace-'));
    const outside = await mkdtemp(join(tmpdir(), 'newcc-filesystem-outside-'));
    tempDirs.push(workspace, outside);
    await mkdir(join(outside, 'target'));
    await symlink(join(outside, 'target'), join(workspace, 'escape'));
    electronMock.selectedWorkspacePath = workspace;

    const { registerFilesystemIpcHandlers } = await import('../../electron/ipc/filesystem.ipc');
    registerFilesystemIpcHandlers();

    const event = ipcEvent(302);
    await handlers.get('filesystem:selectWorkspace')?.(event);
    const escapedFile = join(workspace, 'escape', 'leak.txt');
    const result = (await handlers.get('filesystem:writeFile')?.(event, escapedFile, 'secret')) as {
      success: boolean;
    };

    expect(result.success).toBe(false);
    await expect(access(join(outside, 'target', 'leak.txt'))).rejects.toThrow();
  });

  it('stores clipboard files as local attachment ids', async () => {
    const { registerFilesystemIpcHandlers } = await import('../../electron/ipc/filesystem.ipc');
    const { getLocalAttachmentStore } = await import('../../electron/modules/attachments');

    registerFilesystemIpcHandlers();
    const saveClipboardFile = handlers.get('filesystem:saveClipboardFile');

    expect(saveClipboardFile).toBeDefined();
    const result = (await saveClipboardFile?.(
      {},
      '../capture.png',
      Buffer.from(PNG).toString('base64')
    )) as {
      success: boolean;
      filePath?: string;
      attachmentId?: string;
      attachmentRef?: { id: string; filename?: string; meta: { mime: string; width?: number } };
    };

    expect(result).toMatchObject({
      success: true,
      filePath: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      attachmentId: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      attachmentRef: {
        filename: 'capture.png',
        meta: {
          mime: 'image/png',
          width: 800,
        },
      },
    });
    expect(result.filePath).toBe(result.attachmentId);
    expect(
      Array.from((await getLocalAttachmentStore().getBytes(result.filePath ?? '')) ?? [])
    ).toEqual(Array.from(PNG));
  });

  it('imports selected files into the local attachment store instead of exposing paths', async () => {
    const imagePath = join(electronMock.tempPath, 'selected.png');
    await writeFile(imagePath, PNG);
    electronMock.selectedFilePaths = [imagePath];
    const { registerFilesystemIpcHandlers } = await import('../../electron/ipc/filesystem.ipc');
    const { getLocalAttachmentStore } = await import('../../electron/modules/attachments');

    registerFilesystemIpcHandlers();
    const selections = (await handlers.get('filesystem:selectFiles')?.({})) as Array<{
      id: string;
      filename: string;
    }>;

    expect(selections).toEqual([
      {
        id: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
        filename: 'selected.png',
      },
    ]);
    expect(selections[0]?.id).not.toContain(imagePath);
    expect(
      Array.from((await getLocalAttachmentStore().getBytes(selections[0]?.id ?? '')) ?? [])
    ).toEqual(Array.from(PNG));
  });

  it('rejects oversized selected files before reading their contents', async () => {
    const oversizedPath = join(electronMock.tempPath, 'oversized.pdf');
    await writeFile(oversizedPath, PDF);
    await truncate(oversizedPath, 16 * 1024 * 1024 + 1);
    electronMock.selectedFilePaths = [oversizedPath];
    const { registerFilesystemIpcHandlers } = await import('../../electron/ipc/filesystem.ipc');

    registerFilesystemIpcHandlers();
    await expect(handlers.get('filesystem:selectFiles')?.({})).resolves.toEqual([]);
    expect(vi.mocked(mockedReadFile)).not.toHaveBeenCalledWith(oversizedPath);
  });

  it('reports rejected selections while importing the valid files in a mixed selection', async () => {
    const validPath = join(electronMock.tempPath, 'valid.pdf');
    const oversizedPath = join(electronMock.tempPath, 'oversized.pdf');
    const missingPath = join(electronMock.tempPath, 'missing.pdf');
    const unreadablePath = join(electronMock.tempPath, 'unreadable.pdf');
    await writeFile(validPath, PDF);
    await writeFile(oversizedPath, PDF);
    await truncate(oversizedPath, 16 * 1024 * 1024 + 1);
    await writeFile(unreadablePath, PDF);
    electronMock.selectedFilePaths = [oversizedPath, missingPath, unreadablePath, validPath];
    vi.mocked(mockedReadFile).mockRejectedValueOnce(
      new Error('Permission denied for /home/oria-test/unreadable.pdf')
    );
    const { registerFilesystemIpcHandlers } = await import('../../electron/ipc/filesystem.ipc');
    const { getLocalAttachmentStore } = await import('../../electron/modules/attachments');
    const { loggerService } = await import('../../electron/modules/logger');

    registerFilesystemIpcHandlers();
    const selections = (await handlers.get('filesystem:selectFiles')?.({})) as Array<{
      id: string;
      filename: string;
    }>;

    expect(selections).toEqual([
      { id: expect.stringMatching(/^sha256:[a-f0-9]{64}$/), filename: 'valid.pdf' },
    ]);
    expect(await getLocalAttachmentStore().getBytes(selections[0].id)).toEqual(Buffer.from(PDF));
    expect(loggerService.getEntries('warn', undefined, 'filesystem')).toEqual([
      expect.objectContaining({
        data: {
          rejected: [
            { path: redactString(oversizedPath), reason: 'too-large', message: expect.any(String) },
            { path: redactString(missingPath), reason: 'read-error', message: expect.any(String) },
            {
              path: redactString(unreadablePath),
              reason: 'read-error',
              message: 'Permission denied for [REDACTED]/unreadable.pdf',
            },
          ],
        },
      }),
    ]);
  });

  it('imports a selected file at the size limit without reporting a rejection', async () => {
    const boundaryPath = join(electronMock.tempPath, 'boundary.pdf');
    await writeFile(boundaryPath, PDF);
    await truncate(boundaryPath, 16 * 1024 * 1024);
    electronMock.selectedFilePaths = [boundaryPath];
    const { registerFilesystemIpcHandlers } = await import('../../electron/ipc/filesystem.ipc');
    const { getLocalAttachmentStore } = await import('../../electron/modules/attachments');
    const { loggerService } = await import('../../electron/modules/logger');

    registerFilesystemIpcHandlers();
    const selections = (await handlers.get('filesystem:selectFiles')?.({})) as Array<{
      id: string;
      filename: string;
    }>;

    expect(selections).toEqual([
      { id: expect.stringMatching(/^sha256:[a-f0-9]{64}$/), filename: 'boundary.pdf' },
    ]);
    expect((await getLocalAttachmentStore().get(selections[0].id))?.meta.byteSize).toBe(
      16 * 1024 * 1024
    );
    expect(loggerService.getEntries('warn', undefined, 'filesystem')).toEqual([]);
  });

  it('returns an empty array without reporting a rejection when the picker is canceled', async () => {
    const { registerFilesystemIpcHandlers } = await import('../../electron/ipc/filesystem.ipc');
    const { loggerService } = await import('../../electron/modules/logger');
    registerFilesystemIpcHandlers();

    await expect(handlers.get('filesystem:selectFiles')?.({})).resolves.toEqual([]);
    expect(loggerService.getEntries('warn', undefined, 'filesystem')).toEqual([]);
    expect(mockedReadFile).not.toHaveBeenCalled();
  });

  it('collects store-backed and path-backed image attachments for model vision input', async () => {
    const { collectLocalAttachmentImageParts, storeLocalAttachmentBytes } =
      await import('../../electron/modules/attachments');
    const imageRef = await storeLocalAttachmentBytes(PNG, 'capture.png');
    const textRef = await storeLocalAttachmentBytes(new TextEncoder().encode('hello'), 'note.txt');
    const imagePath = join(electronMock.tempPath, 'local.png');
    await writeFile(imagePath, PNG);

    const parts = await collectLocalAttachmentImageParts([
      imageRef.id,
      textRef.id,
      imagePath,
      imageRef.id,
    ]);

    expect(parts).toEqual([
      { image: Buffer.from(PNG).toString('base64'), mediaType: 'image/png' },
      { image: Buffer.from(PNG).toString('base64'), mediaType: 'image/png' },
    ]);
  });

  it('collects store-backed and path-backed PDFs for native model file input', async () => {
    const { collectLocalAttachmentFileParts, storeLocalAttachmentBytes } =
      await import('../../electron/modules/attachments');
    const pdfRef = await storeLocalAttachmentBytes(PDF, '../spec.pdf');
    const textRef = await storeLocalAttachmentBytes(new TextEncoder().encode('hello'), 'note.txt');
    const pdfPath = join(electronMock.tempPath, 'local.pdf');
    await writeFile(pdfPath, PDF);

    const parts = await collectLocalAttachmentFileParts([
      pdfRef.id,
      textRef.id,
      pdfPath,
      pdfRef.id,
    ]);

    expect(parts).toEqual([
      {
        data: Buffer.from(PDF).toString('base64'),
        mediaType: 'application/pdf',
        filename: 'spec.pdf',
      },
      {
        data: Buffer.from(PDF).toString('base64'),
        mediaType: 'application/pdf',
        filename: 'local.pdf',
      },
    ]);
  });
});
