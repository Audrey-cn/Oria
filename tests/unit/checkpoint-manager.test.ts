import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  createCheckpoint,
  listCheckpoints,
  restoreCheckpoint,
  deleteCheckpoint,
} from '@electron/modules/change-tracker/checkpoint-manager';
import { setChangeTrackerMetadataDir } from '@electron/modules/change-tracker/persistence';

let root: string;
let metadataRoot: string;

async function write(rel: string, content: string) {
  const abs = path.join(root, rel);
  await fsp.mkdir(path.dirname(abs), { recursive: true });
  await fsp.writeFile(abs, content);
}
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const exists = (rel: string) => fs.existsSync(path.join(root, rel));

beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'cp-'));
  metadataRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'cp-metadata-'));
  setChangeTrackerMetadataDir(metadataRoot);
});
afterEach(() => {
  setChangeTrackerMetadataDir(null);
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(metadataRoot, { recursive: true, force: true });
});

describe('checkpoint create + list', () => {
  it('captures the workspace into a named checkpoint', async () => {
    await write('src/a.ts', 'original A');
    await write('src/b.ts', 'original B');

    const cp = await createCheckpoint(root, 'before refactor', 1000);
    expect(cp.name).toBe('before refactor');
    expect(cp.fileCount).toBe(2);
    expect(cp.files.sort()).toEqual(['src/a.ts', 'src/b.ts']);

    const list = await listCheckpoints(root);
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(cp.id);
  });

  it('lists checkpoints newest first', async () => {
    await write('a.ts', 'x');
    const c1 = await createCheckpoint(root, 'first', 1000);
    const c2 = await createCheckpoint(root, 'second', 2000);
    const list = await listCheckpoints(root);
    expect(list.map((c) => c.id)).toEqual([c2.id, c1.id]);
  });
});

describe('restoreCheckpoint (rollback)', () => {
  it('rewrites modified files back to the checkpointed content', async () => {
    await write('src/a.ts', 'good version');
    const cp = await createCheckpoint(root, 'safe', 1000);

    await write('src/a.ts', 'BROKEN version');
    expect(read('src/a.ts')).toBe('BROKEN version');

    const result = await restoreCheckpoint(root, cp.id);
    expect(result.restored).toContain('src/a.ts');
    expect(read('src/a.ts')).toBe('good version'); // rolled back
  });

  it('reports files added since the checkpoint but does not delete by default', async () => {
    await write('a.ts', 'a');
    const cp = await createCheckpoint(root, 'cp', 1000);
    await write('new-file.ts', 'added later');

    const result = await restoreCheckpoint(root, cp.id);
    expect(result.addedSince).toContain('new-file.ts');
    expect(result.deleted).toEqual([]);
    expect(exists('new-file.ts')).toBe(true); // preserved (non-destructive default)
  });

  it('deletes added-since files when deleteAdded is requested (full rollback)', async () => {
    await write('a.ts', 'a');
    const cp = await createCheckpoint(root, 'cp', 1000);
    await write('extra.ts', 'extra');

    const result = await restoreCheckpoint(root, cp.id, { deleteAdded: true });
    expect(result.deleted).toContain('extra.ts');
    expect(exists('extra.ts')).toBe(false);
  });

  it('throws for an unknown checkpoint id', async () => {
    await expect(restoreCheckpoint(root, 'cp-nope')).rejects.toThrow(/not found/i);
  });
});

describe('deleteCheckpoint', () => {
  it('removes a checkpoint', async () => {
    await write('a.ts', 'a');
    const cp = await createCheckpoint(root, 'cp', 1000);
    expect(await deleteCheckpoint(root, cp.id)).toBe(true);
    expect(await listCheckpoints(root)).toHaveLength(0);
  });

  it('rejects traversal ids without deleting files outside the checkpoint bucket', async () => {
    await write('victim/keep.txt', 'keep');

    await expect(deleteCheckpoint(root, '../../victim')).rejects.toThrow(/invalid checkpoint id/i);
    expect(read('victim/keep.txt')).toBe('keep');
  });
});

describe('legacy repository-local checkpoint compatibility', () => {
  it.each(['.oria-snapshots', '.newcc-snapshots'])(
    'lists and restores a checkpoint under %s read-only',
    async (directory) => {
      const id = 'cp-legacy';
      const checkpointRoot = path.join(root, directory, 'checkpoints', id);
      const relativePath = 'src/legacy.ts';
      const manifest = {
        id,
        name: 'legacy',
        createdAt: 1,
        fileCount: 1,
        files: [relativePath],
      };
      await fsp.mkdir(checkpointRoot, { recursive: true });
      await fsp.writeFile(path.join(checkpointRoot, 'manifest.json'), JSON.stringify(manifest));
      await fsp.writeFile(
        path.join(checkpointRoot, Buffer.from(relativePath).toString('base64url')),
        'legacy content'
      );
      await write(relativePath, 'new content');

      expect((await listCheckpoints(root)).map((checkpoint) => checkpoint.id)).toContain(id);
      const result = await restoreCheckpoint(root, id, { deleteAdded: true });
      expect(result.deleted).toEqual([]);
      expect(read(relativePath)).toBe('legacy content');
      expect(await deleteCheckpoint(root, id)).toBe(false);
      expect(fs.existsSync(checkpointRoot)).toBe(true);
    }
  );

  it('does not restore a legacy manifest path outside the workspace', async () => {
    const id = 'cp-unsafe';
    const checkpointRoot = path.join(root, '.newcc-snapshots', 'checkpoints', id);
    const unsafePath = `../${path.basename(root)}-outside.txt`;
    const outsidePath = path.resolve(root, unsafePath);
    await fsp.mkdir(checkpointRoot, { recursive: true });
    await fsp.writeFile(
      path.join(checkpointRoot, 'manifest.json'),
      JSON.stringify({
        id,
        name: 'unsafe legacy',
        createdAt: 1,
        fileCount: 1,
        files: [unsafePath],
      })
    );
    await fsp.writeFile(
      path.join(checkpointRoot, Buffer.from(unsafePath).toString('base64url')),
      'escaped'
    );

    const result = await restoreCheckpoint(root, id);
    expect(result.failed).toEqual([unsafePath]);
    expect(fs.existsSync(outsidePath)).toBe(false);
    await fsp.rm(outsidePath, { force: true });
  });

  it('ignores a malformed legacy manifest instead of trusting its file entries', async () => {
    const id = 'cp-malformed';
    const checkpointRoot = path.join(root, '.newcc-snapshots', 'checkpoints', id);
    await fsp.mkdir(checkpointRoot, { recursive: true });
    await fsp.writeFile(
      path.join(checkpointRoot, 'manifest.json'),
      JSON.stringify({ id, name: 'malformed', createdAt: 1, fileCount: 1, files: [null] })
    );

    expect((await listCheckpoints(root)).map((checkpoint) => checkpoint.id)).not.toContain(id);
    await expect(restoreCheckpoint(root, id)).rejects.toThrow(/not found/i);
  });
});
