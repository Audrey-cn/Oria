import { execFile } from 'node:child_process';
import { promises as fsPromises } from 'node:fs';

type ExecFileCallback = (error: Error | null, stdout: string) => void;

/**
 * Injectable seams so tests can exercise the linux/darwin/windows and
 * invalid-pid branches without live processes. Production callers omit them.
 */
export interface ReadProcessCwdOverrides {
  platform?: NodeJS.Platform;
  readlink?: (target: string) => Promise<string>;
  execFile?: (
    file: string,
    args: string[],
    options: { timeout: number },
    callback: ExecFileCallback
  ) => void;
}

const defaultReadlink: NonNullable<ReadProcessCwdOverrides['readlink']> = (target) =>
  fsPromises.readlink(target);

const defaultExecFile: NonNullable<ReadProcessCwdOverrides['execFile']> = (
  file,
  args,
  options,
  callback
) => {
  execFile(file, args, options, (error, stdout) => {
    callback(error, stdout);
  });
};

/**
 * Best-effort read of a live PTY child's current working directory so a
 * reopened tab can restart the shell where the user last `cd`'d, instead of
 * the tab's original launch dir. Shell-agnostic (no prompt/OSC config needed)
 * on POSIX; Windows has no cheap per-process cwd query without a native
 * module, so it returns null and the caller falls back to the launch cwd.
 */
export function readProcessCwd(
  pid: number,
  overrides: ReadProcessCwdOverrides = {}
): Promise<string | null> {
  return new Promise((resolve) => {
    if (!Number.isInteger(pid) || pid <= 0) {
      resolve(null);

      return;
    }

    const platform = overrides.platform ?? process.platform;

    if (platform === 'linux') {
      const readlink = overrides.readlink ?? defaultReadlink;
      readlink(`/proc/${pid}/cwd`)
        .then((target) => resolve(target || null))
        .catch(() => resolve(null));

      return;
    }

    if (platform === 'darwin') {
      // lsof ships with macOS; -Fn emits the cwd fd's path on an `n<path>` line.
      const runLsof = overrides.execFile ?? defaultExecFile;
      runLsof(
        'lsof',
        ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'],
        { timeout: 2000 },
        (error, stdout) => {
          if (error) {
            resolve(null);

            return;
          }

          const line = String(stdout || '')
            .split('\n')
            .find((entry) => entry.startsWith('n'));

          resolve(line ? line.slice(1) : null);
        }
      );

      return;
    }

    resolve(null);
  });
}
