import { execFile } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, normalize } from 'node:path';
import type { CliAgentEngine, CliEngineProbe } from '../../../src/types/electron-api-features';

export const BINARIES: Record<CliAgentEngine, string> = {
  'codex-cli': 'codex',
  'claude-code': 'claude',
  'antigravity-cli': 'agy',
  'grok-cli': 'grok',
};

const PROBE_TIMEOUT_MS = 3000;

export function expandBinaryPath(value: string, home = homedir()): string | undefined {
  const path = value.startsWith('~/') ? join(home, value.slice(2)) : value;
  return isAbsolute(path) && !path.includes('\0') ? normalize(path) : undefined;
}

export function engineSearchDirectories(home = homedir(), path = process.env.PATH ?? ''): string[] {
  const nvm = join(home, '.nvm', 'versions', 'node');
  let versions: string[] = [];
  try {
    versions = readdirSync(nvm).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  } catch {
    // Version manager installations are optional.
  }

  return [
    ...new Set([
      join(home, '.local', 'bin'),
      ...path
        .split(delimiter)
        .filter(isAbsolute)
        .map((entry) => normalize(entry)),
      ...(process.platform === 'win32'
        ? [
            join(
              process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'),
              'Microsoft',
              'WinGet',
              'Links'
            ),
            join(
              process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'),
              'Programs',
              'Antigravity'
            ),
            join(process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Programs', 'Grok'),
            join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'npm'),
            join(home, 'scoop', 'shims'),
          ]
        : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']),
      join(home, '.grok', 'bin'),
      join(home, '.antigravity', 'bin'),
      ...versions.map((version) => join(nvm, version, 'bin')),
      join(home, '.volta', 'bin'),
      join(home, '.npm-global', 'bin'),
    ]),
  ];
}

export function withBinaryDirectory(path: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const directory = dirname(path);
  const existing = env.PATH?.split(delimiter) ?? [];
  if (process.platform === 'win32' || existing.includes(directory)) return env;
  return { ...env, PATH: [directory, ...existing.filter(Boolean)].join(delimiter) };
}

const npmEntrypoints: Partial<Record<CliAgentEngine, readonly string[]>> = {
  'codex-cli': ['@openai/codex/bin/codex.js'],
  'claude-code': ['@anthropic-ai/claude-code/cli.js'],
};

function isFile(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false;
  }
}

/** Run known npm entrypoints without interpreting a Windows .cmd shim. */
export function engineInvocation(path: string, args: string[], env: NodeJS.ProcessEnv) {
  const childEnv = withBinaryDirectory(path, env);
  if (process.platform === 'win32' && /\.[cm]?js$/iu.test(path)) {
    return {
      command: process.execPath,
      args: [path, ...args],
      env: { ...childEnv, ELECTRON_RUN_AS_NODE: '1' },
    };
  }
  return { command: path, args, env: childEnv };
}

function probe(path: string, env: NodeJS.ProcessEnv, timeout: number): Promise<CliEngineProbe> {
  const started = performance.now();
  const latency = () => Math.round(performance.now() - started);
  return new Promise((complete) => {
    try {
      const launch = engineInvocation(path, ['--version'], env);
      execFile(
        launch.command,
        launch.args,
        {
          timeout,
          killSignal: 'SIGKILL',
          maxBuffer: 8192,
          shell: false,
          encoding: 'utf8',
          windowsHide: true,
          env: launch.env,
        },
        (error, stdout, stderr) => {
          if (error) {
            complete({
              ok: false,
              path,
              latencyMs: latency(),
              error: error.killed ? 'Version probe timed out.' : 'Could not run the version probe.',
            });
            return;
          }
          const version = (stdout.trim() || stderr?.trim() || '')
            .split(/\r?\n/, 1)[0]
            ?.slice(0, 120);
          complete(
            version
              ? { ok: true, path, version, latencyMs: latency() }
              : { ok: false, path, latencyMs: latency(), error: 'No version was reported.' }
          );
        }
      );
    } catch {
      complete({
        ok: false,
        path,
        latencyMs: latency(),
        error: 'Could not start the version probe.',
      });
    }
  });
}

export async function testEngineBinary(
  engine: CliAgentEngine,
  directories: string[],
  env: NodeJS.ProcessEnv,
  customBinaryPath?: string
): Promise<CliEngineProbe> {
  const started = performance.now();
  if (customBinaryPath) {
    const path = expandBinaryPath(customBinaryPath);
    return path
      ? probe(path, env, PROBE_TIMEOUT_MS)
      : { ok: false, latencyMs: 0, error: 'Enter an absolute path to the executable.' };
  }

  const windows = process.platform === 'win32';
  const binary = BINARIES[engine] + (windows ? '.exe' : '');
  const paths = directories.map((directory) => join(directory, binary));
  if (windows) {
    for (const directory of directories) {
      for (const entry of npmEntrypoints[engine] ?? []) {
        const path = join(directory, 'node_modules', entry);
        if (isFile(path)) paths.push(path);
      }
    }
  }
  for (const path of paths) {
    const remaining = PROBE_TIMEOUT_MS - Math.floor(performance.now() - started);
    if (remaining <= 0) break;
    const result = await probe(path, env, remaining);
    if (result.ok || result.error === 'Version probe timed out.') {
      return { ...result, latencyMs: Math.round(performance.now() - started) };
    }
  }
  return {
    ok: false,
    latencyMs: Math.round(performance.now() - started),
    error: 'No working executable was found.',
  };
}
