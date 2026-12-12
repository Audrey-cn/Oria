import type { AppSettings } from '../../../types';
import { checkModelProviders } from './checks/provider';
import { checkContentSecurityPolicy } from './checks/security';
import type { SelfCheckCategory, SelfCheckItem, SelfCheckReport, SelfCheckStatus } from './types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeItem(
  id: string,
  category: SelfCheckCategory,
  name: string,
  description: string,
  status: SelfCheckStatus,
  detail: string,
  durationMs?: number,
  suggestion?: string,
  retryable?: boolean,
  fixFn?: () => Promise<{ success: boolean; message: string }>
): SelfCheckItem {
  return {
    id,
    category,
    name,
    description,
    status,
    detail,
    durationMs,
    suggestion,
    retryable,
    fixFn,
  };
}

function passItem(
  id: string,
  category: SelfCheckCategory,
  name: string,
  description: string,
  detail: string,
  durationMs?: number
) {
  return makeItem(id, category, name, description, 'pass', detail, durationMs);
}
function failItem(
  id: string,
  category: SelfCheckCategory,
  name: string,
  description: string,
  detail: string,
  suggestion?: string,
  durationMs?: number,
  retryable?: boolean,
  fixFn?: () => Promise<{ success: boolean; message: string }>
) {
  return makeItem(
    id,
    category,
    name,
    description,
    'fail',
    detail,
    durationMs,
    suggestion,
    retryable,
    fixFn
  );
}
function warnItem(
  id: string,
  category: SelfCheckCategory,
  name: string,
  description: string,
  detail: string,
  suggestion?: string,
  durationMs?: number,
  fixFn?: () => Promise<{ success: boolean; message: string }>
) {
  return makeItem(
    id,
    category,
    name,
    description,
    'warn',
    detail,
    durationMs,
    suggestion,
    undefined,
    fixFn
  );
}
function skipItem(
  id: string,
  category: SelfCheckCategory,
  name: string,
  description: string,
  detail: string
) {
  return makeItem(id, category, name, description, 'skip', detail);
}

function getElectronApi(): Record<string, unknown> | undefined {
  return (window as unknown as { electronAPI?: Record<string, unknown> }).electronAPI;
}
function elapsed(start: number) {
  return performance.now() - start;
}

async function checkBrowserEnvironment(): Promise<SelfCheckItem> {
  const start = performance.now();
  const info = [
    `UA: ${navigator.userAgent.slice(0, 80)}`,
    `Platform: ${navigator.platform}`,
    `Online: ${navigator.onLine}`,
    `Lang: ${navigator.language}`,
    `Cores: ${navigator.hardwareConcurrency ?? 'unknown'}`,
  ];
  return passItem(
    'env-browser',
    'system',
    'Browser environment',
    'Checks renderer runtime basics',
    info.join(' | '),
    elapsed(start)
  );
}

async function checkNetworkConnectivity(): Promise<SelfCheckItem> {
  const start = performance.now();
  if (!navigator.onLine) {
    return failItem(
      'env-network',
      'system',
      'Network',
      'Checks whether the renderer reports online status',
      'The browser reports offline status.',
      'Check the network connection and try again.',
      elapsed(start),
      false,
      async () => {
        try {
          const res = await fetch(window.location.href, { method: 'HEAD', cache: 'no-store' });
          if (res.ok)
            return {
              success: true,
              message: 'Network is reachable. The offline flag may be stale.',
            };
          return { success: false, message: `Network probe returned ${res.status}.` };
        } catch {
          return { success: false, message: 'Network probe failed. Check your connection.' };
        }
      }
    );
  }
  return passItem(
    'env-network',
    'system',
    'Network',
    'Checks whether the renderer reports online status',
    'Online',
    elapsed(start)
  );
}

