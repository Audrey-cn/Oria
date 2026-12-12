import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmod,
  copyFile,
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  readlink,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  ORIA_CORE_COMMIT,
  ORIA_CORE_VERSION,
  importOriaCoreRuntime,
} from '../../tools/import-oria-core-runtime.mjs';
import { verifyLocalizedOriaCoreTree } from '../../tools/oria-core-localizations.mjs';

const approvedHeadBySource = vi.hoisted(() => new Map<string, string>());
const filesystemFault = vi.hoisted(() => ({
  active: [] as Array<{
    operation: string;
    matches: (arguments_: string[]) => boolean;
    triggered: boolean;
  }>,
}));

const projectRoot = process.cwd();
const temporaryDirectories: string[] = [];

const approvedGitRunner = (source: string, args: string[], encoding: BufferEncoding = 'utf8') => {
  if (args[0] === 'rev-parse' && args[1] === 'HEAD' && approvedHeadBySource.has(source)) {
    return `${approvedHeadBySource.get(source)}\n`;
  }
  return execFileSync('git', ['-C', source, ...args], {
    encoding,
    maxBuffer: 32 * 1024 * 1024,
  });
};

const faultInjectingFilesystem = () => {
  const wrap =
    (operation: string, implementation: (...arguments_: unknown[]) => unknown) =>
    async (...arguments_: unknown[]) => {
      const printableArguments = arguments_.map((value) => String(value));
      const active = filesystemFault.active.find(
        (fault) =>
          !fault.triggered && fault.operation === operation && fault.matches(printableArguments)
      );
      if (active) {
        active.triggered = true;
        const error = new Error(`injected ${operation} failure`);
        Object.assign(error, { code: 'EIO' });
        throw error;
      }
      return implementation(...arguments_);
    };

  return {
    chmod,
    copyFile: wrap('copyFile', copyFile),
    lstat,
    mkdir,
    readFile,
    rename: wrap('rename', rename),
    rm: wrap('rm', rm),
    writeFile: wrap('writeFile', writeFile),
  };
};

