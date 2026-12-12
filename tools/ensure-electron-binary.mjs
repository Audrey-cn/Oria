#!/usr/bin/env node
/**
 * Fail loudly when Electron's platform binary is missing/unusable after npm ci
 * (silent download failures only show up at launch otherwise).
 */
import { createRequire } from 'node:module';
import { existsSync, statSync, accessSync, constants } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const require = createRequire(import.meta.url);

function assertUsableBinary(binaryPath) {
  if (typeof binaryPath !== 'string' || binaryPath.length === 0) {
    throw new Error('require("electron") did not return a binary path string');
  }
  if (!existsSync(binaryPath)) {
    throw new Error(`Electron binary path does not exist: ${binaryPath}`);
  }
  const st = statSync(binaryPath);
  if (!st.isFile()) {
    throw new Error(`Electron binary path is not a file: ${binaryPath}`);
  }
  try {
    accessSync(binaryPath, constants.X_OK);
  } catch {
    throw new Error(`Electron binary is not executable: ${binaryPath}`);
  }
  // GitHub-hosted Linux runners lack the chrome-sandbox setuid helper; --version
  // must disable the sandbox or Electron aborts before printing the version.
  const versionResult = spawnSync(binaryPath, ['--no-sandbox', '--version'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: undefined,
      ELECTRON_DISABLE_SANDBOX: '1',
    },
    timeout: 60_000,
  });
  if (versionResult.error) {
    throw new Error(
      `Failed to execute Electron binary (${binaryPath}): ${versionResult.error.message}`
    );
  }
  if (versionResult.status !== 0) {
    throw new Error(
      `Electron --version failed (exit ${versionResult.status}): ${versionResult.stderr || versionResult.stdout}`
    );
  }
  const version = (versionResult.stdout || '').trim();
  if (!/^v?\d+\.\d+\.\d+/.test(version)) {
    throw new Error(`Unexpected Electron --version output: ${version || '(empty)'}`);
  }
  return version;
}

function resolveElectronBinary() {
  let electronRoot;
  try {
    electronRoot = path.dirname(require.resolve('electron/package.json'));
  } catch (error) {
    throw new Error(
      `Electron package is not installed (cannot resolve electron/package.json): ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }

  let binaryPath = null;
  try {
    binaryPath = require('electron');
  } catch {
    binaryPath = null;
  }

  const tryAssert = () => {
    if (typeof binaryPath === 'string' && binaryPath.length > 0 && existsSync(binaryPath)) {
      return assertUsableBinary(binaryPath);
    }
    return null;
  };

  const existing = tryAssert();
  if (existing) return { binaryPath, version: existing };

  const installScript = path.join(electronRoot, 'install.js');
  if (!existsSync(installScript)) {
    throw new Error(
      `Electron binary is missing and ${installScript} was not found. Reinstall the electron dependency.`
    );
  }

  console.warn(
    '[ensure-electron-binary] Electron binary missing/unusable; running electron/install.js …'
  );
  const result = spawnSync(process.execPath, [installScript], {
    cwd: path.dirname(electronRoot),
    env: process.env,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    throw new Error(
      `Electron install.js failed with exit ${result.status}. Check network access to the Electron CDN/mirror, then re-run: node node_modules/electron/install.js`
    );
  }

  try {
    const resolved = require.resolve('electron');
    delete require.cache[resolved];
  } catch {
    // ignore
  }
  binaryPath = require('electron');
  const version = assertUsableBinary(binaryPath);
  return { binaryPath, version };
}

try {
  if (process.env.NEW_CC_SKIP_ENSURE_ELECTRON === '1') {
    console.warn('[ensure-electron-binary] Skipped (NEW_CC_SKIP_ENSURE_ELECTRON=1)');
    process.exit(0);
  }
  try {
    require.resolve('electron/package.json');
  } catch {
    console.warn(
      '[ensure-electron-binary] Electron is not installed (e.g. npm ci --omit=dev); skipping'
    );
    process.exit(0);
  }
  const { binaryPath, version } = resolveElectronBinary();
  console.log(`[ensure-electron-binary] OK ${binaryPath} (${version})`);
} catch (error) {
  console.error(
    `[ensure-electron-binary] ${error instanceof Error ? error.message : String(error)}`
  );
  process.exit(1);
}
