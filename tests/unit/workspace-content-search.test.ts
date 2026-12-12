import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@electron/app/resources', () => ({ getResourcePaths: () => ({}) }));

import { searchWorkspaceContent } from '@electron/ipc/workspace-content-search';

let root: string;
let sandbox: string;

beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(path.join(tmpdir(), 'oria-content-search-')));
  root = path.join(sandbox, 'workspace');
  await mkdir(root);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(sandbox, { recursive: true, force: true });
});

describe.each(['default', 'Node fallback'])('%s content search', (engine) => {
  beforeEach(() => {
    if (engine === 'Node fallback') vi.stubEnv('PATH', path.join(sandbox, 'empty-path'));
  });

  it('reports literal occurrences with one-based UTF-16 columns and workspace-relative paths', async () => {
    const file = path.join(root, '.notes');
    await writeFile(file, 'some line\r\n你好 A. a. ab\r\n');
    const result = await searchWorkspaceContent(root, 'a.');
    expect(result).toEqual({
      ok: true,
      truncated: false,
      matches: [4, 7].map((column) => ({
        path: file,
        relativePath: '.notes',
        line: 2,
        column,
        text: '你好 A. a. ab',
      })),
    });
    await expect(
      searchWorkspaceContent(root, 'A.', { caseSensitive: true })
    ).resolves.toMatchObject({
      matches: [{ column: 4 }],
    });
    await expect(
      searchWorkspaceContent(root, 'a[.]', { regex: true, caseSensitive: true })
    ).resolves.toMatchObject({ matches: [{ column: 7 }] });
    await expect(searchWorkspaceContent(root, '[', { regex: true })).resolves.toMatchObject({
      ok: false,
    });
  });

  it('skips excluded names, symlinks, binary files, oversize files, and long lines', async () => {
    for (const name of ['.git', 'node_modules', 'dist', 'out']) {
      await mkdir(path.join(root, name));
      await writeFile(path.join(root, name, 'skip.txt'), 'needle');
    }
    await writeFile(path.join(sandbox, 'outside.txt'), 'needle');
    await symlink(path.join(sandbox, 'outside.txt'), path.join(root, 'escape.txt'));
    await symlink(sandbox, path.join(root, 'escape-dir'), 'dir');
    await writeFile(path.join(root, 'binary'), '\0needle');
    await writeFile(path.join(root, 'long-line'), 'needle' + 'x'.repeat(240));
    await writeFile(path.join(root, 'large-file'), 'needle\n' + 'x'.repeat(1_048_576));
    await writeFile(path.join(root, 'keep'), 'needle');
    await expect(searchWorkspaceContent(root, 'needle')).resolves.toMatchObject({
      ok: true,
      truncated: false,
      matches: [{ relativePath: 'keep' }],
    });
  });

  it('reports truncation only if an additional match exists and clamps the limit', async () => {
    await writeFile(path.join(root, 'notes'), '-flag\n'.repeat(502));
    const limited = await searchWorkspaceContent(root, '-flag', { limit: 900 });
    expect(limited).toMatchObject({ ok: true, truncated: true });
    expect(limited.matches).toHaveLength(500);
    expect((await searchWorkspaceContent(root, '-flag')).matches).toHaveLength(150);
    await writeFile(path.join(root, 'notes'), '-flag\n');
    await expect(searchWorkspaceContent(root, '-flag', { limit: 1 })).resolves.toMatchObject({
      ok: true,
      truncated: false,
      matches: [{ line: 1 }],
    });
  });
});