async function checkSettingsPersistence(): Promise<SelfCheckItem> {
  const start = performance.now();
  try {
    const testKey = 'new-cc-selfcheck-test';
    localStorage.setItem(testKey, 'ok');
    const readBack = localStorage.getItem(testKey);
    localStorage.removeItem(testKey);
    if (readBack === 'ok') {
      return passItem(
        'settings-persistence',
        'system',
        'Settings storage',
        'Checks localStorage read/write',
        'Read/write/delete succeeded',
        elapsed(start)
      );
    }
    return failItem(
      'settings-persistence',
      'system',
      'Settings storage',
      'Checks localStorage read/write',
      'Stored value did not round-trip.',
      'Check storage permissions.',
      elapsed(start),
      false,
      async () => {
        try {
          const k = 'new-cc-selfcheck-fix-test';
          localStorage.setItem(k, 'fix');
          const v = localStorage.getItem(k);
          localStorage.removeItem(k);
          if (v === 'fix')
            return { success: true, message: 'localStorage round-trip succeeded on retry.' };
          return { success: false, message: 'Round-trip still failing.' };
        } catch (e) {
          return {
            success: false,
            message: e instanceof Error ? e.message : 'Storage access denied.',
          };
        }
      }
    );
  } catch (error) {
    return failItem(
      'settings-persistence',
      'system',
      'Settings storage',
      'Checks localStorage read/write',
      error instanceof Error ? error.message : String(error),
      'Check storage permissions.',
      elapsed(start),
      false,
      async () => {
        try {
          const k = 'new-cc-selfcheck-fix-test';
          localStorage.setItem(k, 'fix');
          const v = localStorage.getItem(k);
          localStorage.removeItem(k);
          if (v === 'fix')
            return { success: true, message: 'localStorage round-trip succeeded on retry.' };
          return { success: false, message: 'Round-trip still failing.' };
        } catch (e) {
          return {
            success: false,
            message: e instanceof Error ? e.message : 'Storage access denied.',
          };
        }
      }
    );
  }
}

async function checkErrorBoundary(): Promise<SelfCheckItem> {
  const start = performance.now();
  const bodyText = document.body.innerText;
  const patterns = [
    'Something went wrong',
    'Objects are not valid',
    'electronAPI is not defined',
    '\u754c\u9762\u6e32\u67d3\u5df2\u6062\u590d',
    'Error: Minified React error',
    'Uncaught',
  ];
  const found = patterns.filter((pattern) => bodyText.includes(pattern));
  if (found.length > 0) {
    return failItem(
      'error-boundary',
      'system',
      'Error boundary',
      'Checks whether the app is showing a renderer error',
      `Detected: ${found.join(', ')}`,
      'Refresh the app or inspect the console.',
      elapsed(start)
    );
  }
  return passItem(
    'error-boundary',
    'system',
    'Error boundary',
    'Checks whether the app is showing a renderer error',
    'No renderer error boundary text detected',
    elapsed(start)
  );
}

async function checkConsoleErrors(): Promise<SelfCheckItem> {
  const start = performance.now();
  const globalErrors = (window as unknown as { __lastErrors?: Array<{ msg: string }> })
    .__lastErrors;
  if (globalErrors && globalErrors.length > 0) {
    return warnItem(
      'console-errors',
      'system',
      'Console errors',
      'Checks for persistent console errors',
      `${globalErrors.length} error(s) logged`,
      'Inspect the DevTools console for details.',
      elapsed(start),
      async () => {
        try {
          (window as unknown as { __lastErrors: Array<{ msg: string }> }).__lastErrors = [];
          return { success: true, message: 'Cleared stored console errors.' };
        } catch {
          return { success: false, message: 'Failed to clear console errors.' };
        }
      }
    );
  }
  return passItem(
    'console-errors',
    'system',
    'Console errors',
    'Checks for persistent console errors',
    'No stored console errors found',
    elapsed(start)
  );
}

async function checkElectronApi(): Promise<SelfCheckItem> {
  const start = performance.now();
  const api = getElectronApi();
  if (!api) {
    return failItem(
      'electron-api',
      'electron',
      'Electron API',
      'Checks window.electronAPI exposure',
      'electronAPI is not available in this renderer.',
      'Run inside Electron for full functionality.',
      elapsed(start)
    );
  }

  const requiredApis = [
    'ping',
    'getAppVersion',
    'agent',
    'tool',
    'modelSettings',
    'database',
    'store',
    'terminal',
    'plugins',
    'automations',
    'changeTracker',
    'filesystem',
  ];
  const missing = requiredApis.filter((key) => api[key] === undefined || api[key] === null);
  if (missing.length > 0) {
    return warnItem(
      'electron-api',
      'electron',
      'Electron API',
      'Checks preload API surface',
      `Missing: ${missing.join(', ')}`,
      'Check preload bridge exports.',
      elapsed(start)
    );
  }
  return passItem(
    'electron-api',
    'electron',
    'Electron API',
    'Checks preload API surface',
    `All ${requiredApis.length} expected APIs are exposed`,
    elapsed(start)
  );
}

