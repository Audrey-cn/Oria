import { homedir } from 'node:os';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { resolveIsolatedOriaCoreHome } from './engine-home';
import {
  coreLayout,
  instanceDirectory,
  previousLayout,
  resolveMovedDirectory,
} from './instance-layout';
import { readOriaEnv } from '../../shared/oria-env';

/** Mutable instance identity. Never derive it from inherited Oria Core variables. */
export interface NewCCOriaCoreInstance {
  userDataPath: string;
  home: string;
  /** Saved on recovered instances so switching back respects the original override. */
  originalHome?: string;
  gatewayLockDir: string;
  logDir: string;
  backupDir: string;
  controlDir: string;
  /** `<home>/cache/scratch`; mirrors oria_core_constants.get_scratch_dir for TMP routing. */
  scratchDir: string;
  /** Reserved for stages 2/3. Stage 1 neither reads nor marks import complete. */
  importStatePath: string;
}

export function resolveNewCCOriaCoreInstance(
  input: {
    userDataPath?: string;
    platform?: NodeJS.Platform;
    homeDirectory?: string;
    environment?: NodeJS.ProcessEnv;
  } = {}
): NewCCOriaCoreInstance {
  const platform = input.platform ?? process.platform;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const home = input.homeDirectory ?? homedir();
  const environment = input.environment ?? process.env;
  // Normal startup supplies Electron's effective userData. Standalone fallback
  // prefers Oria while retaining an existing legacy installation.
  const configBase =
    platform === 'darwin'
      ? p.join(home, 'Library', 'Application Support')
      : platform === 'win32'
        ? p.join(home, 'AppData', 'Roaming')
        : environment.XDG_CONFIG_HOME || p.join(home, '.config');
  const preferred = p.join(configBase, 'Oria');
  const legacy = p.join(configBase, 'New CC');
  const fallback = !existsSync(preferred) && existsSync(legacy) ? legacy : preferred;
  const userDataPath = input.userDataPath ?? fallback;
  if (!p.isAbsolute(userDataPath)) throw new Error('Oria userData must be absolute');
  const root = p.normalize(userDataPath);
  if (root === p.parse(root).root) throw new Error('Oria userData cannot be a filesystem root');
  const controlDir = instanceDirectory(root, coreLayout.control, [previousLayout.control], p);
  // The managed instance accepts an Oria-specific override. A shell's
  // ORIA_CORE_HOME still belongs to the independent engine installation.
  const configuredHome = readOriaEnv('ENGINE_HOME', input.environment)?.trim();
  let homeDir = configuredHome ? p.normalize(configuredHome) : resolveIsolatedOriaCoreHome(root, p);
  if (
    configuredHome &&
    p.dirname(homeDir) === root &&
    previousLayout.homes.includes(p.basename(homeDir))
  ) {
    // An old explicit path may now be a compatibility pointer. Only translate a
    // pointer to our exact sibling destination, never an external symlink.
    homeDir = resolveMovedDirectory(root, homeDir, coreLayout.home, p);
  }
  if (!p.isAbsolute(homeDir) || homeDir === p.parse(homeDir).root) {
    throw new Error('Oria engine home must be an absolute, non-root path');
  }
  return {
    userDataPath: root,
    home: homeDir,
    gatewayLockDir: p.join(controlDir, 'gateway-locks'),
    logDir: p.join(homeDir, 'logs'),
    backupDir: instanceDirectory(root, coreLayout.backups, [previousLayout.backups], p),
    controlDir,
    scratchDir: p.join(homeDir, 'cache', 'scratch'),
    importStatePath: p.join(controlDir, 'import-state.json'),
  };
}
