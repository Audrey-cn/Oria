import { spawnSync } from 'node:child_process';
import { open, readdir, rm } from 'node:fs/promises';
import path from 'node:path';

// Keep importable modules, package metadata, headers and licenses. Only remove
// caches/static link inputs. macOS debug information is removed before signing.
// Do not use GNU strip on patchelf-relocated standalone Linux interpreters.
export async function pruneOriaCorePython(root) {
  let removedBytes = 0;
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '__pycache__') await rm(file, { recursive: true });
        else await walk(file);
      } else if (entry.isFile()) {
        if (/\.(a|pyc|pyo)$/.test(entry.name)) {
          await rm(file);
          continue;
        }
        const handle = await open(file, 'r');
        let magic;
        let before;
        try {
          const header = Buffer.alloc(4);
          await handle.read(header, 0, 4, 0);
          magic = header.toString('hex');
          before = (await handle.stat()).size;
        } finally {
          await handle.close();
        }
        const native =
          process.platform === 'darwin' &&
          [
            'feedface',
            'cefaedfe',
            'feedfacf',
            'cffaedfe',
            'cafebabe',
            'bebafeca',
            'cafebabf',
            'bfbafeca',
          ].includes(magic);
        if (native) {
          const result = spawnSync('strip', ['-S', file], { encoding: 'utf8', shell: false });
          if (result.status !== 0)
            throw new Error(`strip debug symbols failed: ${file}: ${result.stderr}`);
          // arm64 rejects a modified Mach-O until its ad-hoc signature is renewed.
          const signed = spawnSync(
            '/usr/bin/codesign',
            ['--force', '--sign', '-', '--timestamp=none', file],
            { encoding: 'utf8', shell: false }
          );
          if (signed.status !== 0)
            throw new Error(`Re-sign stripped Python binary failed: ${file}: ${signed.stderr}`);
          const after = await open(file, 'r');
          try {
            removedBytes += before - (await after.stat()).size;
          } finally {
            await after.close();
          }
        }
      }
    }
  }
  await walk(root);
  return { removedDebugBytes: removedBytes };
}
