import { createHash } from 'node:crypto';
import { chmod, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  computeRuntimeTreeDigest,
  parseOriaCoreLocalizations,
  verifyLocalizedOriaCoreTree,
} from '../../tools/oria-core-localizations.mjs';
import { refreshOriaCoreLocalizations } from '../../tools/refresh-oria-core-localizations.mjs';

const temporaryDirectories: string[] = [];

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function oldSeparatorTreeDigest(files: Array<[string, string]>): string {
  const digest = createHash('sha256');
  for (const [relativePath, content] of [...files].sort(([left], [right]) =>
    left.localeCompare(right)
  )) {
    digest.update(relativePath);
    digest.update('\0');
    digest.update(content);
    digest.update('\0');
  }
  return digest.digest('hex');
}

const LOCALIZED_TREE_V2_SHA256 = 'cca1db4be8481f83000336b0b5eda5bb52bb0c0920da4e0d73eedd0658db99b6';

function clone<T>(value: T): T {
  return structuredClone(value);
}

const upstream = {
  schemaVersion: 1,
  baseCommit: 'a'.repeat(40),
  sourceSha256: 'b'.repeat(64),
  files: [
    {
      path: 'unchanged.py',
      executable: false,
      sha256: sha256('same'),
      size: 4,
    },
    {
      path: 'modified.py',
      executable: true,
      sha256: sha256('upstream'),
      size: 8,
    },
    {
      path: 'removed.py',
      executable: false,
      sha256: sha256('removed'),
      size: 7,
    },
  ],
};

const localizations = {
  schemaVersion: 2,
  baseCommit: 'a'.repeat(40),
  reasons: { adapter: 'New CC gateway adapter' },
  modified: [
    {
      path: 'modified.py',
      upstreamSha256: sha256('upstream'),
      currentSha256: sha256('localized'),
      reason: 'adapter',
    },
  ],
  added: [
    {
      path: 'newcc_extension.py',
      currentSha256: sha256('extension'),
      executable: false,
      reason: 'adapter',
    },
  ],
  deleted: [
    {
      path: 'removed.py',
      upstreamSha256: sha256('removed'),
      reason: 'adapter',
    },
  ],
};

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  );
});

async function createLocalizedTree(): Promise<string> {
  const sourceRoot = await mkdtemp(path.join(tmpdir(), 'oria-core-localizations-'));
  temporaryDirectories.push(sourceRoot);
  await writeFile(path.join(sourceRoot, 'unchanged.py'), 'same');
  await writeFile(path.join(sourceRoot, 'modified.py'), 'localized');
  await chmod(path.join(sourceRoot, 'modified.py'), 0o755);
  await writeFile(path.join(sourceRoot, 'newcc_extension.py'), 'extension');
  return sourceRoot;
}

