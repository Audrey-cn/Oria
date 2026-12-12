import { hasOriaEnvFlag, readOriaEnv } from '../../shared/oria-env';
import { existsSync, readFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';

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
  return {
    tier: tier as BrowserPolicyTier,
    allowPlaywrightAutoDownload:
      input.allowPlaywrightAutoDownload ?? hasOriaEnvFlag('ALLOW_PLAYWRIGHT_AUTO_DOWNLOAD'),
    ...(input.systemCdpEndpoint || process.env.NEW_CC_SYSTEM_CDP_ENDPOINT
      ? { systemCdpEndpoint: input.systemCdpEndpoint || process.env.NEW_CC_SYSTEM_CDP_ENDPOINT }
      : {}),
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

/** Detect running local browsers only. No executable launch, download, or host input. */
export async function discoverSystemCdpEndpoint(configured?: string): Promise<string | null> {
  if (configured) return localEndpoint(configured);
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
  for (const directory of directories) {
    try {
      const file = join(directory, 'DevToolsActivePort');
      if (!existsSync(file)) continue;
      const port = Number(readFileSync(file, 'utf8').split('\n')[0]);
      if (Number.isInteger(port) && port > 0 && port <= 65535) ports.add(port);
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
        return endpoint;
    } catch {
      /* No CDP listener at this local candidate. */
    }
  }
  return null;
}