async function checkIpcRoundtrip(): Promise<SelfCheckItem> {
  const start = performance.now();
  const api = getElectronApi();
  if (!api || typeof api.ping !== 'function') {
    return skipItem(
      'ipc-ping',
      'ipc',
      'IPC ping',
      'Sends ping and expects pong',
      'IPC is unavailable in browser preview.'
    );
  }

  try {
    const result = await (api.ping as () => Promise<string>)();
    if (result === 'pong') {
      return passItem(
        'ipc-ping',
        'ipc',
        'IPC ping',
        'Sends ping and expects pong',
        'Received pong',
        elapsed(start)
      );
    }
    return failItem(
      'ipc-ping',
      'ipc',
      'IPC ping',
      'Sends ping and expects pong',
      `Expected pong, got ${String(result)}`,
      'Check main-process IPC handlers.',
      elapsed(start),
      true,
      async () => {
        try {
          const retryResult = await (api.ping as () => Promise<string>)();
          if (retryResult === 'pong')
            return { success: true, message: 'IPC ping succeeded on retry.' };
          return { success: false, message: `Still getting: ${String(retryResult)}` };
        } catch (e) {
          return { success: false, message: e instanceof Error ? e.message : 'Retry failed.' };
        }
      }
    );
  } catch (error) {
    return failItem(
      'ipc-ping',
      'ipc',
      'IPC ping',
      'Sends ping and expects pong',
      error instanceof Error ? error.message : String(error),
      'Check preload and IPC wiring.',
      elapsed(start),
      true,
      async () => {
        try {
          const retryResult = await (api.ping as () => Promise<string>)();
          if (retryResult === 'pong')
            return { success: true, message: 'IPC ping succeeded on retry.' };
          return { success: false, message: `Still getting: ${String(retryResult)}` };
        } catch (e) {
          return { success: false, message: e instanceof Error ? e.message : 'Retry failed.' };
        }
      }
    );
  }
}

async function checkAppVersion(): Promise<SelfCheckItem> {
  const start = performance.now();
  const api = getElectronApi();
  if (!api || typeof api.getAppVersion !== 'function') {
    return skipItem(
      'electron-version',
      'electron',
      'App version',
      'Reads the Electron app version',
      'App version API is unavailable.'
    );
  }

  try {
    const version = await (api.getAppVersion as () => Promise<string>)();
    if (version) {
      return passItem(
        'electron-version',
        'electron',
        'App version',
        'Reads the Electron app version',
        `Version: ${version}`,
        elapsed(start)
      );
    }
    return failItem(
      'electron-version',
      'electron',
      'App version',
      'Reads the Electron app version',
      'Empty version returned.',
      'Check app.getVersion IPC handler.',
      elapsed(start)
    );
  } catch (error) {
    return failItem(
      'electron-version',
      'electron',
      'App version',
      'Reads the Electron app version',
      error instanceof Error ? error.message : String(error),
      'Check app version IPC handler.',
      elapsed(start)
    );
  }
}

async function checkToolPermissionPolicy(): Promise<SelfCheckItem> {
  const start = performance.now();
  const tool = getElectronApi()?.tool as Record<string, unknown> | undefined;
  if (!tool || typeof tool.getRunMode !== 'function') {
    return skipItem(
      'tool-policy',
      'electron',
      'Tool permissions',
      'Checks tool permission policy',
      'Tool API is unavailable.'
    );
  }

  try {
    const policy = await (tool.getRunMode as () => Promise<Record<string, unknown>>)();
    if (
      ['strict', 'standard', 'free', 'full-auto'].includes(String(policy.runMode)) &&
      typeof policy.policyVersion === 'string'
    ) {
      return passItem(
        'tool-policy',
        'electron',
        'Tool permissions',
        'Checks tool permission policy',
        `Mode: ${String(policy.runMode)} (${String(policy.policyVersion)})`,
        elapsed(start)
      );
    }
    return warnItem(
      'tool-policy',
      'electron',
      'Tool permissions',
      'Checks tool permission policy',
      'Canonical Run Mode acknowledgement is invalid.',
      'Check tool registry initialization.',
      elapsed(start)
    );
  } catch (error) {
    return failItem(
      'tool-policy',
      'electron',
      'Tool permissions',
      'Checks tool permission policy',
      error instanceof Error ? error.message : String(error),
      'Check tool registry IPC handler.',
      elapsed(start)
    );
  }
}