describe('Hermes localization manifest v2', () => {
  it('parses the exact v2 shape and verifies modified, added, deleted and unchanged files', async () => {
    const sourceRoot = await createLocalizedTree();
    const parsed = parseOriaCoreLocalizations(localizations);

    await expect(
      verifyLocalizedOriaCoreTree({ sourceRoot, upstream, localizations: parsed })
    ).resolves.toEqual({
      runtimeSourceSha256: LOCALIZED_TREE_V2_SHA256,
      counts: { modified: 1, added: 1, deleted: 1 },
    });
    await expect(
      computeRuntimeTreeDigest(sourceRoot, ['unchanged.py', 'modified.py', 'newcc_extension.py'])
    ).resolves.toBe(LOCALIZED_TREE_V2_SHA256);
  });

  it('separates trees that collide under the old NUL-delimited encoding', async () => {
    const treeA = await mkdtemp(path.join(tmpdir(), 'oria-core-tree-a-'));
    const treeB = await mkdtemp(path.join(tmpdir(), 'oria-core-tree-b-'));
    temporaryDirectories.push(treeA, treeB);
    await writeFile(path.join(treeA, 'a'), 'x\0b');
    await writeFile(path.join(treeA, 'c'), 'y');
    await writeFile(path.join(treeB, 'a'), 'x');
    await writeFile(path.join(treeB, 'b'), 'c\0y');

    expect(
      oldSeparatorTreeDigest([
        ['a', 'x\0b'],
        ['c', 'y'],
      ])
    ).toBe(
      oldSeparatorTreeDigest([
        ['a', 'x'],
        ['b', 'c\0y'],
      ])
    );
    await expect(computeRuntimeTreeDigest(treeA, ['a', 'c'])).resolves.not.toBe(
      await computeRuntimeTreeDigest(treeB, ['a', 'b'])
    );
  });

  it.each([
    [
      'internal',
      async (sourceRoot: string) => {
        await writeFile(path.join(sourceRoot, 'target.py'), 'target');
        await symlink('target.py', path.join(sourceRoot, 'link.py'));
      },
    ],
    [
      'external',
      async (sourceRoot: string) => {
        const externalRoot = await mkdtemp(path.join(tmpdir(), 'oria-core-external-'));
        temporaryDirectories.push(externalRoot);
        const target = path.join(externalRoot, 'target.py');
        await writeFile(target, 'target');
        await symlink(target, path.join(sourceRoot, 'link.py'));
      },
    ],
    [
      'dangling',
      async (sourceRoot: string) => {
        await symlink('missing.py', path.join(sourceRoot, 'link.py'));
      },
    ],
  ])('rejects %s symbolic links before reading content', async (_kind, createLink) => {
    const sourceRoot = await mkdtemp(path.join(tmpdir(), 'oria-core-symlink-'));
    temporaryDirectories.push(sourceRoot);
    await createLink(sourceRoot);

    await expect(computeRuntimeTreeDigest(sourceRoot, ['link.py'])).rejects.toThrow(
      /link\.py.*symbolic links are unsupported/i
    );
  });

  it('rejects symbolic links during localized-tree verification', async () => {
    const sourceRoot = await createLocalizedTree();
    const externalRoot = await mkdtemp(path.join(tmpdir(), 'oria-core-verify-external-'));
    temporaryDirectories.push(externalRoot);
    const target = path.join(externalRoot, 'extension.py');
    await writeFile(target, 'extension');
    await rm(path.join(sourceRoot, 'newcc_extension.py'));
    await symlink(target, path.join(sourceRoot, 'newcc_extension.py'));

    await expect(
      verifyLocalizedOriaCoreTree({ sourceRoot, upstream, localizations })
    ).rejects.toThrow(/newcc_extension\.py.*symbolic links are unsupported/i);
  });

  it('rejects an unlisted symbolic link before classifying it as unlisted', async () => {
    const sourceRoot = await createLocalizedTree();
    await symlink('unchanged.py', path.join(sourceRoot, 'unlisted-link.py'));

    await expect(
      verifyLocalizedOriaCoreTree({ sourceRoot, upstream, localizations })
    ).rejects.toThrow(/unlisted-link\.py.*symbolic links are unsupported/i);
  });

  it.each(['../modified.py', './modified.py', 'nested//modified.py', 'nested\\modified.py'])(
    'rejects non-normalized or unsafe path %s',
    (unsafePath) => {
      const value = clone(localizations);
      value.modified[0].path = unsafePath;

      expect(() => parseOriaCoreLocalizations(value)).toThrow(/path/i);
    }
  );

  it('rejects duplicate paths across sections', () => {
    const value = clone(localizations);
    value.added[0].path = value.modified[0].path;

    expect(() => parseOriaCoreLocalizations(value)).toThrow(/duplicate/i);
  });

  it('rejects unknown reason IDs and empty reason explanations', () => {
    const unknown = clone(localizations);
    unknown.modified[0].reason = 'missing';
    const empty = clone(localizations);
    empty.reasons.adapter = '  ';

    expect(() => parseOriaCoreLocalizations(unknown)).toThrow(/reason/i);
    expect(() => parseOriaCoreLocalizations(empty)).toThrow(/reason/i);
  });

  it('rejects extra keys and non-lowercase SHA-256 digests', () => {
    const extra = clone(localizations) as typeof localizations & { unexpected?: boolean };
    extra.unexpected = true;
    const uppercase = clone(localizations);
    uppercase.modified[0].currentSha256 = uppercase.modified[0].currentSha256.toUpperCase();

    expect(() => parseOriaCoreLocalizations(extra)).toThrow(/unexpected|allowed/i);
    expect(() => parseOriaCoreLocalizations(uppercase)).toThrow(/sha-256/i);
  });

  it('rejects wrong current and repeated upstream hashes', async () => {
    const sourceRoot = await createLocalizedTree();
    const wrongCurrent = clone(localizations);
    wrongCurrent.modified[0].currentSha256 = 'c'.repeat(64);
    const wrongUpstream = clone(localizations);
    wrongUpstream.deleted[0].upstreamSha256 = 'd'.repeat(64);

    await expect(
      verifyLocalizedOriaCoreTree({ sourceRoot, upstream, localizations: wrongCurrent })
    ).rejects.toThrow(/digest|hash/i);
    await expect(
      verifyLocalizedOriaCoreTree({ sourceRoot, upstream, localizations: wrongUpstream })
    ).rejects.toThrow(/digest|hash/i);
  });

  it('rejects an unlisted actual file', async () => {
    const sourceRoot = await createLocalizedTree();
    await mkdir(path.join(sourceRoot, 'nested'));
    await writeFile(path.join(sourceRoot, 'nested', 'surprise.py'), 'surprise');

    await expect(
      verifyLocalizedOriaCoreTree({ sourceRoot, upstream, localizations })
    ).rejects.toThrow(/unlisted/i);
  });

  it('rejects a missing non-deleted upstream file', async () => {
    const sourceRoot = await createLocalizedTree();
    await rm(path.join(sourceRoot, 'unchanged.py'));

    await expect(
      verifyLocalizedOriaCoreTree({ sourceRoot, upstream, localizations })
    ).rejects.toThrow(/missing/i);
  });

  it('rejects executable mode drift for an upstream file', async () => {
    const sourceRoot = await createLocalizedTree();
    await chmod(path.join(sourceRoot, 'modified.py'), 0o644);

    await expect(
      verifyLocalizedOriaCoreTree({ sourceRoot, upstream, localizations })
    ).rejects.toThrow(/mode|executable/i);
  });

  it('rejects executable mode drift for an added file', async () => {
    const sourceRoot = await createLocalizedTree();
    await chmod(path.join(sourceRoot, 'newcc_extension.py'), 0o755);

    await expect(
      verifyLocalizedOriaCoreTree({ sourceRoot, upstream, localizations })
    ).rejects.toThrow(/newcc_extension\.py.*executable mode/i);
  });

  it('normalizes modes when the filesystem cannot preserve executable bits', async () => {
    const sourceRoot = await createLocalizedTree();
    await chmod(path.join(sourceRoot, 'unchanged.py'), 0o755);
    await chmod(path.join(sourceRoot, 'modified.py'), 0o644);
    await chmod(path.join(sourceRoot, 'newcc_extension.py'), 0o755);

    await expect(
      verifyLocalizedOriaCoreTree({ sourceRoot, upstream, localizations, modeAuthoritative: false })
    ).resolves.toEqual({
      runtimeSourceSha256: LOCALIZED_TREE_V2_SHA256,
      counts: { modified: 1, added: 1, deleted: 1 },
    });
  });

  it('excludes generated paths from both provenance and the actual source tree', async () => {
    const sourceRoot = await createLocalizedTree();
    await mkdir(path.join(sourceRoot, '.pytest-cache'));
    await writeFile(path.join(sourceRoot, '.pytest-cache', 'state.json'), 'generated');
    const provenance = clone(upstream);
    provenance.files.push({
      path: 'apps/desktop/build/generated.js',
      executable: false,
      sha256: sha256('generated upstream'),
      size: 18,
    });

    await expect(
      verifyLocalizedOriaCoreTree({ sourceRoot, upstream: provenance, localizations })
    ).resolves.toMatchObject({ counts: { modified: 1, added: 1, deleted: 1 } });
  });
});

