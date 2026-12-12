import { realpathSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SessionWorkspaceAuthority } from '../../electron/modules/workspace-authority/service';
import {
  isPathWithinRoot,
  normalizePathForComparison,
  pathsReferToSameLocation,
  stripWindowsExtendedPrefix,
} from '../../electron/shared/path-identity';

describe('stripWindowsExtendedPrefix', () => {
  it.each([
    ['\\\\?\\C:\\Repo\\File.txt', 'C:\\Repo\\File.txt'],
    ['\\\\?\\UNC\\Server\\Share\\Repo', '\\\\Server\\Share\\Repo'],
    ['C:\\Repo', 'C:\\Repo'],
    ['\\\\Server\\Share', '\\\\Server\\Share'],
    ['/Repo', '/Repo'],
  ])('strips only the extended prefix from %s', (input, expected) => {
    expect(stripWindowsExtendedPrefix(input)).toBe(expected);
  });
});

describe('Windows path identity', () => {
  it.each([
    ['C:/Repo\\Sub/../File.TXT/', 'c:\\repo\\file.txt'],
    ['\\\\?\\C:\\Repo\\', 'c:\\repo'],
    ['\\\\?\\UNC\\Server\\Share\\Repo\\', '\\\\server\\share\\repo'],
    ['C:/', 'c:\\'],
  ])('normalizes %s for comparison', (input, expected) => {
    expect(normalizePathForComparison(input, 'win32')).toBe(expected);
  });

  it.each([
    ['C:\\Repo\\File.txt', 'c:/repo/FILE.TXT', true],
    ['\\\\?\\C:\\Repo', 'c:/repo/', true],
    ['\\\\?\\UNC\\Server\\Share\\Repo', '\\\\server\\share\\REPO', true],
    ['C:\\Repo', 'D:\\Repo', false],
    ['C:\\', 'C:', false],
  ])('compares %s and %s for equality', (left, right, expected) => {
    expect(pathsReferToSameLocation(left, right, 'win32')).toBe(expected);
  });

  it.each([
    ['C:\\Repo', 'c:/REPO/', true],
    ['C:\\Repo', '\\\\?\\c:\\repo\\child.txt', true],
    ['C:\\Repo', 'C:\\repo-other\\child.txt', false],
    ['C:\\Repo', 'C:\\Repo\\..\\outside.txt', false],
    ['C:\\', 'c:/repo', true],
    ['C:\\', 'D:\\repo', false],
    ['\\\\?\\UNC\\Server\\Share\\', '\\\\server\\share\\repo', true],
    ['\\\\Server\\Share', '\\\\server\\share-other\\repo', false],
  ])('checks containment of %s and %s', (root, target, expected) => {
    expect(isPathWithinRoot(root, target, 'win32')).toBe(expected);
  });
});

describe('Linux path identity', () => {
  it.each([
    ['/Repo/Sub/../File.TXT/', '/Repo/File.TXT'],
    ['/Repo/file\\name/', '/Repo/file\\name'],
    ['/', '/'],
  ])('normalizes %s while preserving case and backslashes', (input, expected) => {
    expect(normalizePathForComparison(input, 'linux')).toBe(expected);
  });

  it.each([
    ['/Repo/', '/Repo', true],
    ['/Repo', '/repo', false],
  ])('compares %s and %s for equality', (left, right, expected) => {
    expect(pathsReferToSameLocation(left, right, 'linux')).toBe(expected);
  });

  it.each([
    ['/repo/', '/repo', true],
    ['/repo/', '/repo/child.txt', true],
    ['/repo', '/Repo/child.txt', false],
    ['/repo', '/repo-other/child.txt', false],
    ['/repo', '/repo/../outside.txt', false],
    ['/', '/repo', true],
  ])('checks containment of %s and %s', (root, target, expected) => {
    expect(isPathWithinRoot(root, target, 'linux')).toBe(expected);
  });
});

it('resolves a legacy project session whose persisted root includes a trailing separator', async () => {
  const root = realpathSync(process.cwd());
  const authority = new SessionWorkspaceAuthority({
    store: {
      getSessionById: async (id) => ({
        id,
        title: '',
        description: '',
        updated_at: '',
        mode: '',
        workspace_kind: 'project',
        workspace_root: root + path.sep,
      }),
      getAllProjects: async () => [
        {
          id: 'project',
          name: '',
          description: '',
          root_path: root,
          created_at: '',
          updated_at: '',
        },
      ],
    },
    listManagedWorktrees: async () => [],
  });

  await expect(authority.resolve('session')).resolves.toMatchObject({
    projectId: 'project',
    workspaceRoot: root,
  });
});
