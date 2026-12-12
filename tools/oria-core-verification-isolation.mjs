import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export function runPythonVerification(executable, args, { label, cwd, env, timeout = 30_000 }) {
  const result = spawnSync(executable, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout,
    killSignal: 'SIGKILL',
  });
  if (result.status !== 0 || result.error) {
    const reason =
      result.error?.code === 'ETIMEDOUT'
        ? `timed out after ${timeout} ms`
        : (result.error?.message ?? `exit ${result.status ?? result.signal}`);
    const output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
    throw new Error(`${label} failed (${reason})${output ? `:\n${output}` : ''}`);
  }
  return result;
}

export async function withOriaCoreVerificationIsolation(callback, options = {}) {
  const fileSystem = { mkdir, mkdtemp, rm, ...options.fileSystem };
  const root = await fileSystem.mkdtemp(path.join(os.tmpdir(), 'oria-core-verify-'));
  let result;
  let primaryError;
  let primaryFailed = false;

  try {
    const paths = {
      root,
      home: path.join(root, 'home'),
      oriaCoreHome: path.join(root, 'oria-core-home'),
      cache: path.join(root, 'cache'),
      config: path.join(root, 'config'),
      data: path.join(root, 'data'),
      temporary: path.join(root, 'tmp'),
    };
    for (const entry of Object.values(paths).filter((entry) => entry !== root)) {
      await fileSystem.mkdir(entry, { recursive: true, mode: 0o700 });
    }
    const environment = {
      ...(options.environment ?? process.env),
      HOME: paths.home,
      ORIA_CORE_HOME: paths.oriaCoreHome,
      XDG_CACHE_HOME: paths.cache,
      XDG_CONFIG_HOME: paths.config,
      XDG_DATA_HOME: paths.data,
      TMPDIR: paths.temporary,
      TMP: paths.temporary,
      TEMP: paths.temporary,
      UV_CACHE_DIR: path.join(paths.cache, 'uv'),
      PIP_CACHE_DIR: path.join(paths.cache, 'pip'),
      ORIA_CORE_SAFE_MODE: '1',
      ORIA_CORE_ENABLE_PROJECT_PLUGINS: '0',
      ORIA_CORE_PLUGINS_DEBUG: '0',
      ORIA_CORE_SKIP_UPDATE_CHECK: '1',
      NO_UPDATE_NOTIFIER: '1',
      PIP_DISABLE_PIP_VERSION_CHECK: '1',
    };
    result = await callback(environment, paths);
  } catch (error) {
    primaryFailed = true;
    primaryError = error;
  }

  let cleanupError;
  let cleanupFailed = false;
  try {
    await fileSystem.rm(root, { recursive: true, force: true });
  } catch (error) {
    cleanupFailed = true;
    cleanupError = error;
  }

  if (primaryFailed && cleanupFailed) {
    throw new AggregateError(
      [primaryError, cleanupError],
      'Oria Core verification isolation failed and cleanup also failed',
      { cause: primaryError }
    );
  }
  if (primaryFailed) throw primaryError;
  if (cleanupFailed) throw cleanupError;
  return result;
}
