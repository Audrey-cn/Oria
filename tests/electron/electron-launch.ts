import { rendererTargets } from './renderer-targets';
import { expect } from '@playwright/test';
import { chromium, _electron as electron } from 'playwright';
import type { ElectronApplication, Page } from 'playwright';
import { dirname, join, resolve } from 'path';
import { resolveOriaCoreRuntimePaths } from '../../electron/modules/oria-engine/paths';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { completeOriaCoreFirstRun } from './oria-core-first-run';

// A Windows SSH/CI worker in session 0 has no interactive GPU desktop.
// Probe once per worker, outside the app. RDP and console launches keep the
// normal graphics path even if they inherit SSH or CI variables.
let sessionZero: boolean | undefined;
function isWindowsSessionZero(): boolean {
  if (process.platform !== 'win32') return false;
  if (sessionZero !== undefined) return sessionZero;
  try {
    const powershell = join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe'
    );
    sessionZero =
      execFileSync(
        powershell,
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '[System.Diagnostics.Process]::GetCurrentProcess().SessionId',
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 3000 }
      ).trim() === '0';
  } catch (error) {
    console.warn(
      '[electron test] Cannot identify Windows desktop session, using default graphics',
      error
    );
    sessionZero = false;
  }
  return sessionZero;
}

export function buildElectronLaunchArgs(params: {
  appPath: string;
  userDataDir: string;
  executablePath?: string;
  platform?: NodeJS.Platform;
  windowsSessionZero?: boolean;
}): string[] {
  const platform = params.platform ?? process.platform;
  return [
    ...(params.executablePath ? [] : [params.appPath]),
    // 测试进程不得访问开发者真实登录钥匙串：打包测试与已安装 New CC 共用同名
    // "Safe Storage" 钥匙串条目，ad-hoc 签名包首次访问会弹授权框并阻塞主进程，
    // 所以 macOS 上强制 Chromium 使用进程内 mock 钥匙串。
    // 注意：Linux 不加 --password-store=basic——那会让 oauth-vault 的
    // 强存储检查直接拒绝，掩盖真实 secret service 行为。
    ...(platform === 'darwin' ? ['--use-mock-keychain'] : []),
    ...(platform === 'win32' && (params.windowsSessionZero ?? isWindowsSessionZero())
      ? ['--disable-gpu']
      : []),
    `--user-data-dir=${params.userDataDir}`,
  ];
}

// Auxiliary windows can be prewarmed before the main renderer.
export async function setElectronViewport(
  app: ElectronApplication,
  page: Page,
  width: number,
  height: number
) {
  const window = await app.browserWindow(page);
  await window.evaluate(
    (win, requested) => {
      win.setMinimumSize(0, 0);
      win.setContentSize(requested.width, requested.height, false);
      win.webContents.setZoomFactor(1);
    },
    { width, height }
  );
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
}

export async function launchElectronApp(
  options: {
    env?: NodeJS.ProcessEnv;
    executablePath?: string;
    userDataDir?: string;
  } = {}
): Promise<{
  app: ElectronApplication;
  page: Page;
  cleanup: () => Promise<void>;
  userDataDir: string;
  rendererErrors: string[];
}> {
  const appPath = join(__dirname, '..', '..');
  const suppliedProfile = options.userDataDir;
  const userDataDir = suppliedProfile ?? (await mkdtemp(join(tmpdir(), 'new-cc-electron-')));
  const removeTemporaryProfile = async () => {
    if (suppliedProfile == null) await rm(userDataDir, { recursive: true, force: true });
  };
  let app: ElectronApplication;
  try {
    app = await electron.launch({
      ...(options.executablePath ? { executablePath: options.executablePath } : {}),
      args: buildElectronLaunchArgs({
        appPath,
        userDataDir,
        executablePath: options.executablePath,
      }),
      env: {
        ...process.env,
        NODE_ENV: 'test',
        NEW_CC_E2E: '1',
        NEW_CC_RUNTIME_AUTHORITY: options.executablePath ? 'oriaCore' : 'legacy-dev',
        ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
        ...options.env,
      },
    });
  } catch (error) {
    await removeTemporaryProfile();
    throw error;
  }

  const cleanup = async () => {
    try {
      await app.close();
    } catch {
      // ignore
    }
    await removeTemporaryProfile();
  };

  const page = await getRendererWindow(app).catch(async (error) => {
    await cleanup();
    throw error;
  });
  const rendererErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      const detail = `console: ${message.text()}`;
      rendererErrors.push(detail);
      process.stderr.write(`[electron renderer] ${detail}\n`);
    }
  });
  page.on('pageerror', (error) => {
    const detail = `pageerror: ${error.message}`;
    rendererErrors.push(detail);
    process.stderr.write(`[electron renderer] ${detail}\n`);
  });
  try {
    await page.waitForLoadState('domcontentloaded', { timeout: 30_000 });
    await page.waitForFunction(
      () => {
        const api = (
          window as Window & {
            electronAPI?: {
              connectors?: {
                getSnapshot?: unknown;
                grantHookConsent?: unknown;
                revokeHookConsent?: unknown;
                getHookAudit?: unknown;
                onSnapshotChanged?: unknown;
              };
            };
          }
        ).electronAPI;
        return (
          typeof api === 'object' &&
          typeof api.connectors?.getSnapshot === 'function' &&
          typeof api.connectors?.grantHookConsent === 'function' &&
          typeof api.connectors?.revokeHookConsent === 'function' &&
          typeof api.connectors?.getHookAudit === 'function' &&
          typeof api.connectors?.onSnapshotChanged === 'function'
        );
      },
      null,
      {
        timeout: 15_000,
      }
    );
  } catch (error) {
    const details =
      rendererErrors.length > 0 ? rendererErrors.join('\n') : 'no renderer errors captured';
    await cleanup();
    throw new Error(`Electron preload API was not exposed at ${page.url()}:\n${details}`, {
      cause: error,
    });
  }

  return { app, page, cleanup, userDataDir, rendererErrors };
}

