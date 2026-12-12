import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const AVATAR_ROOT = path.join(process.cwd(), 'src', 'resources', 'user-pictures-preview');
const MAX_AVATAR_EDGE = 128;
const MAX_AVATAR_BYTES = 2_000_000;

async function avatarPaths(): Promise<string[]> {
  const categories = await readdir(AVATAR_ROOT, { withFileTypes: true });
  const files = await Promise.all(
    categories
      .filter((entry) => entry.isDirectory())
      .map(async (category) => {
        const categoryRoot = path.join(AVATAR_ROOT, category.name);
        return (await readdir(categoryRoot, { withFileTypes: true }))
          .filter((entry) => entry.isFile() && entry.name.endsWith('.png'))
          .map((entry) => path.join(categoryRoot, entry.name));
      })
  );
  return files.flat().sort();
}

describe('built-in avatar asset budget', () => {
  it('keeps every preset at retina resolution for its 64px maximum display size', async () => {
    const paths = await avatarPaths();
    expect(paths).toHaveLength(43);

    for (const filePath of paths) {
      const png = await readFile(filePath);
      expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
      expect(png.readUInt32BE(16), path.relative(AVATAR_ROOT, filePath)).toBeLessThanOrEqual(
        MAX_AVATAR_EDGE
      );
      expect(png.readUInt32BE(20), path.relative(AVATAR_ROOT, filePath)).toBeLessThanOrEqual(
        MAX_AVATAR_EDGE
      );
    }
  });

  it('prevents the avatar preset collection from silently bloating the renderer', async () => {
    const sizes = await Promise.all((await avatarPaths()).map((filePath) => stat(filePath)));
    expect(sizes.reduce((total, entry) => total + entry.size, 0)).toBeLessThanOrEqual(
      MAX_AVATAR_BYTES
    );
  });
});
