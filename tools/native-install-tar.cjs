// node-gyp (including Electron rebuild workers) and node-pre-gyp pipe a download into tar.extract(options).
// tar 8 requires an input and returns a promise. Keep its path and link protections.
const { createHash } = require('node:crypto');
const { readFileSync, realpathSync } = require('node:fs');
const { createRequire } = require('node:module');
const { PassThrough, Writable } = require('node:stream');
const path = require('node:path');
const process = require('node:process');

// SHA-256 of the Node-API 10 binaries in the official npm 13.2.0 tarball.
const sqlitePrebuildSha256 = {
  'darwin-arm64': 'c45fd39d66a36bb4683a78ec6395429af0c4f0ebbbeea64ffc36c3a2380a3e03',
  'darwin-x64': 'ebdc3de0ca192960581fd9c67967876d374114e1d1ee72da47d8c74eec2d2faa',
  'linux-arm64': 'bfa8c1f220b9430cb99c1197d5772e255aad3c90847572a202b29872ce1bcb4e',
  'linux-x64': '1a03a2916dd210925f8a074d460f0f7a2a28b1aeed2a1c3e2bf1a3b0322276cf',
  'linuxmusl-arm64': '3cecb8ff08dfc3a8dca4af25f5b0f47c5e6b542b9b0ebbabaa06cf1339615fea',
  'linuxmusl-x64': '83fa110c518d8a0f17625053473e7d25d251b8b28a321c35a59f815e11bbe78e',
  'win32-arm64': '0f9141489eb25c9605a690e23867e1ff71f8b542caaa7ef9c1317149ca558df4',
  'win32-x64': '2442992c114c9dcaa299c2495370f09a890e02706e96c642f9f8d61ce2998848',
};
const sqliteArchiveIntegrity =
  'sha512-Z8Q/9x/uNyKxA1v4FNodyItRVRw1TeKBrmj32JhxhR0ceNcBY+wMobt/Bv7M7TzwPAXjnZRtNaEsATnUZSKWZQ==';

// npm may synthesize an install script for binding.gyp even when this release
// declares gypfile:false and supplies N-API binaries. On a clean Windows host
// a failed, unnecessary compile would silently remove the optional dependency.
function useSqlitePrebuild() {
  const env = process.env;
  if (
    env.npm_lifecycle_event !== 'install' ||
    env.npm_package_name !== 'better-sqlite3' ||
    env.npm_lifecycle_script !== 'node-gyp rebuild' ||
    process.argv.slice(2).join(' ') !== 'rebuild' ||
    env.npm_config_build_from_source ||
    env.npm_config_target ||
    (env.npm_config_arch && env.npm_config_arch !== process.arch)
  )
    return false;
  const entry = path.resolve(process.cwd(), 'package.json');
  const spec = require(entry);
  const locked = require('../package-lock.json').packages['node_modules/better-sqlite3'];
  if (
    spec.name !== 'better-sqlite3' ||
    spec.version !== locked?.version ||
    locked.integrity !== sqliteArchiveIntegrity ||
    spec.gypfile !== false ||
    spec.scripts?.install
  )
    return false;
  // Use the upstream host/libc selector and verify those exact bytes before loading them.
  const binding = require(path.join(process.cwd(), 'lib', 'binding.js')).getPrebuildPath();
  if (!binding) return false;
  const target = path.basename(binding, '.node');
  const digest = createHash('sha256').update(readFileSync(binding)).digest('hex');
  if (digest !== sqlitePrebuildSha256[target]) {
    throw new Error(`Unexpected better-sqlite3 prebuild SHA-256 for ${target}: ${digest}`);
  }
  try {
    const Database = require(process.cwd());
    const db = new Database(':memory:', { nativeBinding: binding });
    try {
      return db.prepare('SELECT 1 AS healthy').get().healthy === 1;
    } finally {
      db.close();
    }
  } catch {
    // An unsupported platform or a bad prebuild keeps the normal rebuild path.
    return false;
  }
}

function adaptInstaller(entry) {
  if (!entry || !/[/\\](?:node-gyp(?:\.js)?|node-pre-gyp|worker\.js)$/.test(entry)) return;
  const program = realpathSync(entry);
  const normalized = program.replaceAll('\\', '/');
  let load = createRequire(program);
  let manifest;
  let supported;
  if (normalized.endsWith('/@electron/rebuild/lib/module-type/node-gyp/worker.js')) {
    // Resolve tar from node-gyp itself: it may be nested under the rebuild tool.
    manifest = load.resolve('node-gyp/package.json');
    load = createRequire(manifest);
    supported = /^12\./;
  } else if (normalized.endsWith('/node-gyp/bin/node-gyp.js')) {
    if (useSqlitePrebuild()) {
      process.stdout.write(
        'Verified packaged better-sqlite3 prebuild (in-memory SQL query passed).\n'
      );
      process.exit(0);
    }
    manifest = '../package.json';
    supported = /^12\./;
  } else if (normalized.endsWith('/@mapbox/node-pre-gyp/bin/node-pre-gyp')) {
    manifest = '../package.json';
    supported = /^2\.0\./;
  } else {
    return;
  }
  if (!supported.test(load(manifest).version) || !load('tar/package.json').version.startsWith('8.'))
    return;

  const tar = load('tar');
  const extract = tar.extract;
  tar.extract = (options, ...args) => {
    if (options.file != null || options.input != null || args.length)
      return extract(options, ...args);
    const input = new PassThrough();
    const done = extract({ ...options, input });
    // Avoid unhandledRejection if extraction fails before _final or destroy runs.
    done.catch(() => {});
    const sink = new Writable({
      write(chunk, encoding, callback) {
        if (input.destroyed) {
          done.then(
            () => callback(new Error('Archive extraction closed early')),
            (err) => callback(err)
          );
          return;
        }
        if (input.write(chunk, encoding)) {
          callback();
          return;
        }
        const onDrain = () => {
          input.off('close', onClose);
          callback();
        };
        const onClose = () => {
          input.off('drain', onDrain);
          done.then(
            () => callback(),
            (err) => callback(err)
          );
        };
        input.once('drain', onDrain);
        input.once('close', onClose);
      },
      final(callback) {
        input.end();
        done.then(
          () => callback(),
          (err) => callback(err)
        );
      },
      destroy(err, callback) {
        input.destroy(err || undefined);
        done.then(
          () => callback(err),
          (extractErr) => callback(err || extractErr)
        );
      },
    });
    done.catch((err) => {
      if (!sink.destroyed) sink.destroy(err);
    });
    return sink;
  };
}

adaptInstaller(process.argv[1]);
