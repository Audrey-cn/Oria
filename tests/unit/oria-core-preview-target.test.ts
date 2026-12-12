import { constants } from 'node:fs';
import { lstat, mkdtemp, mkdir, open, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('Hermes preview target resolver', () => {
  it('accepts http(s) URLs and resolves a relative text file from the native cwd', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'oria-core-preview-'));
    tempDirs.push(cwd);
    await writeFile(path.join(cwd, 'report.md'), '# report');
    const { resolveOriaCorePreviewTarget } =
      await import('@electron/modules/oria-engine/preview-target');

    await expect(resolveOriaCorePreviewTarget(cwd, 'https://example.com/a')).resolves.toEqual({
      kind: 'url',
      source: 'https://example.com/a',
      label: 'https://example.com/a',
      url: 'https://example.com/a',
    });
    await expect(resolveOriaCorePreviewTarget(cwd, './report.md')).resolves.toMatchObject({
      kind: 'file',
      source: './report.md',
      label: 'report.md',
      path: await realpath(path.join(cwd, 'report.md')),
      previewKind: 'text',
      language: 'markdown',
      content: '# report',
      byteSize: 8,
      truncated: false,
    });
  });

  it('marks invalid UTF-8 read-only without rejecting a legitimate replacement character', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'oria-core-preview-encoding-'));
    tempDirs.push(cwd);
    await writeFile(path.join(cwd, 'legacy.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    await writeFile(path.join(cwd, 'valid.txt'), 'caf\uFFFD');
    const { resolveOriaCorePreviewTarget } =
      await import('@electron/modules/oria-engine/preview-target');
    await expect(resolveOriaCorePreviewTarget(cwd, 'legacy.txt')).resolves.toMatchObject({
      previewKind: 'text',
      content: 'caf\uFFFD',
      utf8Valid: false,
    });
    await expect(resolveOriaCorePreviewTarget(cwd, 'valid.txt')).resolves.toMatchObject({
      previewKind: 'text',
      content: 'caf\uFFFD',
      utf8Valid: true,
    });
  });

  it('rejects traversal, escaped symlinks, directories, and unsupported URL protocols', async () => {
    const base = await mkdtemp(path.join(tmpdir(), 'oria-core-preview-boundary-'));
    tempDirs.push(base);
    const cwd = path.join(base, 'workspace');
    await mkdir(cwd);
    await writeFile(path.join(base, 'outside.md'), 'private');
    await symlink(path.join(base, 'outside.md'), path.join(cwd, 'escape.md'));
    const { resolveOriaCorePreviewTarget } =
      await import('@electron/modules/oria-engine/preview-target');

    await expect(resolveOriaCorePreviewTarget(cwd, '../outside.md')).rejects.toThrow(
      /outside.*workspace/i
    );
    await expect(resolveOriaCorePreviewTarget(cwd, './escape.md')).rejects.toThrow(
      /outside.*workspace/i
    );
    await expect(resolveOriaCorePreviewTarget(cwd, '.')).rejects.toThrow(/regular file/i);
    await expect(resolveOriaCorePreviewTarget(cwd, 'file:///etc/passwd')).rejects.toThrow(
      /outside.*workspace/i
    );
    await expect(resolveOriaCorePreviewTarget(cwd, 'javascript:alert(1)')).rejects.toThrow(
      /unsupported/i
    );
  });

  it('caps reads at 1 MiB and reports binary files truthfully', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'oria-core-preview-limit-'));
    tempDirs.push(cwd);
    await writeFile(path.join(cwd, 'large.txt'), Buffer.alloc(1_048_577, 97));
    await writeFile(path.join(cwd, 'image.bin'), Buffer.from([1, 0, 2]));
    await writeFile(
      path.join(cwd, 'late-nul.bin'),
      Buffer.concat([Buffer.alloc(1_048_576, 97), Buffer.from([0])])
    );
    const { resolveOriaCorePreviewTarget } =
      await import('@electron/modules/oria-engine/preview-target');

    await expect(resolveOriaCorePreviewTarget(cwd, './large.txt')).resolves.toMatchObject({
      previewKind: 'text',
      byteSize: 1_048_577,
      truncated: true,
      content: 'a'.repeat(1_048_576),
    });
    await expect(resolveOriaCorePreviewTarget(cwd, './image.bin')).resolves.toMatchObject({
      previewKind: 'binary',
      content: '',
      byteSize: 3,
      truncated: false,
    });
    await expect(resolveOriaCorePreviewTarget(cwd, './late-nul.bin')).resolves.toMatchObject({
      previewKind: 'binary',
      content: '',
      byteSize: 1_048_577,
      truncated: true,
    });
  });

  it('fails closed when the opened handle identity differs from the canonical target', async () => {
    const close = vi.fn(async () => undefined);
    const read = vi.fn(async () => ({ bytesRead: 0, buffer: Buffer.alloc(0) }));
    const fileSystem = {
      realpath: vi.fn(async (value: string) => value),
      lstat: vi.fn(async () => ({ isFile: () => true, dev: 7, ino: 11 })),
      open: vi.fn(async () => ({
        stat: vi.fn(async () => ({ isFile: () => true, dev: 7, ino: 12, size: 4 })),
        read,
        close,
      })),
    };
    const { resolveOriaCorePreviewTarget } =
      await import('@electron/modules/oria-engine/preview-target');
    const resolveWithFileSystem = resolveOriaCorePreviewTarget as unknown as (
      cwd: string,
      target: string,
      fileSystem: typeof fileSystem
    ) => Promise<unknown>;

    await expect(resolveWithFileSystem('/workspace', './report.md', fileSystem)).rejects.toThrow(
      /changed.*open|identity/i
    );
    expect(fileSystem.open).toHaveBeenCalledWith(
      '/workspace/report.md',
      constants.O_RDONLY | constants.O_NOFOLLOW
    );
    expect(read).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it('fails closed when a validated ordinary file is replaced by an external symlink before open', async () => {
    const base = await mkdtemp(path.join(tmpdir(), 'oria-core-verified-race-'));
    tempDirs.push(base);
    const cwd = path.join(base, 'workspace');
    const outsidePath = path.join(base, 'outside.txt');
    const targetPath = path.join(cwd, 'notes.txt');
    await mkdir(cwd);
    await writeFile(targetPath, 'inside-content');
    await writeFile(outsidePath, 'external-secret');
    let swapped = false;
    const fileSystem = {
      realpath,
      lstat,
      open: async (target: string, flags: number) => {
        if (!swapped) {
          swapped = true;
          await rm(target);
          await symlink(outsidePath, target);
        }
        return open(target, flags);
      },
    };
    const { readVerifiedOriaCoreWorkspaceFile } =
      await import('@electron/modules/oria-engine/preview-target');

    await expect(
      readVerifiedOriaCoreWorkspaceFile(cwd, targetPath, fileSystem)
    ).rejects.toMatchObject({ code: 'ELOOP' });
    expect(await realpath(targetPath)).toBe(await realpath(outsidePath));
  });

  it('uses the sentinel byte rather than a stale handle size to report growth truncation', async () => {
    const maximum = 1_048_576;
    const fileSystem = {
      realpath: vi.fn(async (value: string) => value),
      lstat: vi.fn(async () => ({ isFile: () => true, dev: 7, ino: 11 })),
      open: vi.fn(async () => ({
        stat: vi.fn(async () => ({ isFile: () => true, dev: 7, ino: 11, size: maximum })),
        read: vi.fn(async (buffer: Buffer) => {
          buffer.fill(97);
          return { bytesRead: maximum + 1, buffer };
        }),
        close: vi.fn(async () => undefined),
      })),
    };
    const { resolveOriaCorePreviewTarget } =
      await import('@electron/modules/oria-engine/preview-target');
    const resolveWithFileSystem = resolveOriaCorePreviewTarget as unknown as (
      cwd: string,
      target: string,
      fileSystem: typeof fileSystem
    ) => Promise<{
      kind: 'file';
      byteSize: number;
      content: string;
      truncated: boolean;
      path: string;
    }>;

    await expect(
      resolveWithFileSystem('/workspace', './growing.txt', fileSystem)
    ).resolves.toMatchObject({
      kind: 'file',
      path: '/workspace/growing.txt',
      byteSize: maximum,
      content: 'a'.repeat(maximum),
      truncated: true,
    });
  });

  it('does not broaden an exact artifact grant to a different file in the same directory', async () => {
    const cwd = await realpath(await mkdtemp(path.join(tmpdir(), 'oria-core-exact-preview-')));
    tempDirs.push(cwd);
    const target = path.join(cwd, 'artifact.md');
    await writeFile(path.join(cwd, 'private.md'), 'private');
    await symlink(path.join(cwd, 'private.md'), target);
    const openFile = vi.fn(open);
    const { readVerifiedOriaCoreWorkspaceFile } =
      await import('@electron/modules/oria-engine/preview-target');

    await expect(
      readVerifiedOriaCoreWorkspaceFile(
        cwd,
        target,
        { realpath, lstat, open: openFile },
        undefined,
        {
          expectedRoot: cwd,
          expectedTarget: target,
        }
      )
    ).rejects.toThrow(/identity/i);
    expect(openFile).not.toHaveBeenCalled();
  });
});