describe('Hermes localization manifest refresh', () => {
  async function writeRefreshInputs(sourceRoot: string) {
    const manifestPath = path.join(sourceRoot, '..', `${path.basename(sourceRoot)}-manifest.json`);
    const upstreamPath = path.join(sourceRoot, '..', `${path.basename(sourceRoot)}-upstream.json`);
    temporaryDirectories.push(manifestPath, upstreamPath);
    const stale = clone(localizations);
    stale.modified[0].upstreamSha256 = '0'.repeat(64);
    stale.modified[0].currentSha256 = '0'.repeat(64);
    stale.added[0].currentSha256 = '0'.repeat(64);
    stale.added[0].executable = true;
    stale.deleted[0].upstreamSha256 = '0'.repeat(64);
    await writeFile(manifestPath, `${JSON.stringify(stale, null, 2)}\n`);
    await writeFile(upstreamPath, `${JSON.stringify(upstream, null, 2)}\n`);
    return { manifestPath, upstreamPath };
  }

  it('refreshes hashes and executable flags only for already classified differences', async () => {
    const sourceRoot = await createLocalizedTree();
    const { manifestPath, upstreamPath } = await writeRefreshInputs(sourceRoot);

    await expect(
      refreshOriaCoreLocalizations({ sourceRoot, upstreamPath, manifestPath })
    ).resolves.toEqual({
      runtimeSourceSha256: LOCALIZED_TREE_V2_SHA256,
      counts: { modified: 1, added: 1, deleted: 1 },
    });
    expect(JSON.parse(await readFile(manifestPath, 'utf8'))).toEqual(localizations);
  });

  it('reports every unclassified path without rewriting the manifest', async () => {
    const sourceRoot = await createLocalizedTree();
    const { manifestPath, upstreamPath } = await writeRefreshInputs(sourceRoot);
    await writeFile(path.join(sourceRoot, 'unclassified.py'), 'surprise');
    const before = await readFile(manifestPath, 'utf8');

    await expect(
      refreshOriaCoreLocalizations({ sourceRoot, upstreamPath, manifestPath })
    ).rejects.toThrow(/unclassified\.py/);
    await expect(readFile(manifestPath, 'utf8')).resolves.toBe(before);
  });

  it.each([
    {
      name: 'stale modified classification',
      mutate(manifest: typeof localizations) {
        manifest.modified[0].path = 'unchanged.py';
      },
      diagnostics: ['unclassified modified path: modified.py', 'stale modified path: unchanged.py'],
    },
    {
      name: 'stale added classification',
      mutate(manifest: typeof localizations) {
        manifest.added[0].path = 'stale_extension.py';
      },
      diagnostics: [
        'unclassified added path: newcc_extension.py',
        'stale added path: stale_extension.py',
      ],
    },
    {
      name: 'stale deleted classification',
      mutate(manifest: typeof localizations) {
        manifest.deleted[0].path = 'unchanged.py';
      },
      diagnostics: ['unclassified deleted path: removed.py', 'stale deleted path: unchanged.py'],
    },
    {
      name: 'modified path filed under added',
      mutate(manifest: typeof localizations) {
        manifest.modified = [];
        manifest.added.push({
          path: 'modified.py',
          currentSha256: '0'.repeat(64),
          executable: true,
          reason: 'adapter',
        });
      },
      diagnostics: ['unclassified modified path: modified.py', 'stale added path: modified.py'],
    },
    {
      name: 'added path filed under modified',
      mutate(manifest: typeof localizations) {
        manifest.added = [];
        manifest.modified.push({
          path: 'newcc_extension.py',
          upstreamSha256: '0'.repeat(64),
          currentSha256: '0'.repeat(64),
          reason: 'adapter',
        });
      },
      diagnostics: [
        'stale modified path: newcc_extension.py',
        'unclassified added path: newcc_extension.py',
      ],
    },
    {
      name: 'deleted path filed under added',
      mutate(manifest: typeof localizations) {
        manifest.deleted = [];
        manifest.added.push({
          path: 'removed.py',
          currentSha256: '0'.repeat(64),
          executable: false,
          reason: 'adapter',
        });
      },
      diagnostics: ['stale added path: removed.py', 'unclassified deleted path: removed.py'],
    },
  ])('refuses $name atomically with complete diagnostics', async ({ mutate, diagnostics }) => {
    const sourceRoot = await createLocalizedTree();
    const { manifestPath, upstreamPath } = await writeRefreshInputs(sourceRoot);
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as typeof localizations;
    mutate(manifest);
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const before = await readFile(manifestPath, 'utf8');

    let thrown: unknown;
    try {
      await refreshOriaCoreLocalizations({ sourceRoot, upstreamPath, manifestPath });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    const message = (thrown as Error).message;
    expect(message).toContain('Oria Core localization refresh refused to rewrite the manifest');
    for (const diagnostic of diagnostics) expect(message).toContain(diagnostic);
    await expect(readFile(manifestPath, 'utf8')).resolves.toBe(before);
  });

  it('leaves the manifest byte-for-byte unchanged when a symbolic link is discovered', async () => {
    const sourceRoot = await createLocalizedTree();
    const { manifestPath, upstreamPath } = await writeRefreshInputs(sourceRoot);
    const externalRoot = await mkdtemp(path.join(tmpdir(), 'oria-core-refresh-external-'));
    temporaryDirectories.push(externalRoot);
    const target = path.join(externalRoot, 'extension.py');
    await writeFile(target, 'extension');
    await rm(path.join(sourceRoot, 'newcc_extension.py'));
    await symlink(target, path.join(sourceRoot, 'newcc_extension.py'));
    const before = await readFile(manifestPath, 'utf8');

    await expect(
      refreshOriaCoreLocalizations({ sourceRoot, upstreamPath, manifestPath })
    ).rejects.toThrow(/newcc_extension\.py.*symbolic links are unsupported/i);
    await expect(readFile(manifestPath, 'utf8')).resolves.toBe(before);
  });
});
