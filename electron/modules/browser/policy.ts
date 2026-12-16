import { hasOriaEnvFlag, readOriaEnv } from '../../shared/oria-env';
import { existsSync, readFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { connect as tcpConnect } from 'node:net';

export type BrowserPolicyTier = 'builtin' | 'system-cdp' | 'playwright-fallback';

export interface BrowserPolicy {
  tier: BrowserPolicyTier;
  allowPlaywrightAutoDownload: boolean;
  systemCdpEndpoint?: string;
}

export function resolveBrowserPolicy(input: Partial<BrowserPolicy> = {}): BrowserPolicy {
  const tier = input.tier ?? readOriaEnv('BROWSER_TIER') ?? 'builtin';
  if (!['builtin', 'system-cdp', 'playwright-fallback'].includes(tier)) {
    throw new Error(`Unsupported browser policy tier: ${tier}`);
  }
  // ORIA_SYSTEM_CDP_ENDPOINT is canonical; legacy NEW_CC_SYSTEM_CDP_ENDPOINT is still read.
  const systemCdpEndpoint = input.systemCdpEndpoint || readOriaEnv('SYSTEM_CDP_ENDPOINT');
  return {
    tier: tier as BrowserPolicyTier,
    allowPlaywrightAutoDownload:
      input.allowPlaywrightAutoDownload ?? hasOriaEnvFlag('ALLOW_PLAYWRIGHT_AUTO_DOWNLOAD'),
    ...(systemCdpEndpoint ? { systemCdpEndpoint } : {}),
  };
}

function localEndpoint(value: string): string {
  const url = new URL(value);
  if (
    !['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password
  )
    throw new Error('System browser CDP endpoint must use a local loopback address.');
  return url.toString();
}

export type SystemCdpFailureReason =
  | 'no-discovery-file' // no DevToolsActivePort in any known profile dir and no default-port listener
  | 'endpoint-unreachable'; // a port was advertised or probed but nothing valid answered

export interface SystemCdpDiscovery {
  endpoint: string | null;
  source?: 'configured' | 'devtools-active-port' | 'default-port';
  reason?: SystemCdpFailureReason;
  /** User-facing recovery hint, set whenever endpoint is null. */
  hint?: string;
}

export const SYSTEM_CDP_HINT =
  'Enable remote debugging in Chrome 144+ at chrome://inspect/#remote-debugging. ' +
  'Chrome asks for approval on every connection. Chrome 136+ ignores --remote-debugging-port ' +
  'for the default profile, so launching Chrome with that flag will not work.';

/** Detect running local browsers only. No executable launch, download, or host input. */
export async function discoverSystemCdpEndpoint(configured?: string): Promise<string | null> {
  return (await diagnoseSystemCdp(configured)).endpoint;
}

/**
 * Same discovery as discoverSystemCdpEndpoint but explains failure. Reads only the
 * DevToolsActivePort port number; never touches cookies or profile data.
 */
export async function diagnoseSystemCdp(configured?: string): Promise<SystemCdpDiscovery> {
  if (configured) return { endpoint: localEndpoint(configured), source: 'configured' };
  const root = homedir();
  const directories =
    platform() === 'darwin'
      ? [
          join(root, 'Library/Application Support/Google/Chrome'),
          join(root, 'Library/Application Support/Microsoft Edge'),
          join(root, 'Library/Application Support/Arc/User Data'),
        ]
      : platform() === 'win32'
        ? [
            join(process.env.LOCALAPPDATA ?? root, 'Google/Chrome/User Data'),
            join(process.env.LOCALAPPDATA ?? root, 'Microsoft/Edge/User Data'),
            join(process.env.LOCALAPPDATA ?? root, 'TheBrowser/Arc/User Data'),
          ]
        : [
            join(root, '.config/google-chrome'),
            join(root, '.config/chromium'),
            join(root, '.config/microsoft-edge'),
          ];
  const ports = new Set<number>([9222, 9223]);
  const advertised = new Set<number>();
  // Chrome's chrome://inspect opt-in mode may serve only the browser websocket, whose
  // path is on line 2 of DevToolsActivePort (no /json/version over HTTP).
  const wsPaths = new Map<number, string>();
  for (const directory of directories) {
    try {
      const file = join(directory, 'DevToolsActivePort');
      if (!existsSync(file)) continue;
      const [portLine, pathLine] = readFileSync(file, 'utf8').split('\n');
      const port = Number(portLine);
      if (/^\/devtools\/browser\/[\w-]+$/.test(pathLine?.trim() ?? ''))
        wsPaths.set(port, pathLine.trim());
      if (Number.isInteger(port) && port > 0 && port <= 65535) {
        ports.add(port);
        advertised.add(port);
      }
    } catch {
      /* A browser may rewrite its discovery file while being inspected. */
    }
  }
  for (const port of ports) {
    const endpoint = `http://127.0.0.1:${port}`;
    try {
      const response = await fetch(`${endpoint}/json/version`, {
        signal: AbortSignal.timeout(300),
        redirect: 'error',
      });
      if (!response.ok) continue;
      const result = (await response.json()) as { Browser?: string; webSocketDebuggerUrl?: string };
      if (/chrome|chromium|edge|arc/i.test(result.Browser ?? '') && result.webSocketDebuggerUrl)
        return {
          endpoint,
          source: advertised.has(port) ? 'devtools-active-port' : 'default-port',
        };
    } catch {
      /* No CDP listener at this local candidate. */
    }
    const wsPath = wsPaths.get(port);
    if (wsPath && (await portIsListening(port)))
      return { endpoint: `ws://127.0.0.1:${port}${wsPath}`, source: 'devtools-active-port' };
  }
  return {
    endpoint: null,
    reason: advertised.size > 0 ? 'endpoint-unreachable' : 'no-discovery-file',
    hint: SYSTEM_CDP_HINT,
  };
}

function portIsListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = tcpConnect({ host: '127.0.0.1', port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(300, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}
