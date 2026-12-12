import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';

const fromProject = createRequire(import.meta.url);
const fromBuilder = createRequire(fromProject.resolve('app-builder-lib'));
const asarEntry = fromBuilder.resolve('@electron/asar');
const fromAsar = createRequire(asarEntry);
const { glob } = fromAsar('glob') as typeof import('glob');
const { braceExpand, escape, minimatch } = fromAsar('minimatch') as typeof import('minimatch');

async function temporaryDirectory(prefix: string) {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function writeFixture(directory: string, filenames: string[]) {
  for (const filename of filenames) {
    const target = path.join(directory, filename);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, filename);
  }
}

describe('packaging file selection', () => {
  it('loads the same ASAR for the builder, Universal and Windows installer', () => {
    const fromUniversal = createRequire(fromBuilder.resolve('@electron/universal'));
    const fromSquirrel = createRequire(fromBuilder.resolve('electron-builder-squirrel-windows'));
    const fromInstaller = createRequire(fromSquirrel.resolve('electron-winstaller'));
    expect(fromUniversal.resolve('@electron/asar')).toBe(asarEntry);
    expect(fromInstaller.resolve('@electron/asar')).toBe(asarEntry);
    const pkg = fromProject('../../package.json');
    const locked = fromProject('../../package-lock.json').packages;
    const globManifest = fromAsar.resolve('glob/package.json');
    const globLocation = path
      .relative(path.dirname(fromProject.resolve('../../package.json')), path.dirname(globManifest))
      .split(path.sep)
      .join('/');
    expect(fromAsar('glob/package.json').version).toBe(locked[globLocation].version);
    expect(fromAsar('minimatch/package.json').version).toBe(pkg.devDependencies.minimatch);
  });

  it('respects an absolute ignore and keeps the public files under a literal-brace workspace', async () => {
    const root = await temporaryDirectory('oria-glob-');
    const cwd = path.join(root, 'build-{preview,release}');
    await writeFixture(cwd, ['icons/tray.png', 'docs/guide.md', 'drafts/guide.md']);
    const matches = await glob('**/*.{md,png}', {
      cwd,
      root: cwd,
      ignore: '/drafts/**',
      nodir: true,
    });
    expect(matches.map((name) => name.split(path.sep).join('/')).sort()).toEqual([
      'docs/guide.md',
      'icons/tray.png',
    ]);
  });

  it('handles ordinary nested alternatives within a small expansion budget', () => {
    const pattern = 'assets/{icons/{dark,light},locales/{en,fr}}/index.json';
    const paths = [
      'assets/icons/dark/index.json',
      'assets/icons/light/index.json',
      'assets/locales/en/index.json',
      'assets/locales/fr/index.json',
    ];
    const options = { braceExpandMax: 4, optimizationLevel: 2 };
    expect(braceExpand(pattern, options)).toEqual(paths);
    expect(braceExpand(pattern, { braceExpandMax: 2 })).toHaveLength(2);
    expect(
      [...paths, 'assets/icons/print/index.json'].filter((name) =>
        minimatch(name, pattern, options)
      )
    ).toEqual(paths);
  });

  it('copies builtin plugin resources and unpacks only the requested literal filename', async () => {
    const root = await temporaryDirectory('oria-asar-');
    const from = path.join(root, 'plugins');
    const stage = path.join(root, 'stage');
    const archive = path.join(root, 'plugins.asar');
    const literal = 'helper[1].bin';
    await writeFixture(from, [
      literal,
      'helper1.bin',
      'index.js',
      'node_modules/demo/private.txt',
      'browser/1/scripts/client.js',
      'chrome/1/.codex-plugin/plugin.json',
      'visualize/1/skills/demo.md',
    ]);
    const { build } = fromProject('../../package.json');
    const plugins = build.extraResources.find(
      (resource: { from: string }) => resource.from === 'resources/plugins/builtin'
    );
    const { FileMatcher } = fromProject(
      'app-builder-lib/out/fileMatcher'
    ) as typeof import('app-builder-lib/out/fileMatcher');
    const { copyDir } = fromBuilder('builder-util/out/fs') as typeof import('builder-util/out/fs');
    const matcher = new FileMatcher(from, stage, (pattern) => pattern, plugins.filter);
    await copyDir(from, stage, { filter: matcher.createFilter() });
    const asar = fromBuilder('@electron/asar') as typeof import('@electron/asar');
    await asar.createPackageWithOptions(stage, archive, { unpack: escape(literal) });
    const entries = asar
      .listPackage(archive, { isPack: false })
      .map((name) => name.replaceAll('\\', '/').replace(/^\//, ''));
    expect(entries.sort()).toEqual(['helper1.bin', literal, 'index.js']);
    expect(await readFile(path.join(archive + '.unpacked', literal), 'utf8')).toBe(literal);
    expect(asar.statFile(archive, 'helper1.bin')).not.toHaveProperty('unpacked', true);
    expect(asar.extractFile(archive, 'helper1.bin').toString()).toBe('helper1.bin');
  });
});
