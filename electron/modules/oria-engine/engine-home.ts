import { homedir } from 'node:os';
import path from 'node:path';
import { coreLayout, instanceDirectory, previousLayout } from './instance-layout';
import { readOriaEnv } from '../../shared/oria-env';

export type OriaCoreHomeResolution = {
  path: string;
  /** True when an environment variable configured the engine home. */
  fromEnv: boolean;
  /** True for the desktop-managed default under userData. */
  isolatedDefault: boolean;
};

export function resolveIsolatedOriaCoreHome(userData: string, paths = path): string {
  return instanceDirectory(userData, coreLayout.home, previousLayout.homes, paths);
}

/**
 * Resolve the standalone Oria Core home.
 *
 * Prefer the desktop override, then the engine variable or its released spelling.
 * Otherwise use the isolated desktop home,
 * retaining pre-migration directories until desktop startup adopts them.
 */
export function resolveOriaCoreHome(input: {
  environment?: NodeJS.ProcessEnv;
  userDataPath: string;
  /** Unused for the default path; retained for tests/docs of the legacy fallback. */
  homeDirectory?: string;
}): OriaCoreHomeResolution {
  const environment = input.environment ?? process.env;
  const envValue = (
    readOriaEnv('ENGINE_HOME', environment) ??
    environment.ORIA_CORE_HOME ??
    environment.HERMES_HOME
  )?.trim();
  if (envValue) {
    return { path: envValue, fromEnv: true, isolatedDefault: false };
  }
  const userData = input.userDataPath.trim();
  if (!userData) {
    // Last-resort Core path if callers forget userData (should not happen in app).
    const fallback = path.join(input.homeDirectory ?? homedir(), '.oria-core');
    return { path: fallback, fromEnv: false, isolatedDefault: false };
  }
  return {
    path: resolveIsolatedOriaCoreHome(userData),
    fromEnv: false,
    isolatedDefault: true,
  };
}

export function applyOriaCoreHomeToEnvironment(
  environment: NodeJS.ProcessEnv,
  resolution: OriaCoreHomeResolution,
  log: (message: string) => void = console.info
): NodeJS.ProcessEnv {
  const next = { ...environment, ORIA_CORE_HOME: resolution.path };
  if (resolution.isolatedDefault) {
    log(
      `[OriaEngine] Using isolated ORIA_CORE_HOME=${resolution.path} (set ORIA_ENGINE_HOME to override)`
    );
  }
  return next;
}
