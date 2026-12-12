import type { SelfCheckItem } from '../types';
import { passItem, failItem, warnItem, skipItem, getElectronApi, elapsed } from '../check-utils';

export async function checkElectronApi(): Promise<SelfCheckItem> {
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

export async function checkAppVersion(): Promise<SelfCheckItem> {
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

export async function checkToolPermissionPolicy(): Promise<SelfCheckItem> {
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

export async function checkPluginRegistry(): Promise<SelfCheckItem> {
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
      elapsed(start)
    );
  }
}

export async function checkAutomationRegistry(): Promise<SelfCheckItem> {
  const start = performance.now();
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
      elapsed(start)
    );
  }
}