const preservedSections = {
  python: {
    version: '3.13.15',
    distributionRelease: '20260807',
    artifacts: {
      'darwin-arm64': { url: 'https://example.test/python-arm64.tgz', sha256: 'a'.repeat(64) },
      'darwin-x64': { url: 'https://example.test/python-x64.tgz', sha256: 'b'.repeat(64) },
    },
  },
  buildDependencies: {
    'darwin-x64': {
      openssl: {
        version: 'fixture-openssl',
        url: 'https://example.test/openssl.tgz',
        sha256: 'c'.repeat(64),
      },
    },
  },
  entrypoint: { module: 'fixture.entry', protocol: 'fixture-protocol' },
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

async function createFixture(
  options: {
    version?: string;
    invalidManifest?: boolean;
    approvedHead?: boolean;
    trackedSymlink?: boolean;
    extraPaths?: string[];
    missing?: 'runtime' | 'manifest' | 'upstream' | 'localizations' | 'license' | 'license-parent';
  } = {}
) {
  const root = await mkdtemp(path.join(projectRoot, '.oria-core-import-test-'));
  temporaryDirectories.push(root);
  const source = path.join(root, 'source');
  const runtimeRoot = path.join(root, 'runtime');
  const destination = path.join(runtimeRoot, 'oria-engine');
  await mkdir(source, { recursive: true });
  await mkdir(destination, { recursive: true });
  await writeFile(path.join(source, 'LICENSE'), 'fixture license\n');
  await writeFile(
    path.join(source, 'pyproject.toml'),
    `[project]\nname = "fixture"\nversion = "${options.version ?? ORIA_CORE_VERSION}"\n`
  );
  await writeFile(path.join(source, 'uv.lock'), 'fixture lock\n');
  await writeFile(path.join(source, 'fixture.py'), 'print("fixture")\n');
  for (const relativePath of options.extraPaths ?? []) {
    const file = path.join(source, relativePath);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, 'fixture file\n');
  }
  if (options.trackedSymlink) {
    await writeFile(path.join(root, 'outside-secret.txt'), 'outside source\n');
    await symlink('../outside-secret.txt', path.join(source, 'tracked-link'));
  }
  await writeFile(path.join(destination, 'keep.txt'), 'existing destination\n');

  git(source, 'init', '-q');
  git(source, 'config', 'user.name', 'Hermes Import Test');
  git(source, 'config', 'user.email', 'hermes-import@example.test');
  git(source, 'add', '.');
  git(source, 'commit', '-qm', 'fixture');
  const commit = git(source, 'rev-parse', 'HEAD');
  if (options.approvedHead !== false) {
    approvedHeadBySource.set(source, ORIA_CORE_COMMIT);
  }
  const sourceRoot = path.relative(projectRoot, destination).split(path.sep).join('/');
  const manifest = options.invalidManifest
    ? { schemaVersion: 1 }
    : {
        schemaVersion: 2,
        oriaCore: {
          version: 'old-version',
          commit: 'd'.repeat(40),
          sourceRoot,
          upstreamSourceSha256: 'e'.repeat(64),
          runtimeSourceSha256: 'f'.repeat(64),
          dependencyLockSha256: '0'.repeat(64),
        },
        ...structuredClone(preservedSections),
      };
  await writeFile(
    path.join(runtimeRoot, 'engine-manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`
  );
  await writeFile(path.join(runtimeRoot, 'engine-upstream-files.json'), 'old upstream bytes\n');
  await writeFile(path.join(runtimeRoot, 'engine-localizations.json'), 'old localization bytes\n');
  await mkdir(path.join(runtimeRoot, 'licenses'), { recursive: true });
  await writeFile(
    path.join(runtimeRoot, 'licenses/THIRD_PARTY_HERMES_MIT.txt'),
    'old license bytes\n'
  );
  await chmod(destination, 0o750);
  await chmod(path.join(runtimeRoot, 'engine-manifest.json'), 0o640);
  await chmod(path.join(runtimeRoot, 'engine-upstream-files.json'), 0o604);
  await chmod(path.join(runtimeRoot, 'engine-localizations.json'), 0o644);
  await chmod(path.join(runtimeRoot, 'licenses'), 0o710);
  await chmod(path.join(runtimeRoot, 'licenses/THIRD_PARTY_HERMES_MIT.txt'), 0o600);
  if (options.missing === 'runtime') {
    await rm(destination, { recursive: true });
  } else if (options.missing === 'manifest') {
    await rm(path.join(runtimeRoot, 'engine-manifest.json'));
  } else if (options.missing === 'upstream') {
    await rm(path.join(runtimeRoot, 'engine-upstream-files.json'));
  } else if (options.missing === 'localizations') {
    await rm(path.join(runtimeRoot, 'engine-localizations.json'));
  } else if (options.missing === 'license') {
    await rm(path.join(runtimeRoot, 'licenses/THIRD_PARTY_HERMES_MIT.txt'));
  } else if (options.missing === 'license-parent') {
    await rm(path.join(runtimeRoot, 'licenses'), { recursive: true });
  }
  return { root, source, runtimeRoot, destination, commit, manifest };
}

async function snapshotNode(targetPath: string): Promise<unknown> {
  let metadata;
  try {
    metadata = await lstat(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'absent' };
    throw error;
  }
  const mode = metadata.mode & 0o777;
  if (metadata.isSymbolicLink()) {
    return { kind: 'symlink', mode, target: await readlink(targetPath) };
  }
  if (metadata.isDirectory()) {
    const children: Record<string, unknown> = {};
    for (const name of (await readdir(targetPath)).sort()) {
      children[name] = await snapshotNode(path.join(targetPath, name));
    }
    return { kind: 'directory', mode, children };
  }
  return {
    kind: 'file',
    mode,
    bytes: (await readFile(targetPath)).toString('base64'),
  };
}

async function snapshotPackage(fixture: Awaited<ReturnType<typeof createFixture>>) {
  const manifestPath = path.join(fixture.runtimeRoot, 'engine-manifest.json');
  const upstreamPath = path.join(fixture.runtimeRoot, 'engine-upstream-files.json');
  const localizationsPath = path.join(fixture.runtimeRoot, 'engine-localizations.json');
  const licensesPath = path.join(fixture.runtimeRoot, 'licenses');
  const licensePath = path.join(licensesPath, 'THIRD_PARTY_HERMES_MIT.txt');
  return {
    runtimeRoot: await snapshotNode(fixture.runtimeRoot),
    destination: await snapshotNode(fixture.destination),
    manifest: await snapshotNode(manifestPath),
    upstream: await snapshotNode(upstreamPath),
    localizations: await snapshotNode(localizationsPath),
    licensesParent: await snapshotNode(licensesPath),
    license: await snapshotNode(licensePath),
  };
}

async function transactionDebris(root: string, current = root): Promise<string[]> {
  const debris: string[] = [];
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const absolutePath = path.join(current, entry.name);
    if (entry.name.includes('.import-') || entry.name.includes('.backup-')) {
      debris.push(path.relative(root, absolutePath).split(path.sep).join('/'));
    }
    if (entry.isDirectory()) debris.push(...(await transactionDebris(root, absolutePath)));
  }
  return debris.sort();
}