async function checkDatabase(): Promise<SelfCheckItem> {
  const start = performance.now();
  const db = getElectronApi()?.database as Record<string, unknown> | undefined;
  if (!db || typeof db.getAllSessions !== 'function') {
    return skipItem(
      'database-sessions',
      'database',
      'Database sessions',
      'Checks session query API',
      'Database API is unavailable.'
    );
  }

  try {
    const sessions = await (db.getAllSessions as () => Promise<unknown[]>)();
    return passItem(
      'database-sessions',
      'database',
      'Database sessions',
      'Checks session query API',
      `Queried ${sessions.length} sessions`,
      elapsed(start)
    );
  } catch (error) {
    return failItem(
      'database-sessions',
      'database',
      'Database sessions',
      'Checks session query API',
      error instanceof Error ? error.message : String(error),
      'Check database service initialization.',
      elapsed(start),
      true,
      async () => {
        try {
          const retrySessions = await (db.getAllSessions as () => Promise<unknown[]>)();
          return {
            success: true,
            message: `Database accessible. Found ${retrySessions.length} sessions.`,
          };
        } catch (e) {
          return { success: false, message: e instanceof Error ? e.message : 'Retry failed.' };
        }
      }
    );
  }
}

async function checkDatabaseProjects(): Promise<SelfCheckItem> {
  const start = performance.now();
  const db = getElectronApi()?.database as Record<string, unknown> | undefined;
  if (!db || typeof db.getProjects !== 'function') {
    return skipItem(
      'database-projects',
      'database',
      'Database projects',
      'Checks project query API',
      'Database project API is unavailable.'
    );
  }

  try {
    const projects = await (db.getProjects as () => Promise<unknown[]>)();
    return passItem(
      'database-projects',
      'database',
      'Database projects',
      'Checks project query API',
      `Queried ${projects.length} projects`,
      elapsed(start)
    );
  } catch (error) {
    return failItem(
      'database-projects',
      'database',
      'Database projects',
      'Checks project query API',
      error instanceof Error ? error.message : String(error),
      'Check project table/service.',
      elapsed(start),
      true,
      async () => {
        try {
          const retryProjects = await (db.getProjects as () => Promise<unknown[]>)();
          return {
            success: true,
            message: `Database projects accessible. Found ${retryProjects.length} projects.`,
          };
        } catch (e) {
          return { success: false, message: e instanceof Error ? e.message : 'Retry failed.' };
        }
      }
    );
  }
}

async function checkFilesystem(): Promise<SelfCheckItem> {
  const start = performance.now();
  const fs = getElectronApi()?.filesystem as Record<string, unknown> | undefined;
  if (!fs) {
    return skipItem(
      'filesystem-api',
      'filesystem',
      'Filesystem',
      'Checks filesystem bridge availability',
      'Filesystem API is unavailable.'
    );
  }

  const methods = [
    'readFile',
    'writeFile',
    'readDirectory',
    'exists',
    'deleteFile',
    'ensureDir',
    'stat',
    'copyFile',
    'moveFile',
    'resolvePath',
  ].filter((method) => typeof fs[method] === 'function');
  if (methods.length > 0) {
    return passItem(
      'filesystem-api',
      'filesystem',
      'Filesystem',
      'Checks filesystem bridge availability',
      `Available methods: ${methods.join(', ')}`,
      elapsed(start)
    );
  }
  return warnItem(
    'filesystem-api',
    'filesystem',
    'Filesystem',
    'Checks filesystem bridge availability',
    'Filesystem object exists but has no expected methods.',
    'Check preload filesystem exports.',
    elapsed(start)
  );
}

async function checkPluginRegistry(): Promise<SelfCheckItem> {
  const start = performance.now();
  const plugins = getElectronApi()?.plugins as Record<string, unknown> | undefined;
  if (!plugins || typeof plugins.list !== 'function') {
    return skipItem(
      'plugin-registry',
      'electron',
      'Plugins',
      'Checks plugin registry API',
      'Plugins API is unavailable.'
    );
  }

  try {
    const result = await (plugins.list as () => Promise<{ plugins: unknown[] }>)();
    return passItem(
      'plugin-registry',
      'electron',
      'Plugins',
      'Checks plugin registry API',
      `Registered plugins: ${result.plugins.length}`,
      elapsed(start)
    );
  } catch (error) {
    return failItem(
      'plugin-registry',
      'electron',
      'Plugins',
      'Checks plugin registry API',
      error instanceof Error ? error.message : String(error),
      'Check plugin registry service.',
      elapsed(start),
      true,
      async () => {
        try {
          const retryResult = await (plugins.list as () => Promise<{ plugins: unknown[] }>)();
          return {
            success: true,
            message: `Plugin registry accessible. ${retryResult.plugins.length} plugins found.`,
          };
        } catch (e) {
          return { success: false, message: e instanceof Error ? e.message : 'Retry failed.' };
        }
      }
    );
  }
}

