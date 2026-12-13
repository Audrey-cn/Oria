// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { verifyWindowsNativeBindings } from '../../tools/install-locked.mjs';

describe('locked native installation', () => {
  it.each([
    'node-gyp/bin/node-gyp.js',
    '@mapbox/node-pre-gyp/bin/node-pre-gyp',
    '@electron/rebuild/lib/module-type/node-gyp/worker.js',
  ])('awaits real compressed archive writes for %s and propagates errors', (entry) => {
    const result = spawnSync(
      process.execPath,
      [
        '-e',
        `
      const fs = require('node:fs');
      const path = require('node:path');
      const { pipeline } = require('node:stream/promises');
      const { Readable } = require('node:stream');
      const assert = require('node:assert/strict');
      const tar = require('tar');
      const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'oria native '));
      process.argv[1] = path.resolve('node_modules', process.argv[1]);
      require('./tools/native-install-tar.cjs');
      async function check() {
        fs.mkdirSync(path.join(temp, 'payload'));
        fs.writeFileSync(path.join(temp, 'payload', 'header.h'), 'verified');
        fs.writeFileSync(path.join(temp, 'payload', 'skip'), 'excluded');
        const file = path.join(temp, 'payload.tgz');
        await tar.create({ file, cwd: temp, gzip: true }, ['payload/header.h', 'payload/skip']);
        const opts = { cwd: temp, strip: 1, filter: name => name.endsWith('.h') };
        await pipeline(fs.createReadStream(file), tar.extract(opts));
        assert.equal(fs.readFileSync(path.join(temp, 'header.h'), 'utf8'), 'verified');
        assert.equal(fs.existsSync(path.join(temp, 'skip')), false);
        fs.unlinkSync(path.join(temp, 'header.h'));
        await tar.extract({ ...opts, file });
        assert.equal(fs.readFileSync(path.join(temp, 'header.h'), 'utf8'), 'verified');
        fs.unlinkSync(path.join(temp, 'header.h'));
        // Exercise the Web ReadableStream + Transform + Writable pipeline path used by node-gyp
        // with a multi-chunk payload to ensure completion never hangs.
        const largeText = 'header-line\\n'.repeat(20000);
        fs.writeFileSync(path.join(temp, 'payload', 'large.h'), largeText);
        const largeFile = path.join(temp, 'large.tgz');
        await tar.create({ file: largeFile, cwd: temp, gzip: true }, ['payload/large.h']);
        const webBody = Readable.toWeb(fs.createReadStream(largeFile, { highWaterMark: 1024 }));
        await pipeline(webBody, tar.extract(opts));
        assert.equal(fs.readFileSync(path.join(temp, 'large.h'), 'utf8'), largeText);
        await assert.rejects(pipeline(Readable.from([Buffer.from('malformed')]), tar.extract({ ...opts, strict: true })));
        console.log('verified');
      }
      check().finally(() => fs.rmSync(temp, { recursive: true, force: true }));
    `,
        entry,
      ],
      { encoding: 'utf8', timeout: 10000 }
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe('verified');
  });

  it('wires the tar adapter into direct electron-builder invocations and retains the native rebuild', () => {
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import path from 'node:path';
      const config = JSON.parse(fs.readFileSync('package.json')).build;
      const { beforeBuild } = await import(config.beforeBuild);
      process.env.NODE_OPTIONS = '--no-warnings';
      assert.equal(beforeBuild(), true);
      const options = process.env.NODE_OPTIONS;
      assert.equal(options, '--no-warnings --require=' + JSON.stringify(path.resolve('tools/native-install-tar.cjs')));
      assert.equal(beforeBuild(), true);
      assert.equal(process.env.NODE_OPTIONS, options);
    `,
      ],
      { encoding: 'utf8' }
    );
    expect(result.status, result.stderr).toBe(0);
  });

  it('does not change tar for other npm lifecycle commands', () => {
    const result = spawnSync(
      process.execPath,
      [
        '-e',
        `
      const tar = require('tar');
      const original = tar.extract;
      require('./tools/native-install-tar.cjs');
      require('node:assert/strict').equal(tar.extract, original);
    `,
      ],
      { encoding: 'utf8' }
    );
    expect(result.status, result.stderr).toBe(0);
  });
});

describe('native installation checks', () => {
  it.each(['missing', 'corrupt'])(
    'rejects a %s get-windows binary despite a loadable JS facade',
    (kind) => {
      const root = mkdtempSync(path.join(os.tmpdir(), 'oria-addon-'));
      try {
        const windows = path.join(root, 'node_modules', 'get-windows');
        const preGyp = path.join(root, 'node_modules', '@mapbox', 'node-pre-gyp');
        mkdirSync(windows, { recursive: true });
        mkdirSync(preGyp, { recursive: true });
        writeFileSync(path.join(windows, 'package.json'), JSON.stringify({ main: 'index.js' }));
        writeFileSync(path.join(windows, 'index.js'), 'exports.openWindowsSync = () => []');
        writeFileSync(
          path.join(preGyp, 'index.js'),
          "exports.find = manifest => require('node:path').join(require('node:path').dirname(manifest), 'probe.node')"
        );
        if (kind === 'corrupt')
          writeFileSync(path.join(windows, 'probe.node'), 'not a native library');
        expect(() => verifyWindowsNativeBindings(root)).toThrow(
          expect.objectContaining({
            code: kind === 'missing' ? 'MODULE_NOT_FOUND' : 'ERR_DLOPEN_FAILED',
          })
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  );

  function probeSqlite(packageDirectory: string, buildFromSource = '') {
    const probe = `
      const path = require('node:path');
      const preload = path.resolve('tools/native-install-tar.cjs');
      const directory = process.argv[1];
      process.argv = [process.execPath, path.resolve('node_modules/node-gyp/bin/node-gyp.js'), 'rebuild'];
      process.chdir(directory);
      require(preload);
      console.log('normal rebuild');
    `;
    return spawnSync(process.execPath, ['-e', probe, packageDirectory], {
      encoding: 'utf8',
      env: {
        ...process.env,
        npm_lifecycle_event: 'install',
        npm_package_name: 'better-sqlite3',
        npm_lifecycle_script: 'node-gyp rebuild',
        npm_config_target: '',
        npm_config_arch: '',
        npm_config_build_from_source: buildFromSource,
      },
    });
  }

  it('skips only npm’s synthetic SQLite rebuild after a real SQL query', () => {
    const directory = path.resolve('node_modules/better-sqlite3');
    const prebuilt = probeSqlite(directory);
    expect(prebuilt.status, prebuilt.stderr).toBe(0);
    expect(prebuilt.stdout).toContain('in-memory SQL query passed');
    expect(prebuilt.stdout).not.toContain('normal rebuild');
    const explicitBuild = probeSqlite(directory, 'true');
    expect(explicitBuild.status, explicitBuild.stderr).toBe(0);
    expect(explicitBuild.stdout.trim()).toBe('normal rebuild');
  });

  it('rejects an altered prebuild before loading it and leaves other SQLite versions alone', () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'oria-sqlite-'));
    const installed = path.resolve('node_modules/better-sqlite3');
    const manifest = path.join(directory, 'package.json');
    try {
      copyFileSync(path.join(installed, 'package.json'), manifest);
      mkdirSync(path.join(directory, 'lib'));
      copyFileSync(path.join(installed, 'lib/binding.js'), path.join(directory, 'lib/binding.js'));
      mkdirSync(path.join(directory, 'prebuilds'));
      // Match the actual selector's entire platform set, including Linux musl.
      for (const platform of ['darwin', 'linux', 'linuxmusl', 'win32']) {
        writeFileSync(
          path.join(directory, 'prebuilds', platform + '-' + process.arch + '.node'),
          'changed'
        );
      }
      const altered = probeSqlite(directory);
      expect(altered.status).not.toBe(0);
      expect(altered.stderr).toContain('Unexpected better-sqlite3 prebuild SHA-256');
      const spec = JSON.parse(readFileSync(manifest, 'utf8'));
      writeFileSync(manifest, JSON.stringify({ ...spec, version: '0.0.0' }));
      const otherVersion = probeSqlite(directory);
      expect(otherVersion.status, otherVersion.stderr).toBe(0);
      expect(otherVersion.stdout.trim()).toBe('normal rebuild');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
