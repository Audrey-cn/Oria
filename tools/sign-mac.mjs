import { spawnSync } from 'node:child_process';
import { open, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
const { sign: signApp } = createRequire(import.meta.url)('@electron/osx-sign');
import { hashRuntimeTree } from './prepare-oria-core-python.mjs';

const machOMagic = new Set([
  'feedface',
  'cefaedfe',
  'feedfacf',
  'cffaedfe',
  'cafebabe',
  'bebafeca',
  'cafebabf',
  'bfbafeca',
]);

// Do not follow aliases: codesign modifies the real file once, never a symlink.
export async function findMachOFiles(root) {
  const files = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...(await findMachOFiles(file)));
    else if (entry.isFile()) {
      const handle = await open(file, 'r');
      try {
        const buffer = Buffer.alloc(4);
        const { bytesRead } = await handle.read(buffer, 0, 4, 0);
        if (bytesRead === 4 && machOMagic.has(buffer.toString('hex'))) files.push(file);
      } finally {
        await handle.close();
      }
    }
  }
  return files.sort();
}

export function codesign(args, run = spawnSync) {
  const result = run('/usr/bin/codesign', args, { encoding: 'utf8', shell: false });
  if (result.status !== 0)
    throw new Error(
      `codesign failed (${result.status}): ${result.stderr ?? result.error?.message}`
    );
}

export async function signMacBundle(options, { sign = signApp, run = codesign } = {}) {
  const runtimeRoot = path.join(options.app, 'Contents/Resources/oria-engine');
  const pythonRoot = path.join(runtimeRoot, 'python');
  const identity = options.identity;
  if (!identity)
    throw new Error('macOS signing requires an explicit identity (use "-" for ad-hoc)');
  const artifactPath = path.join(runtimeRoot, 'runtime-artifact.json');
  const artifact = JSON.parse(await readFile(artifactPath, 'utf8'));
  if ((await hashRuntimeTree(runtimeRoot, { pythonOnly: true })) !== artifact.treeSha256) {
    throw new Error('Prepared Python tree digest mismatch before signing');
  }
  const entitlements = path.resolve('build/entitlements.mac.plist');
  // Python extensions and interpreters live outside Electron's normal code locations.
  // Sign these first, then seal their updated digest before signing the outer app.
  for (const file of await findMachOFiles(pythonRoot)) {
    run([
      '--force',
      '--sign',
      identity,
      '--options',
      'runtime',
      ...(identity === '-' ? ['--timestamp=none'] : ['--timestamp']),
      '--entitlements',
      entitlements,
      file,
    ]);
  }
  artifact.unsignedTreeSha256 = artifact.treeSha256;
  artifact.treeSha256 = await hashRuntimeTree(runtimeRoot, { pythonOnly: true });
  await writeFile(artifactPath, `${JSON.stringify(artifact, null, 2)}\n`);
  const ignores =
    options.ignore == null ? [] : Array.isArray(options.ignore) ? options.ignore : [options.ignore];
  await sign({
    ...options,
    // Python is already signed; a second timestamped signature would invalidate its digest.
    // Combine the Python exclusion with electron-builder's per-file ignore rules.
    ignore: (file) =>
      file === pythonRoot ||
      file.startsWith(pythonRoot + path.sep) ||
      ignores.some((rule) => (typeof rule === 'function' ? rule(file) : Boolean(file.match(rule)))),
  });
  run(['--verify', '--deep', '--strict', '--verbose=2', options.app]);
}

export default async function signMac(options) {
  await signMacBundle(options);
}