async function checkAutomationRegistry(): Promise<SelfCheckItem> {
  const start = performance.now();
  const api = window.electronAPI;
  const runtime = api?.oriaCoreRuntime ?? api?.oriaCore;
  if (runtime && (api?.oriaCoreRuntime || runtime.getAuthority || runtime.listHubCronJobs)) {
    const name = 'Scheduled routines';
    const description = 'Checks the Oria Engine routine registry';
    const read = async () => {
      const jobs = await runtime.listHubCronJobs({ profile: null });
      return `Active routines: ${jobs.filter((job) => job.enabled).length}`;
    };
    try {
      if ((await runtime.getAuthority?.()) !== 'legacy-dev') {
        return passItem(
          'automation-registry',
          'electron',
          name,
          description,
          await read(),
          elapsed(start)
        );
      }
    } catch (error) {
      return failItem(
        'automation-registry',
        'electron',
        name,
        description,
        error instanceof Error ? error.message : String(error),
        'Check Oria Engine scheduled routines.',
        elapsed(start),
        true,
        async () => {
          try {
            return { success: true, message: await read() };
          } catch (cause) {
            return {
              success: false,
              message: cause instanceof Error ? cause.message : String(cause),
            };
          }
        }
      );
    }
  }
  const automations = getElectronApi()?.automations as Record<string, unknown> | undefined;
  if (!automations || typeof automations.list !== 'function') {
    return skipItem(
      'automation-registry',
      'electron',
      'Automations',
      'Checks automation registry API',
      'Automations API is unavailable.'
    );
  }

  try {
    const result = await (automations.list as () => Promise<{ automations: unknown[] }>)();
    return passItem(
      'automation-registry',
      'electron',
      'Automations',
      'Checks automation registry API',
      `Registered automations: ${result.automations.length}`,
      elapsed(start)
    );
  } catch (error) {
    return failItem(
      'automation-registry',
      'electron',
      'Automations',
      'Checks automation registry API',
      error instanceof Error ? error.message : String(error),
      'Check automation service.',
      elapsed(start),
      true,
      async () => {
        try {
          const retryResult = await (
            automations.list as () => Promise<{ automations: unknown[] }>
          )();
          return {
            success: true,
            message: `Automation registry accessible. ${retryResult.automations.length} automations found.`,
          };
        } catch (e) {
          return { success: false, message: e instanceof Error ? e.message : 'Retry failed.' };
        }
      }
    );
  }
}

// ---------------------------------------------------------------------------
// Security checks
// ---------------------------------------------------------------------------

async function checkPreloadIntegrity(): Promise<SelfCheckItem> {
  const start = performance.now();
  const api = getElectronApi();
  if (!api) {
    return skipItem(
      'preload-integrity',
      'security',
      'Preload integrity',
      'Checks preload bridge integrity',
      'Preload unavailable in browser.'
    );
  }
  const methodApis = ['ping', 'getAppVersion'];
  const leaks: string[] = [];
  for (const key of methodApis) {
    if (api[key] !== undefined && typeof api[key] !== 'function') {
      leaks.push(key);
    }
  }
  if (leaks.length > 0) {
    return failItem(
      'preload-integrity',
      'security',
      'Preload integrity',
      'Checks preload bridge integrity',
      `Non-function values for: ${leaks.join(', ')}`,
      'Check contextBridge.exposeInMainWorld calls.',
      elapsed(start)
    );
  }
  return passItem(
    'preload-integrity',
    'security',
    'Preload integrity',
    'Checks preload bridge integrity',
    'All expected methods are functions',
    elapsed(start)
  );
}

// ---------------------------------------------------------------------------
// Performance checks
// ---------------------------------------------------------------------------

