import { describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile, symlink, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

describe('nested macOS code signing', () => {
  it('discovers Mach-O by magic including Python extensions, excludes symlinks and data', async () => {
    const { findMachOFiles } = await import('../../tools/sign-mac.mjs');
    const root = await mkdtemp(path.join(os.tmpdir(), 'newcc-sign-'));
    try {
      await mkdir(path.join(root, 'lib'));
      await writeFile(path.join(root, 'python3.14'), Buffer.from('cffaedfe00000000', 'hex'));
      await writeFile(path.join(root, 'lib', '_ssl.so'), Buffer.from('cafebabe00000002', 'hex'));
      await writeFile(path.join(root, 'data.bin'), 'not Mach-O');
      await symlink('python3.14', path.join(root, 'python3'));
      expect(
        (await findMachOFiles(root)).map((f: string) => path.relative(root, f)).sort()
      ).toEqual(['lib/_ssl.so', 'python3.14']);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

it('fails closed on codesign errors and never invokes a shell', async () => {
  const { codesign } = await import('../../tools/sign-mac.mjs');
  expect(() =>
    codesign(
      ['--verify', 'app'],
      (_command: string, args: string[], options: { shell: boolean }) => {
        expect(args).toEqual(['--verify', 'app']);
        expect(options.shell).toBe(false);
        return { status: 1, stderr: 'invalid signature' };
      }
    )
  ).toThrow(/invalid signature/);
});

it('seals signed Python before signing the app and preserves builder ignore callbacks', async () => {
  const { stagePackagedPython } = await import('../../tools/after-pack.mjs');
  const { signMacBundle } = await import('../../tools/sign-mac.mjs');
  const { hashRuntimeTree } = await import('../../tools/prepare-oria-core-python.mjs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'newcc-sign-bundle-'));
  try {
    const runtime = path.join(root, 'Contents/Resources/oria-engine');
    const python = path.join(runtime, 'python');
    const binary = path.join(python, 'bin/python3.14');
    const alias = path.join(python, 'bin/oria-engine');
    const pth = path.join(python, 'lib/python3.14/site-packages/oria_core_source.pth');
    await mkdir(path.dirname(binary), { recursive: true });
    await mkdir(path.dirname(pth), { recursive: true });
    await writeFile(binary, Buffer.from('cffaedfe00000000', 'hex'));
    await writeFile(pth, '../../../../oria-engine\n');
    await symlink('python3.14', path.join(python, 'bin/python3'));
    await writeFile(alias, 'development alias');
    const artifactPath = path.join(runtime, 'runtime-artifact.json');
    const preparedDigest = await hashRuntimeTree(runtime, { pythonOnly: true });
    await writeFile(artifactPath, JSON.stringify({ treeSha256: preparedDigest }));
    await stagePackagedPython(runtime, 'darwin-arm64', '3.14.9');
    const unsignedDigest = await hashRuntimeTree(runtime, { pythonOnly: true });
    expect(unsignedDigest).not.toBe(preparedDigest);
    expect(await readFile(alias)).toEqual(await readFile(binary));
    expect(await readFile(pth, 'utf8')).toBe('../../../../core\n');
    const commands: string[][] = [];
    let outerSigned = false;
    await signMacBundle(
      { app: root, identity: '-', ignore: [(file: string) => file.endsWith('.kext'), /\.dSYM$/] },
      {
        run: (args: string[]) => {
          commands.push(args);
        },
        sign: async (options: { ignore: (file: string) => boolean }) => {
          const artifact = JSON.parse(await readFile(artifactPath, 'utf8'));
          expect(artifact.unsignedTreeSha256).toBe(unsignedDigest);
          expect(artifact.treeSha256).toBe(await hashRuntimeTree(runtime, { pythonOnly: true }));
          expect(options.ignore(binary)).toBe(true);
          expect(options.ignore(alias)).toBe(true);
          expect(options.ignore('/test.kext')).toBe(true);
          expect(options.ignore('/test.dSYM')).toBe(true);
          expect(options.ignore(path.join(python, 'lib/cache.pyc'))).toBe(true);
          expect(options.ignore(python + '-other/bin/app')).toBe(false);
          expect(options.ignore(artifactPath)).toBe(false);
          outerSigned = true;
        },
      }
    );
    expect(outerSigned).toBe(true);
    expect(commands[0]).toContain('--timestamp=none');
    expect(commands.slice(0, -1).map((args) => args.at(-1))).toEqual([alias, binary]);
    expect(commands.at(-1)).toEqual(['--verify', '--deep', '--strict', '--verbose=2', root]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('rejects a changed prepared Python tree before invoking any signer', async () => {
  const { signMacBundle } = await import('../../tools/sign-mac.mjs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'newcc-sign-tamper-'));
  try {
    const runtime = path.join(root, 'Contents/Resources/oria-engine');
    await mkdir(path.join(runtime, 'python'), { recursive: true });
    await writeFile(path.join(runtime, 'python', 'changed.py'), 'tampered');
    await writeFile(
      path.join(runtime, 'runtime-artifact.json'),
      JSON.stringify({ treeSha256: 'expected' })
    );
    let signed = false;
    await expect(
      signMacBundle(
        { app: root, identity: '-' },
        {
          run: () => {
            signed = true;
          },
          sign: async () => {
            signed = true;
          },
        }
      )
    ).rejects.toThrow(/digest/);
    expect(signed).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
