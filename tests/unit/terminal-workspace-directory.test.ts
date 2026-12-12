// @vitest-environment jsdom
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveTerminalWorkspaceDirectory } from '../../electron/modules/terminal/workspace-directory';

describe('terminal workspace subdirectory authorization', () => {
  let base: string;
  beforeEach(async () => {
    base = await realpath(await mkdtemp(path.join(tmpdir(), 'newcc-terminal-directory-')));
    await mkdir(path.join(base, 'root', 'src'), { recursive: true });
    await mkdir(path.join(base, 'outside'));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });
  it('opens an existing selected directory inside the authorized root', async () => {
    expect(await resolveTerminalWorkspaceDirectory(path.join(base, 'root'), 'src')).toBe(
      path.join(base, 'root', 'src')
    );
    expect(
      await resolveTerminalWorkspaceDirectory(
        path.join(base, 'root'),
        path.join(base, 'root', 'src')
      )
    ).toBe(path.join(base, 'root', 'src'));
  });
  it('rejects traversal, absolute paths outside the root, files, and symlink escapes', async () => {
    const root = path.join(base, 'root');
    await symlink(path.join(base, 'outside'), path.join(root, 'escape'), 'dir');
    await writeFile(path.join(root, 'file'), 'text');
    for (const directory of [
      '../outside',
      path.join(base, 'outside'),
      'escape',
      'file',
      'missing',
      '\0',
    ])
      await expect(resolveTerminalWorkspaceDirectory(root, directory)).rejects.toThrow();
  });
});