function injectFilesystemFailure(operation: string, matches: (arguments_: string[]) => boolean) {
  filesystemFault.active.push({ operation, matches, triggered: false });
}

/**
 * Remove leaked `.oria-core-import-test-*` fixtures from the project root.
 * Importer safety requires destinations stay inside the repo, so these cannot
 * live in os.tmpdir(); crashed runs used to leave ~520-file dirs behind.
 * Only deletes entries older than 5 minutes so concurrent workers stay safe.
 */
async function cleanupLeakedImportFixtures(): Promise<void> {
  let entries: Awaited<ReturnType<typeof readdir>>;
  try {
    entries = await readdir(projectRoot, { withFileTypes: true });
  } catch {
    return;
  }
  const now = Date.now();
  await Promise.all(
    entries
      .filter(
        (entry) =>
          entry.isDirectory() &&
          (entry.name.startsWith('.oria-core-import-test-') ||
            entry.name.startsWith('.hermes-import-test-'))
      )
      .map(async (entry) => {
        const directory = path.join(projectRoot, entry.name);
        if (temporaryDirectories.includes(directory)) return;
        try {
          const stats = await lstat(directory);
          if (now - stats.mtimeMs < 5 * 60 * 1000) return;
          await rm(directory, { recursive: true, force: true });
        } catch {
          // concurrent deletion or permission issues are non-fatal
        }
      })
  );
}

// 负载余量（同 07d0410e flake 治理）：fs 密集 fixture 清理在全量并发 workers 下可超 10s。
beforeAll(async () => {
  await cleanupLeakedImportFixtures();
}, 60_000);

afterAll(async () => {
  await cleanupLeakedImportFixtures();
});

afterEach(async () => {
  filesystemFault.active = [];
  approvedHeadBySource.clear();
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  );
});

