// Keep the tar compatibility adapter local to this installation and its children.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function verifyWindowsNativeBindings(projectRoot = process.cwd()) {
  const load = createRequire(path.join(projectRoot, 'package.json'));
  const manifest = path.join(path.dirname(load.resolve('get-windows')), 'package.json');
  const loadAddon = createRequire(manifest);
  const bindingPath = loadAddon('@mapbox/node-pre-gyp').find(manifest);
  // The public API silently substitutes empty results when the addon is absent.
  const binding = loadAddon(bindingPath);
  if (
    typeof binding.getActiveWindow !== 'function' ||
    typeof binding.getOpenWindows !== 'function'
  ) {
    throw new Error('The installed get-windows native binding lacks the expected exports.');
  }
  if (process.arch === 'x64') {
    const Database = load('better-sqlite3');
    const database = new Database(':memory:');
    try {
      if (database.prepare('SELECT 1 AS healthy').get().healthy !== 1) {
        throw new Error('The installed better-sqlite3 binding failed its in-memory query.');
      }
    } finally {
      database.close();
    }
  }
}

function nativeInstallerNodeOptions() {
  const preload = fileURLToPath(new URL('./native-install-tar.cjs', import.meta.url));
  const option = '--require=' + JSON.stringify(preload);
  const current = process.env.NODE_OPTIONS ?? '';
  return current.includes(option) ? current : [current, option].filter(Boolean).join(' ');
}

// electron-builder forks @electron/rebuild, which in turn forks a node-gyp
// worker. Both need to inherit the preload even when invoking the builder directly.
export function beforeBuild() {
  process.env.NODE_OPTIONS = nativeInstallerNodeOptions();
  return true;
}

function main(args) {
  const windows = process.platform === 'win32';
  if (args.length === 0) {
    const result = spawnSync(windows ? 'npm.cmd' : 'npm', ['ci'], {
      shell: windows,
      stdio: 'inherit',
      env: {
        ...process.env,
        NODE_OPTIONS: nativeInstallerNodeOptions(),
      },
    });
    if (result.error) throw result.error;
    if (result.status !== 0) return result.status ?? 1;
  } else if (args.length !== 1 || args[0] !== '--verify-native') {
    throw new Error('Usage: node tools/install-locked.mjs [--verify-native]');
  }
  if (windows) {
    verifyWindowsNativeBindings();
    console.log('Windows native binding checks passed.');
  }
  return 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = main(process.argv.slice(2));
}
