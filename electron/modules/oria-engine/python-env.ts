import {
  accessSync,
  chmodSync,
  constants,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import path from 'node:path';

import { type OriaCoreInstance } from './instance';
import { SHARED_DESKTOP_TARGET_FILE } from '../../shared/shared-desktop';
import { oriaKnownHostsPathFor, SSH_KNOWN_HOSTS_ENV } from '../ssh/host-keys';

export function resolveOriaCoreCuaDriverCommand(
  source: NodeJS.ProcessEnv,
  userDataPath: string,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  if (source.ORIA_CORE_CUA_DRIVER_CMD !== undefined) return source.ORIA_CORE_CUA_DRIVER_CMD;

  const releases = path.join(userDataPath, 'runtimes', 'cua-driver', 'releases');
  const executableName = platform === 'win32' ? 'cua-driver.exe' : 'cua-driver';
  const installedExecutable = (candidate: unknown) => {
    if (typeof candidate !== 'string' || !path.isAbsolute(candidate)) return;
    const relative = path.relative(releases, candidate);
    if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(relative.split(path.sep)[0])) return;
    if (path.basename(candidate) !== executableName) return;
    try {
      // Installer releases are directories. A symlink must never select a binary outside them.
      const canonical = realpathSync(candidate);
      if (
        canonical !==
        path.join(realpathSync(userDataPath), 'runtimes', 'cua-driver', 'releases', relative)
      )
        return;
      if (!statSync(canonical).isFile()) return;
      accessSync(canonical, constants.X_OK);
      return candidate;
    } catch {
      return;
    }
  };

  try {
    // Linux and Windows archives retain their internal layout. The installer records the path.
    const state = JSON.parse(readFileSync(path.join(userDataPath, 'builtin-plugins.json'), 'utf8'));
    const configured = installedExecutable(state?.['cua-driver']?.binaryPath);
    if (configured) return configured;
  } catch {
    // A macOS bundle has a fixed path even if the plugin record is absent.
  }
  if (platform !== 'darwin') return;
  try {
    const versions = readdirSync(releases, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((left, right) => right.localeCompare(left, 'en', { numeric: true }));
    for (const version of versions) {
      const command = installedExecutable(
        path.join(releases, version, 'CuaDriver.app', 'Contents', 'MacOS', executableName)
      );
      if (command) return command;
    }
  } catch {
    // Driver installation is optional.
  }
}
/**
 * Shared environment sanitization for embedded Oria Core Python processes.
 *
 * Both the stdio gateway (OriaCoreRuntimeSupervisor) and the REST sidecar
 * (OriaCoreRestSidecar) run the bundled CPython; they must strip host
 * virtualenv/conda contamination identically so an interpreter probe never
 * imports the wrong site-packages. The packaged tree is immutable: route
 * optional dependencies away from lazy pip installs as well.
 */

const removedEnvironmentNames = [
  'ORIA_CORE_TUI_SIDECAR_URL',
  'ORIA_CORE_TUI_GATEWAY_URL',
  'ORIA_CORE_SHARED_AUTH_DIR',
  'ORIA_CORE_MANAGED_DIR',
  'ORIA_CORE_RUNTIME_DIR',
  'ORIA_CORE_BUNDLES_DIR',
  'ORIA_CORE_RPC_DIR',
  'ORIA_CORE_KERNEL_DIR',
  'ORIA_CORE_KERNEL_SPILL_DIR',
  'ORIA_CORE_KANBAN_HOME',
  'ORIA_CORE_KANBAN_DB',
  'ORIA_CORE_KANBAN_WORKSPACES_ROOT',
  'ORIA_CORE_DESKTOP_READY_FILE',
  'ORIA_CORE_HOME_MODE',
  'ORIA_CORE_UID',
  'ORIA_CORE_GID',
  'ORIA_CORE_HOME',
  'ORIA_CORE_GATEWAY_LOCK_DIR',
  'ORIA_CORE_PROFILE',
  'ORIA_CORE_DATA_DIR_SUFFIX',
  'ORIA_CORE_DESKTOP',
  'ORIA_CORE_SERVE_HEADLESS',
  'ORIA_CORE_DASHBOARD_SESSION_TOKEN',
  '_ORIA_CORE_GATEWAY',
  'PYTHONHOME',
  'PYTHONPATH',
  'PYTHONUSERBASE',
  'PYTHONUTF8',
  'PYTHONIOENCODING',
  'NEW_CC_ORIA_CORE_RUNTIME_EXTRAS',
  'VIRTUAL_ENV',
  'CONDA_PREFIX',
  'UV_PROJECT_ENVIRONMENT',
  'ORIA_CORE_LAZY_INSTALL_TARGET',
  'ORIA_CORE_SCRATCH_DIR',
  'TMPDIR',
  'TMP',
  'TEMP',
];

/**
 * Create the instance scratch dir owner-only (0700) before any Python child
 * starts. `tempfile` silently falls back to the OS temp dir when TMPDIR points
 * at a missing directory, so the launcher cannot leave creation to the Python
 * boot hook.
 */
function ensureOriaCoreScratchDir(scratchDir: string): void {
  mkdirSync(scratchDir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(scratchDir, 0o700);
  } catch {
    // Mode tightening is best-effort, mirroring oria_core_constants.apply_secure_dir_policy.
  }
}

export function sanitizeOriaCorePythonEnvironment(
  source: NodeJS.ProcessEnv,
  instance: OriaCoreInstance
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...source,
    ORIA_CORE_DISABLE_LAZY_INSTALLS: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONNOUSERSITE: '1',
  };
  // Released desktop shells may still export these names. Scrub both protocols
  // before the Python compatibility reader can reinterpret an old selector.
  const removed = new Set(
    removedEnvironmentNames.flatMap((name) => [name, name.replace('ORIA_CORE_', 'HERMES_')])
  );
  for (const name of Object.keys(env)) {
    // Reserve the desktop OAuth namespace, including case aliases on Windows.
    // Only gateway and REST spawns restore the two validated public IDs.
    if (
      removed.has(name.toUpperCase()) ||
      /^ORIA_(GOOGLE|MICROSOFT|GITHUB|X)_DESKTOP_/i.test(name)
    ) {
      delete env[name];
    }
  }
  env.PYTHONUTF8 = '1';
  env.PYTHONIOENCODING = 'utf-8';
  env.ORIA_CORE_HOME = instance.home;
  // Without an explicit store, PM can borrow a native CLI's Python when it
  // recognizes this checkout. Only consult the application's resource tree,
  // never a writable profile. With no store record, restart children keep
  // the bundled sys.executable. Standalone Node has no Electron resourcesPath.
  env.ORIA_CORE_RUNTIME_DIR = path.join(
    process.resourcesPath ?? path.dirname(process.execPath),
    'oria-engine',
    'tools'
  );
  env.ORIA_SETTINGS_BRIDGE_FILE = path.join(instance.controlDir, 'settings-bridge.json');
  env.ORIA_DESKTOP_HOST = '1';
  env.ORIA_DISABLE_HOSTED_CONNECTORS = '1';
  env.ORIA_SHARED_DESKTOP_TARGET = path.join(instance.userDataPath, SHARED_DESKTOP_TARGET_FILE);
  // Engine ssh trusts only this Oria-managed file plus ~/.ssh/known_hosts (read-only).
  env[SSH_KNOWN_HOSTS_ENV] = oriaKnownHostsPathFor(instance.userDataPath);
  env.ORIA_CORE_HOME_MODE = '700';
  env.ORIA_CORE_GATEWAY_LOCK_DIR = instance.gatewayLockDir;
  // Only our instance-owned directory is trusted. Isolated (-I) Oria Core
  // launchers consume this marker in oria_core_bootstrap.harden_import_path.
  // Keep PYTHONPATH absent so unrelated Python/venv tool commands stay isolated.
  const extrasDir = path.join(instance.home, 'runtime-extras');
  env.NEW_CC_ORIA_CORE_RUNTIME_EXTRAS = extrasDir;
  // Inherited temp dirs are never honored: oria_core_constants.apply_scratch_tmp_env
  // refuses to re-route TMPDIR/TMP/TEMP away from any foreign value, so a hostile
  // (or merely native) inherited TMPDIR would keep sending tempfile writes to the
  // native installation’s scratch directory. Point the three temp vars and the re-derivation
  // marker at the instance scratch dir instead.
  ensureOriaCoreScratchDir(instance.scratchDir);
  env.ORIA_CORE_SCRATCH_DIR = instance.scratchDir;
  env.TMPDIR = instance.scratchDir;
  env.TMP = instance.scratchDir;
  env.TEMP = instance.scratchDir;
  return env;
}
