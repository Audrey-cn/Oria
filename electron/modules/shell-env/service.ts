import { execFile } from 'child_process';
import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const SHELL_ENV_TIMEOUT_MS = 3_000;

let cachedEnv: Record<string, string> | null = null;
let cacheTime = 0;
let loadingPromise: Promise<Record<string, string>> | null = null;
let cacheGeneration = 0;

function detectLoginShell(): string {
  if (process.platform === 'win32') {
    return process.env.COMSPEC || 'cmd.exe';
  }
  const shell = process.env.SHELL;
  if (shell && fs.existsSync(shell)) return shell;
  for (const candidate of ['/bin/zsh', '/bin/bash', '/usr/local/bin/bash', '/bin/sh']) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return '/bin/sh';
}

function parseEnvOutput(output: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of output.split('\n')) {
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    const value = line.slice(eqIndex + 1).trim();
    if (key && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      env[key] = value;
    }
  }
  return env;
}

async function loadShellEnvFromLogin(): Promise<Record<string, string>> {
  const shell = detectLoginShell();
  const isPosix = process.platform !== 'win32';

  return new Promise((resolve) => {
    let settled = false;
    let child: ReturnType<typeof execFile> | undefined;
    const inheritedEnvironment = () =>
      Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string'
        )
      );
    const finish = (env: Record<string, string>) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolve(env);
    };
    // execFile's timeout still waits for its callback/stdio close. A profile
    // can ignore SIGTERM or leave inherited pipes open, so resolve ourselves.
    const deadline = setTimeout(() => {
      finish(inheritedEnvironment());
      try {
        child?.kill('SIGKILL');
      } catch {
        // The child may have exited immediately before the deadline.
      }
      child?.stdin?.destroy();
      child?.stdout?.destroy();
      child?.stderr?.destroy();
      child?.unref();
    }, SHELL_ENV_TIMEOUT_MS);
    deadline.unref?.();
    try {
      child = execFile(
        shell,
        isPosix ? ['-l', '-c', 'env'] : ['/c', 'set'],
        { maxBuffer: 512 * 1024 },
        (error, stdout) => {
          if (settled) return;
          finish(error ? inheritedEnvironment() : parseEnvOutput(stdout));
        }
      );
    } catch {
      finish(inheritedEnvironment());
    }
  });
}

function loadDotenvFiles(): Record<string, string> {
  const env: Record<string, string> = {};
  const homeDir = app.getPath('home');
  const dotenvPaths = [path.join(homeDir, '.env')];

  for (const dotenvPath of dotenvPaths) {
    try {
      if (!fs.existsSync(dotenvPath)) continue;
      const content = fs.readFileSync(dotenvPath, 'utf-8');
      for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIndex = trimmed.indexOf('=');
        if (eqIndex <= 0) continue;
        const key = trimmed.slice(0, eqIndex).trim();
        const value = trimmed
          .slice(eqIndex + 1)
          .trim()
          .replace(/^["']|["']$/g, '');
        if (key && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
          env[key] = value;
        }
      }
    } catch {
      // skip unreadable files
    }
  }
  return env;
}

export async function preloadShellEnvironment(): Promise<Record<string, string>> {
  if (cachedEnv && Date.now() - cacheTime < CACHE_TTL_MS) return cachedEnv;
  if (loadingPromise) return loadingPromise;

  const generation = cacheGeneration;
  const load = (async () => {
    const [shellEnv, dotenvEnv] = await Promise.all([
      loadShellEnvFromLogin(),
      Promise.resolve(loadDotenvFiles()),
    ]);

    const merged: Record<string, string> = { ...dotenvEnv, ...shellEnv };
    // Invalidating during a load allows a fresh request, without permitting
    // the superseded child to publish environment changes when it finishes.
    if (generation !== cacheGeneration) return merged;

    const importantKeys = [
      'PATH',
      'HOME',
      'USER',
      'LANG',
      'TERM',
      'NODE_PATH',
      'PYTHONPATH',
      'JAVA_HOME',
      'GOPATH',
      'CARGO_HOME',
      'RUSTUP_HOME',
      'NVM_DIR',
      'RBENV_ROOT',
      'PYENV_ROOT',
      'CONDA_PREFIX',
      'DOCKER_HOST',
      'KUBECONFIG',
    ];

    for (const key of importantKeys) {
      if (merged[key] && !process.env[key]) {
        process.env[key] = merged[key];
      } else if (merged[key] && process.env[key] && merged[key] !== process.env[key]) {
        const existing = process.env[key]!;
        if (key === 'PATH' && !existing.includes(merged[key])) {
          process.env[key] = `${merged[key]}${path.delimiter}${existing}`;
        }
      }
    }

    cachedEnv = merged;
    cacheTime = Date.now();
    return merged;
  })().finally(() => {
    if (loadingPromise === load) loadingPromise = null;
  });
  loadingPromise = load;

  return loadingPromise;
}

export function getPreloadedShellEnv(): Record<string, string> | null {
  return cachedEnv;
}

/**
 * Manually invalidate the cached shell environment, forcing a fresh
 * fetch on the next call to `preloadShellEnvironment`.
 */
export function invalidateShellEnvCache(): void {
  cacheGeneration += 1;
  cachedEnv = null;
  cacheTime = 0;
  loadingPromise = null;
}