describe('Oria Core runtime importer', () => {
  it('rejects a dirty source worktree without changing the existing destination', async () => {
    const fixture = await createFixture();
    await writeFile(path.join(fixture.source, 'dirty.py'), 'dirty\n');

    await expect(
      importOriaCoreRuntime({
        runGit: approvedGitRunner,
        filesystem: faultInjectingFilesystem(),
        source: fixture.source,
        destination: fixture.destination,
        expectedCommit: ORIA_CORE_COMMIT,
        expectedVersion: ORIA_CORE_VERSION,
      })
    ).rejects.toThrow(/must be clean/i);
    await expect(readFile(path.join(fixture.destination, 'keep.txt'), 'utf8')).resolves.toBe(
      'existing destination\n'
    );
  });

  it('rejects a caller commit other than the immutable approved pin', async () => {
    const fixture = await createFixture();

    await expect(
      importOriaCoreRuntime({
        runGit: approvedGitRunner,
        filesystem: faultInjectingFilesystem(),
        source: fixture.source,
        destination: fixture.destination,
        expectedCommit: '0'.repeat(40),
        expectedVersion: ORIA_CORE_VERSION,
      })
    ).rejects.toThrow(/approved Oria Core pin/i);
    await expect(readFile(path.join(fixture.destination, 'keep.txt'), 'utf8')).resolves.toBe(
      'existing destination\n'
    );
  });

  it('rejects a clean self-consistent source at an unapproved commit without changing package bytes', async () => {
    const fixture = await createFixture({ approvedHead: false });
    const before = await snapshotPackage(fixture);

    await expect(
      importOriaCoreRuntime({
        runGit: approvedGitRunner,
        filesystem: faultInjectingFilesystem(),
        source: fixture.source,
        destination: fixture.destination,
        expectedCommit: fixture.commit,
        expectedVersion: ORIA_CORE_VERSION,
      })
    ).rejects.toThrow(/approved Oria Core pin/i);

    expect(await snapshotPackage(fixture)).toEqual(before);
    expect(await transactionDebris(fixture.runtimeRoot)).toEqual([]);
  });

  it('rejects a clean source whose HEAD is not the approved commit', async () => {
    const fixture = await createFixture({ approvedHead: false });
    const before = await snapshotPackage(fixture);

    await expect(
      importOriaCoreRuntime({
        runGit: approvedGitRunner,
        filesystem: faultInjectingFilesystem(),
        source: fixture.source,
        destination: fixture.destination,
        expectedCommit: ORIA_CORE_COMMIT,
        expectedVersion: ORIA_CORE_VERSION,
      })
    ).rejects.toThrow(/commit mismatch/i);

    expect(await snapshotPackage(fixture)).toEqual(before);
    expect(await transactionDebris(fixture.runtimeRoot)).toEqual([]);
  });

  it('keeps the approved release identity when upstream package metadata is 0.0.0', async () => {
    const fixture = await createFixture({ version: '0.0.0' });
    const result = await importOriaCoreRuntime({
      runGit: approvedGitRunner,
      source: fixture.source,
      destination: fixture.destination,
      expectedCommit: ORIA_CORE_COMMIT,
      expectedVersion: ORIA_CORE_VERSION,
    });
    expect(result.manifest.oriaCore.version).toBe(ORIA_CORE_VERSION);
    expect(result.manifest.oriaCore.commit).toBe(ORIA_CORE_COMMIT);
    expect(await readFile(path.join(fixture.destination, 'pyproject.toml'), 'utf8')).toContain(
      'version = "0.0.0"'
    );
  });

  it('rejects package versions other than 0.22.7 without changing the destination', async () => {
    const fixture = await createFixture({ version: '0.20.4' });

    await expect(
      importOriaCoreRuntime({
        runGit: approvedGitRunner,
        filesystem: faultInjectingFilesystem(),
        source: fixture.source,
        destination: fixture.destination,
        expectedCommit: ORIA_CORE_COMMIT,
        expectedVersion: ORIA_CORE_VERSION,
      })
    ).rejects.toThrow(/package version mismatch.*0\.22\.7.*0\.20\.4/i);
    await expect(readFile(path.join(fixture.destination, 'keep.txt'), 'utf8')).resolves.toBe(
      'existing destination\n'
    );
  });

  it('validates the existing manifest before replacing the destination', async () => {
    const fixture = await createFixture({ invalidManifest: true });

    await expect(
      importOriaCoreRuntime({
        runGit: approvedGitRunner,
        filesystem: faultInjectingFilesystem(),
        source: fixture.source,
        destination: fixture.destination,
        expectedCommit: ORIA_CORE_COMMIT,
        expectedVersion: ORIA_CORE_VERSION,
      })
    ).rejects.toThrow(/existing Oria Core runtime manifest/i);
    await expect(readFile(path.join(fixture.destination, 'keep.txt'), 'utf8')).resolves.toBe(
      'existing destination\n'
    );
  });

  it('rejects a tracked symlink before changing any package artifact', async () => {
    const fixture = await createFixture({ trackedSymlink: true });
    const before = await snapshotPackage(fixture);

    await expect(
      importOriaCoreRuntime({
        runGit: approvedGitRunner,
        filesystem: faultInjectingFilesystem(),
        source: fixture.source,
        destination: fixture.destination,
        expectedCommit: ORIA_CORE_COMMIT,
        expectedVersion: ORIA_CORE_VERSION,
      })
    ).rejects.toThrow(/symbolic link/i);

    expect(await snapshotPackage(fixture)).toEqual(before);
    expect(await transactionDebris(fixture.runtimeRoot)).toEqual([]);
  });

  const requiredLiveArtifacts = [
    { name: 'runtime directory', missing: 'runtime' },
    { name: 'runtime manifest', missing: 'manifest' },
    { name: 'upstream inventory', missing: 'upstream' },
    { name: 'localization manifest', missing: 'localizations' },
    { name: 'license file', missing: 'license' },
    { name: 'license parent directory', missing: 'license-parent' },
  ] as const;

  it.each(requiredLiveArtifacts)(
    'preflight-rejects a missing $name before staging changes package state',
    async ({ missing }) => {
      const fixture = await createFixture({ missing });
      const before = await snapshotPackage(fixture);
      injectFilesystemFailure('writeFile', (arguments_) =>
        arguments_[0].startsWith(
          `${path.join(fixture.runtimeRoot, 'engine-manifest.json')}.import-`
        )
      );

      await expect(
        importOriaCoreRuntime({
          runGit: approvedGitRunner,
          filesystem: faultInjectingFilesystem(),
          source: fixture.source,
          destination: fixture.destination,
          expectedCommit: ORIA_CORE_COMMIT,
          expectedVersion: ORIA_CORE_VERSION,
        })
      ).rejects.toThrow(/required live Oria Core package/i);

      expect(filesystemFault.active.every((fault) => !fault.triggered)).toBe(true);
      expect(await snapshotPackage(fixture)).toEqual(before);
      expect(await transactionDebris(fixture.runtimeRoot)).toEqual([]);
    }
  );

  const transactionFailures = [
    {
      name: 'manifest staging write',
      operation: 'writeFile',
      matches: (fixture: Awaited<ReturnType<typeof createFixture>>, arguments_: string[]) =>
        arguments_[0].startsWith(
          `${path.join(fixture.runtimeRoot, 'engine-manifest.json')}.import-`
        ),
    },
    {
      name: 'upstream metadata staging write',
      operation: 'writeFile',
      matches: (fixture: Awaited<ReturnType<typeof createFixture>>, arguments_: string[]) =>
        arguments_[0].startsWith(
          `${path.join(fixture.runtimeRoot, 'engine-upstream-files.json')}.import-`
        ),
    },
    {
      name: 'localization metadata staging write',
      operation: 'writeFile',
      matches: (fixture: Awaited<ReturnType<typeof createFixture>>, arguments_: string[]) =>
        arguments_[0].startsWith(
          `${path.join(fixture.runtimeRoot, 'engine-localizations.json')}.import-`
        ),
    },
    {
      name: 'license staging copy',
      operation: 'copyFile',
      matches: (fixture: Awaited<ReturnType<typeof createFixture>>, arguments_: string[]) =>
        arguments_[1].startsWith(
          `${path.join(fixture.runtimeRoot, 'licenses/THIRD_PARTY_HERMES_MIT.txt')}.import-`
        ),
    },
    ...[
      ['runtime', (fixture: Awaited<ReturnType<typeof createFixture>>) => fixture.destination],
      [
        'manifest',
        (fixture: Awaited<ReturnType<typeof createFixture>>) =>
          path.join(fixture.runtimeRoot, 'engine-manifest.json'),
      ],
      [
        'upstream metadata',
        (fixture: Awaited<ReturnType<typeof createFixture>>) =>
          path.join(fixture.runtimeRoot, 'engine-upstream-files.json'),
      ],
      [
        'localization metadata',
        (fixture: Awaited<ReturnType<typeof createFixture>>) =>
          path.join(fixture.runtimeRoot, 'engine-localizations.json'),
      ],
      [
        'license',
        (fixture: Awaited<ReturnType<typeof createFixture>>) =>
          path.join(fixture.runtimeRoot, 'licenses/THIRD_PARTY_HERMES_MIT.txt'),
      ],
    ].flatMap(([artifact, livePath]) => [
      {
        name: `${artifact} backup rename`,
        operation: 'rename',
        matches: (fixture: Awaited<ReturnType<typeof createFixture>>, arguments_: string[]) => {
          const live = livePath(fixture);
          return arguments_[0] === live && arguments_[1].startsWith(`${live}.backup-`);
        },
      },
      {
        name: `${artifact} staging-to-live rename`,
        operation: 'rename',
        matches: (fixture: Awaited<ReturnType<typeof createFixture>>, arguments_: string[]) => {
          const live = livePath(fixture);
          return arguments_[0].startsWith(`${live}.import-`) && arguments_[1] === live;
        },
      },
    ]),
  ];

  it.each(transactionFailures)(
    'rolls the whole package back after an injected $name failure',
    async ({ operation, matches }) => {
      const fixture = await createFixture();
      const before = await snapshotPackage(fixture);
      injectFilesystemFailure(operation, (arguments_) => matches(fixture, arguments_));

      await expect(
        importOriaCoreRuntime({
          runGit: approvedGitRunner,
          filesystem: faultInjectingFilesystem(),
          source: fixture.source,
          destination: fixture.destination,
          expectedCommit: ORIA_CORE_COMMIT,
          expectedVersion: ORIA_CORE_VERSION,
        })
      ).rejects.toThrow(/injected/i);

      expect(filesystemFault.active.every((fault) => fault.triggered)).toBe(true);
      expect(await snapshotPackage(fixture)).toEqual(before);
      expect(await transactionDebris(fixture.runtimeRoot)).toEqual([]);
    }
  );

  it('preserves the primary staging error when staging cleanup initially fails', async () => {
    const fixture = await createFixture();
    const before = await snapshotPackage(fixture);
    injectFilesystemFailure('writeFile', (arguments_) =>
      arguments_[0].startsWith(`${path.join(fixture.runtimeRoot, 'engine-manifest.json')}.import-`)
    );
    let runtimeStageRemoveCalls = 0;
    injectFilesystemFailure(
      'rm',
      (arguments_) =>
        arguments_[0].startsWith(`${fixture.destination}.import-`) &&
        ++runtimeStageRemoveCalls === 2
    );

    const failure = await importOriaCoreRuntime({
      runGit: approvedGitRunner,
      filesystem: faultInjectingFilesystem(),
      source: fixture.source,
      destination: fixture.destination,
      expectedCommit: ORIA_CORE_COMMIT,
      expectedVersion: ORIA_CORE_VERSION,
    }).then(
      () => new Error('expected the import to reject'),
      (error) => error
    );

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors[0]).toHaveProperty(
      'message',
      'injected writeFile failure'
    );
    expect((failure as Error).message).toMatch(/injected writeFile failure/i);
    expect(filesystemFault.active.every((fault) => fault.triggered)).toBe(true);
    expect(await snapshotPackage(fixture)).toEqual(before);
    expect(await transactionDebris(fixture.runtimeRoot)).toEqual([]);
  });

  it('preserves the primary promotion error when rollback cleanup initially fails', async () => {
    const fixture = await createFixture();
    const before = await snapshotPackage(fixture);
    const upstreamPath = path.join(fixture.runtimeRoot, 'engine-upstream-files.json');
    const localizationsPath = path.join(fixture.runtimeRoot, 'engine-localizations.json');
    injectFilesystemFailure(
      'rename',
      (arguments_) =>
        arguments_[0].startsWith(`${localizationsPath}.import-`) &&
        arguments_[1] === localizationsPath
    );
    injectFilesystemFailure('rm', (arguments_) => arguments_[0] === upstreamPath);

    const failure = await importOriaCoreRuntime({
      runGit: approvedGitRunner,
      filesystem: faultInjectingFilesystem(),
      source: fixture.source,
      destination: fixture.destination,
      expectedCommit: ORIA_CORE_COMMIT,
      expectedVersion: ORIA_CORE_VERSION,
    }).then(
      () => new Error('expected the import to reject'),
      (error) => error
    );

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors[0]).toHaveProperty(
      'message',
      'injected rename failure'
    );
    expect((failure as Error).message).toMatch(/injected rename failure/i);
    expect(filesystemFault.active.every((fault) => fault.triggered)).toBe(true);
    expect(await snapshotPackage(fixture)).toEqual(before);
    expect(await transactionDebris(fixture.runtimeRoot)).toEqual([]);
  });

  it('returns committed-with-cleanup-warning when backup cleanup initially fails', async () => {
    const fixture = await createFixture();
    injectFilesystemFailure('rm', (arguments_) =>
      arguments_[0].startsWith(`${fixture.destination}.backup-`)
    );

    const result = await importOriaCoreRuntime({
      runGit: approvedGitRunner,
      filesystem: faultInjectingFilesystem(),
      source: fixture.source,
      destination: fixture.destination,
      expectedCommit: ORIA_CORE_COMMIT,
      expectedVersion: ORIA_CORE_VERSION,
    });

    expect(result).toMatchObject({
      committed: true,
      cleanupWarnings: [
        {
          phase: 'post-commit backup cleanup',
          artifact: 'runtime',
          recovered: true,
        },
      ],
    });
    expect(filesystemFault.active.every((fault) => fault.triggered)).toBe(true);
    await expect(readFile(path.join(fixture.destination, 'fixture.py'), 'utf8')).resolves.toBe(
      'print("fixture")\n'
    );
    await expect(readFile(path.join(fixture.destination, 'keep.txt'), 'utf8')).rejects.toThrow();
    expect(await transactionDebris(fixture.runtimeRoot)).toEqual([]);
  });

  it('imports a clean snapshot while preserving checked-in runtime sections', async () => {
    const excludedPaths = [
      'tests/test_agent.py',
      'apps/desktop/src/index.ts',
      'website/docs/index.md',
      'contributors/emails/.gitkeep',
      'ui-tui/src/index.ts',
      'evals/fixture.json',
      'web/src/main.ts',
      'nix/default.nix',
      'acp_adapter/entry.py',
      'batch_runner.py',
      'mini_swe_runner.py',
      'trajectory_compressor.py',
    ];
    const retainedPaths = [
      'agent/trajectory.py',
      'cron/scheduler.py',
      'gateway/session_policy.py',
      'oria_core_cli/main.py',
      'plugins/other/tools/batch_runner.py',
      'skills/example/SKILL.md',
      'tools/file_tools.py',
      'tui_gateway/entry.py',
      'acp_adapter/__init__.py',
      'acp_adapter/edit_approval.py',
    ];
    const fixture = await createFixture({ extraPaths: [...excludedPaths, ...retainedPaths] });

    const result = await importOriaCoreRuntime({
      runGit: approvedGitRunner,
      filesystem: faultInjectingFilesystem(),
      source: fixture.source,
      destination: fixture.destination,
      expectedCommit: ORIA_CORE_COMMIT,
      expectedVersion: ORIA_CORE_VERSION,
    });

    expect(result).toMatchObject({ committed: true, cleanupWarnings: [] });

    const manifest = JSON.parse(
      await readFile(path.join(fixture.runtimeRoot, 'engine-manifest.json'), 'utf8')
    );
    const upstream = JSON.parse(
      await readFile(path.join(fixture.runtimeRoot, 'engine-upstream-files.json'), 'utf8')
    );
    const localizations = JSON.parse(
      await readFile(path.join(fixture.runtimeRoot, 'engine-localizations.json'), 'utf8')
    );
    expect(result.manifest).toEqual(manifest);
    expect(upstream.files.map(({ path }: { path: string }) => path)).toEqual(
      ['LICENSE', 'fixture.py', 'pyproject.toml', 'uv.lock', ...retainedPaths].sort()
    );
    expect(manifest).toMatchObject({
      schemaVersion: 2,
      oriaCore: {
        version: ORIA_CORE_VERSION,
        commit: ORIA_CORE_COMMIT,
        sourceRoot: path.relative(projectRoot, fixture.destination).split(path.sep).join('/'),
        upstreamSourceSha256: upstream.sourceSha256,
        runtimeSourceSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        dependencyLockSha256: sha256('fixture lock\n'),
      },
      ...preservedSections,
    });
    expect(localizations).toEqual({
      schemaVersion: 2,
      baseCommit: ORIA_CORE_COMMIT,
      reasons: {},
      modified: [],
      added: [],
      deleted: [],
    });
    await expect(
      verifyLocalizedOriaCoreTree({
        sourceRoot: fixture.destination,
        upstream,
        localizations,
      })
    ).resolves.toEqual({
      runtimeSourceSha256: manifest.oriaCore.runtimeSourceSha256,
      counts: { modified: 0, added: 0, deleted: 0 },
    });
    await expect(readFile(path.join(fixture.destination, 'fixture.py'), 'utf8')).resolves.toBe(
      'print("fixture")\n'
    );
    await expect(readFile(path.join(fixture.destination, 'keep.txt'), 'utf8')).rejects.toThrow();
    await expect(
      readFile(path.join(fixture.runtimeRoot, 'licenses/THIRD_PARTY_HERMES_MIT.txt'), 'utf8')
    ).resolves.toBe('fixture license\n');
  });
});
