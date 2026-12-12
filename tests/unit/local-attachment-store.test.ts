import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalAttachmentStore } from '../../electron/core/adapters/local-attachment-store';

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

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'newcc-local-attachment-store-'));
  tempDirs.push(dir);
  return dir;
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

describe('LocalAttachmentStore', () => {
  it('persists image bytes by SHA256 and dedupes repeated content', async () => {
    const root = await tempRoot();
    const store = new LocalAttachmentStore(root, { maxBytes: 1024, allowedMimes: ['image/png'] });
    const hash = sha256(PNG);

    const first = await store.put(PNG, '../screenshots/photo.png');
    const second = await store.put(PNG, 'renamed.png');

    expect(first).toEqual({
      id: `sha256:${hash}`,
      filename: 'photo.png',
      meta: {
        kind: 'image',
        mime: 'image/png',
        byteSize: 24,
        width: 800,
        height: 600,
        sha256: hash,
      },
    });
    expect(second).toEqual(first);
    await expect(store.get(first.id)).resolves.toEqual(first);
    expect(Array.from((await store.getBytes(first.id)) ?? [])).toEqual(Array.from(PNG));

    const objectFiles = await readdir(join(root, 'objects', hash.slice(0, 2)));
    expect(objectFiles).toEqual([hash]);

    const rawIndex = await readFile(join(root, 'index.json'), 'utf8');
    expect(rawIndex).toContain(`sha256:${hash}`);
    expect(rawIndex).toContain('photo.png');
    expect(rawIndex).not.toContain('screenshots');
    expect(rawIndex).not.toContain('../');
  });

  it('rejects attachments outside configured limits before writing the index', async () => {
    const root = await tempRoot();
    const store = new LocalAttachmentStore(root, { maxBytes: 10 });

    await expect(store.put(PNG, 'too-large.png')).rejects.toThrow(/over the/);
    await expect(readFile(join(root, 'index.json'), 'utf8')).rejects.toThrow();
  });

  it('returns undefined for invalid ids, invalid indexes, and missing objects', async () => {
    const root = await tempRoot();
    const store = new LocalAttachmentStore(root);
    const text = new TextEncoder().encode('hello');
    const hash = sha256(text);

    await expect(store.get('not-an-attachment-id')).resolves.toBeUndefined();

    await writeFile(join(root, 'index.json'), '{invalid', 'utf8');
    await expect(store.get(`sha256:${hash}`)).resolves.toBeUndefined();

    await writeFile(
      join(root, 'index.json'),
      JSON.stringify({
        attachments: {
          [`sha256:${hash}`]: {
            id: `sha256:${hash}`,
            filename: '/Users/example/private/note.txt',
            meta: {
              kind: 'text',
              mime: 'text/plain',
              byteSize: text.byteLength,
              sha256: hash,
            },
          },
        },
      }),
      'utf8'
    );

    await expect(store.get(`sha256:${hash}`)).resolves.toEqual({
      id: `sha256:${hash}`,
      filename: 'note.txt',
      meta: {
        kind: 'text',
        mime: 'text/plain',
        byteSize: text.byteLength,
        sha256: hash,
      },
    });
    await expect(store.getBytes(`sha256:${hash}`)).resolves.toBeUndefined();
  });
});
