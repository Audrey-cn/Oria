import { spawn } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { isAbsolute, join, parse } from 'node:path';
import type { CodexAppCheck } from '../../shared/local-connectors';
import { serviceName } from './local-sources/services';

const TIMEOUT_MS = 15_000;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_APPS = 1024;

// Public IDs from the vendor's .app.json files cover runtimes with no runtimeName.
// Neither the vendor IDs nor arbitrary labels from the account leave this module.
const PUBLIC_IDS = new Map([
  ['connector_76869538009648d5b282a4bb21c3d157', 'github'],
  ['connector_2128aebfecb84f64a069897515042a44', 'gmail'],
  ['connector_5f3c8c41a1e54ad7a76272c89e2554fa', 'google-drive'],
  ['connector_947e0d954944416db111db556030eea6', 'google-calendar'],
]);

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function failed(status: Exclude<CodexAppCheck['status'], 'ok'> = 'unavailable'): CodexAppCheck {
  return { status, apps: [] };
}

function projectApps(result: unknown): CodexAppCheck {
  if (!record(result) || !Array.isArray(result.apps) || result.apps.length > MAX_APPS) {
    return failed();
  }
  const apps = new Map<string, CodexAppCheck['apps'][number]>();
  for (const app of result.apps) {
    if (!record(app)) return failed();
    const { id, runtimeName, enabled, callable } = app;
    if (
      typeof id !== 'string' ||
      !id ||
      typeof enabled !== 'boolean' ||
      typeof callable !== 'boolean'
    ) {
      return failed();
    }
    // Share the closed service catalog with discovery, without accepting MCP
    // server naming conventions as evidence of an installed Codex app.
    const knownName =
      typeof runtimeName === 'string' && !/(^|[-_ ])mcp($|[-_ ])/i.test(runtimeName)
        ? serviceName(runtimeName)
        : undefined;
    const service = PUBLIC_IDS.get(id) ?? knownName;
    if (!service) continue;
    // Multiple bindings are possible. Never combine flags from different bindings.
    const previous = apps.get(service);
    if (!previous || (enabled && (callable || !previous.enabled))) {
      apps.set(service, { service, enabled, callable });
    }
  }
  return { status: 'ok', apps: [...apps.values()] };
}

// No PATH lookup, workspace settings, saved CLI overrides, or shell shims.
// Resolve links before launch, permitting only known install targets.
async function findCodex(home: string, uid: number): Promise<string | undefined> {
  const windows = process.platform === 'win32';
  const candidates = windows
    ? [
        join(home, '.local/bin/codex.exe'),
        join(home, 'AppData/Local/Microsoft/WinGet/Links/codex.exe'),
        join(home, 'scoop/apps/codex/current/codex.exe'),
      ]
    : [
        ...(process.platform === 'darwin'
          ? [
              '/Applications/Codex.app/Contents/Resources/codex',
              '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
            ]
          : []),
        join(home, '.local/bin/codex'),
        '/opt/homebrew/bin/codex',
        '/usr/local/bin/codex',
        '/usr/bin/codex',
        join(home, '.npm-global/bin/codex'),
      ];
  const npmTargets = [
    '/opt/homebrew',
    '/usr/local',
    '/usr',
    join(home, '.npm-global'),
    join(home, '.local'),
  ].map((root) => join(root, 'lib/node_modules/@openai/codex/bin/codex.js'));
  for (const candidate of candidates) {
    try {
      const target = await realpath(candidate);
      const trusted = windows
        ? target === candidate ||
          (target.startsWith(join(home, 'AppData/Local/Microsoft/WinGet/Packages/OpenAI.Codex_')) &&
            target.endsWith('\\codex.exe')) ||
          (target.startsWith(join(home, 'scoop/apps/codex') + '\\') &&
            target.endsWith('\\codex.exe'))
        : candidates.includes(target) ||
          npmTargets.includes(target) ||
          /^\/(?:opt\/homebrew|usr\/local)\/Caskroom\/codex\/[\w.-]+\/codex-[\w.-]+$/.test(target);
      if (!trusted) continue;
      const info = await stat(target);
      if (!info.isFile()) continue;
      if (windows) return target;
      if (info.uid !== 0 && info.uid !== uid) continue;
      if (info.mode & 0o111 && !(info.mode & 0o002)) return target;
    } catch {
      // Optional installation location.
    }
  }
}

function launch(command: string, home: string) {
  const windows = process.platform === 'win32';
  const cwd = parse(home).root;
  const env: NodeJS.ProcessEnv = windows
    ? {
        USERPROFILE: home,
        APPDATA: join(home, 'AppData/Roaming'),
        LOCALAPPDATA: join(home, 'AppData/Local'),
        SystemRoot: process.env.SystemRoot,
      }
    : { HOME: home, PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin' };
  return spawn(command, ['app-server'], {
    cwd,
    env,
    shell: false,
    windowsHide: true,
    detached: !windows,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
}

function stop(child: ReturnType<typeof launch>): void {
  child.stdin.destroy();
  child.stdout.destroy();
  // npm's JS entrypoint can have a native child. Its private process group
  // belongs entirely to this check. On Windows we launch native .exe files only.
  if (process.platform !== 'win32' && child.pid) {
    try {
      process.kill(-child.pid, 'SIGKILL');
      return;
    } catch {
      // Group already gone or unavailable.
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // An early exit or spawn error may leave no process to signal.
  }
}

/** Main-only. Called after explicit consent. No threads, tool calls or approvals. */
export async function checkCodexApps(): Promise<CodexAppCheck> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof launch> | undefined;
    let settled = false;
    const timer = setTimeout(() => finish(failed('timeout')), TIMEOUT_MS);
    function finish(result: CodexAppCheck) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child) stop(child);
      resolve(result);
    }
    const fail = () => finish(failed());

    async function start() {
      const { homedir: home, uid } = userInfo();
      if (!isAbsolute(home)) return fail();
      const command = await findCodex(home, uid);
      if (settled || !command) return fail();
      const proc = launch(command, home);
      child = proc;
      proc.on('error', fail).once('close', fail);
      proc.stdin.on('error', fail);
      proc.stdout.on('error', fail).once('end', fail);
      let expected = 1;
      let bytes = 0;
      let pending = '';
      function write(message: object) {
        proc.stdin.write(JSON.stringify(message) + '\n');
      }
      function receive(message: unknown) {
        if (!record(message)) return fail();
        if ('method' in message) {
          // Ignore notifications. Any server request, including approval, aborts the check.
          if ('id' in message) fail();
          return;
        }
        if (message.id !== expected) return fail();
        if ('error' in message) {
          return finish(
            failed(
              record(message.error) && message.error.code === -32601 ? 'unsupported' : 'unavailable'
            )
          );
        }
        if (!record(message.result)) return fail();
        if (expected === 2) return finish(projectApps(message.result));
        expected = 2;
        write({ method: 'initialized' });
        write({ id: 2, method: 'app/installed', params: { forceRefresh: true } });
      }

      proc.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        if (settled) return;
        bytes += Buffer.byteLength(chunk);
        if (bytes > MAX_OUTPUT_BYTES) return fail();
        pending += chunk;
        try {
          let index: number;
          while (!settled && (index = pending.indexOf('\n')) !== -1) {
            const line = pending.slice(0, index).trim();
            pending = pending.slice(index + 1);
            if (line) receive(JSON.parse(line));
          }
        } catch {
          fail();
        }
      });
      write({
        id: 1,
        method: 'initialize',
        params: {
          clientInfo: { name: 'oria', title: 'Oria', version: '1.0.0' },
        },
      });
    }
    void start().catch(fail);
  });
}