// Tests of fresh install, import and recovery still use the raw launcher.
export async function launchInitializedApp(options: Parameters<typeof launchElectronApp>[0]) {
  const launched = await launchElectronApp(options);
  try {
    await completeOriaCoreFirstRun(launched.page, {
      waitReady: options?.env?.NEW_CC_E2E_ORIA_CORE_MODE !== 'no-ready',
    });
    return launched;
  } catch (error) {
    await launched.cleanup();
    throw error;
  }
}

function isMainRendererUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    !url.searchParams.has('mode') &&
    ((url.protocol === 'file:' && url.pathname.endsWith('/index.html')) ||
      (['http:', 'https:'].includes(url.protocol) && ['/', '/index.html'].includes(url.pathname)))
  );
}

export async function getRendererWindow(app: Pick<ElectronApplication, 'windows'>): Promise<Page> {
  const deadline = Date.now() + 30_000;

  while (Date.now() < deadline) {
    const candidate = app.windows().find((page) => isMainRendererUrl(page.url()));
    if (candidate) return candidate;
    // The already-created main window may still be navigating from about:blank.
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error('Electron renderer window was not created.');
}

export async function launchPackagedRenderer(
  executable: string,
  root: string,
  env: NodeJS.ProcessEnv = {}
) {
  // Release builds disable the Node inspector. The renderer exposes its own loopback CDP endpoint.
  const child = spawn(
    executable,
    [
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      ...buildElectronLaunchArgs({ appPath: '', executablePath: executable, userDataDir: root }),
    ],
    {
      env: {
        ...process.env,
        NODE_ENV: 'test',
        NEW_CC_E2E: '1',
        NEW_CC_RUNTIME_AUTHORITY: 'oriaCore',
        ...env,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    }
  );
  const endpoint = Promise.withResolvers<string>();
  const exited = Promise.withResolvers<void>();
  let diagnostics = '';
  child.stderr.on('data', (chunk) => {
    diagnostics = (diagnostics + String(chunk)).slice(-16_000);
    // Surface only the upgrade worker's reason, never raw profile diagnostics.
    if (process.env.ORIA_INSTALLED_EXE) {
      const reason = String(chunk).match(
        /Instance upgrade check failed:\s*\{\s*code:\s*['"]([A-Z_]{2,32})['"]/u
      );
      if (reason) console.warn('Installed instance upgrade failed:', reason[1]);
    }
    const match = diagnostics.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/);
    if (match) endpoint.resolve(match[1]);
  });
  child.once('exit', (code) => {
    endpoint.reject(new Error(`Installed Electron exited ${code}: ${diagnostics}`));
    exited.resolve();
  });
  child.once('error', (error) => {
    endpoint.reject(error);
    exited.resolve();
  });
  const stopChild = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    const forceExit = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 5_000);
    try {
      await exited.promise;
    } finally {
      clearTimeout(forceExit);
      child.stderr.destroy();
    }
  };
  const deadline = setTimeout(
    () => endpoint.reject(new Error(`No renderer endpoint: ${diagnostics}`)),
    60_000
  );
  try {
    const url = new URL(await endpoint.promise);
    // Subscribe after Electron publishes its main page, including on installed Windows builds.
    await expect
      .poll(
        async () => {
          const targets = await rendererTargets(
            url,
            () => child.exitCode === null && child.signalCode === null
          );
          return targets.some((target) => target.type === 'page' && isMainRendererUrl(target.url));
        },
        { timeout: 85_000, message: 'The installed app did not expose its main renderer' }
      )
      .toBe(true);
    const browser = await chromium.connectOverCDP(url.href, { timeout: 20_000 });
    const page = await getRendererWindow({
      windows: () => browser.contexts().flatMap((context) => context.pages()),
    });
    await page.waitForFunction(() => typeof window.electronAPI?.oriaCore?.getStatus === 'function');
    return {
      page,
      async cleanup() {
        await browser.close().catch(() => {});
        await stopChild();
      },
    };
  } catch (error) {
    await stopChild();
    throw error;
  } finally {
    clearTimeout(deadline);
  }
}

export function usesStandardGatewayForE2E(): boolean {
  const transport = process.env.NEW_CC_ORIA_CORE_GATEWAY_TRANSPORT;
  return transport === undefined || transport === 'canonical';
}

/** Stop the detached owner of a disposable test profile before deleting the fixture. */
export async function stopIsolatedStandardGateway(home: string, executablePath?: string) {
  const { pythonExecutable, sourceRoot } = resolveOriaCoreRuntimePaths({
    appPath: resolve('.'),
    resourcesPath: executablePath
      ? resolve(
          dirname(executablePath),
          process.platform === 'darwin' ? '../Resources' : 'resources'
        )
      : '',
    isPackaged: Boolean(executablePath),
    platform: process.platform,
    arch: process.arch,
  });
  await promisify(execFile)(
    pythonExecutable,
    ['-I', '-B', resolve('tests/electron/fixtures/stop-oria-core-gateway.py'), sourceRoot, home],
    // Allow cold identity discovery plus the verified pause and process-exit waits.
    { env: { ...process.env, ORIA_CORE_HOME: home }, timeout: 35_000 }
  );
}