async function checkMemoryUsage(): Promise<SelfCheckItem> {
  const start = performance.now();
  const mem = (
    performance as unknown as { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }
  ).memory;
  if (!mem) {
    return skipItem(
      'memory-usage',
      'performance',
      'Memory usage',
      'Checks JS heap usage',
      'performance.memory API not available (not Chrome or restricted)'
    );
  }
  const usedMB = Math.round(mem.usedJSHeapSize / 1024 / 1024);
  const limitMB = Math.round(mem.jsHeapSizeLimit / 1024 / 1024);
  const pct = Math.round((usedMB / limitMB) * 100);
  if (pct > 80) {
    return warnItem(
      'memory-usage',
      'performance',
      'Memory usage',
      'Checks JS heap usage',
      `Heap: ${usedMB}MB / ${limitMB}MB (${pct}%)`,
      'Consider restarting the app to free memory.',
      elapsed(start),
      async () => {
        try {
          const gc = (globalThis as { gc?: () => void }).gc;
          if (typeof gc === 'function') {
            gc();
            return {
              success: true,
              message: 'Triggered garbage collection. Re-run check to verify.',
            };
          }
          return {
            success: false,
            message: 'GC API is not exposed. Restart the app to free memory.',
          };
        } catch {
          return { success: false, message: 'Failed to trigger GC.' };
        }
      }
    );
  }
  return passItem(
    'memory-usage',
    'performance',
    'Memory usage',
    'Checks JS heap usage',
    `Heap: ${usedMB}MB / ${limitMB}MB (${pct}%)`,
    elapsed(start)
  );
}

async function checkPerformanceTiming(): Promise<SelfCheckItem> {
  const start = performance.now();
  const nav = performance.getEntriesByType('navigation')[0] as
    PerformanceNavigationTiming | undefined;
  if (!nav) {
    return skipItem(
      'perf-timing',
      'performance',
      'Navigation timing',
      'Checks page load performance',
      'Navigation timing API unavailable'
    );
  }
  const loadTime = Math.round(nav.loadEventEnd - nav.startTime);
  const domTime = Math.round(nav.domContentLoadedEventEnd - nav.startTime);
  if (loadTime > 5000) {
    return warnItem(
      'perf-timing',
      'performance',
      'Navigation timing',
      'Checks page load performance',
      `Load: ${loadTime}ms | DOM: ${domTime}ms`,
      'Page load is slow; check for heavy initialization.',
      elapsed(start)
    );
  }
  return passItem(
    'perf-timing',
    'performance',
    'Navigation timing',
    'Checks page load performance',
    `Load: ${loadTime}ms | DOM: ${domTime}ms`,
    elapsed(start)
  );
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

export async function runSelfCheck(
  settings: AppSettings,
  onProgress?: (current: number, total: number, item: SelfCheckItem) => void,
  profile: string | null = null
): Promise<SelfCheckReport> {
  const timestamp = new Date().toISOString();
  const checkRunners: Array<() => Promise<SelfCheckItem>> = [
    // System
    () => checkBrowserEnvironment(),
    () => checkNetworkConnectivity(),
    () => checkSettingsPersistence(),
    () => checkErrorBoundary(),
    () => checkConsoleErrors(),
    // Electron
    () => checkElectronApi(),
    () => checkAppVersion(),
    () => checkToolPermissionPolicy(),
    // IPC
    () => checkIpcRoundtrip(),
    // Database
    () => checkDatabase(),
    () => checkDatabaseProjects(),
    // Filesystem
    () => checkFilesystem(),
    // Plugins & Automations
    () => checkPluginRegistry(),
    () => checkAutomationRegistry(),
    // Provider
    () => checkModelProviders(settings, profile),
    // Performance
    () => checkMemoryUsage(),
    () => checkPerformanceTiming(),
    // Security
    () => checkPreloadIntegrity(),
    () => checkContentSecurityPolicy(),
  ];

  const items: SelfCheckItem[] = [];
  for (let index = 0; index < checkRunners.length; index += 1) {
    const item = await checkRunners[index]();
    items.push(item);
    onProgress?.(index + 1, checkRunners.length, item);
  }

  const passed = items.filter((item) => item.status === 'pass').length;
  const failed = items.filter((item) => item.status === 'fail').length;
  const warnings = items.filter((item) => item.status === 'warn').length;
  const skipped = items.filter((item) => item.status === 'skip').length;

  return {
    timestamp,
    items,
    summary: { total: items.length, passed, failed, warnings, skipped },
    ok: failed === 0,
  };
}

export type { SelfCheckCategory, SelfCheckItem, SelfCheckReport, SelfCheckStatus };
