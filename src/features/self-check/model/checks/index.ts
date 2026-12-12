import type { AppSettings } from '../../../../types';
import type { SelfCheckItem } from '../types';

export {
  checkBrowserEnvironment,
  checkNetworkConnectivity,
  checkSettingsPersistence,
  checkErrorBoundary,
  checkConsoleErrors,
} from './system';

export {
  checkElectronApi,
  checkAppVersion,
  checkToolPermissionPolicy,
  checkPluginRegistry,
  checkAutomationRegistry,
} from './electron';

export { checkIpcRoundtrip } from './ipc';

export { checkDatabase, checkDatabaseProjects } from './database';

export { checkFilesystem } from './filesystem';

export { checkModelProviders } from './provider';

export { checkPreloadIntegrity, checkContentSecurityPolicy } from './security';

export { checkMemoryUsage, checkPerformanceTiming } from './performance';

export { checkMcpHealth } from './mcp';

import {
  checkBrowserEnvironment,
  checkNetworkConnectivity,
  checkSettingsPersistence,
  checkErrorBoundary,
  checkConsoleErrors,
} from './system';
import {
  checkElectronApi,
  checkAppVersion,
  checkToolPermissionPolicy,
  checkPluginRegistry,
  checkAutomationRegistry,
} from './electron';
import { checkIpcRoundtrip } from './ipc';
import { checkDatabase, checkDatabaseProjects } from './database';
import { checkFilesystem } from './filesystem';
import { checkModelProviders } from './provider';
import { checkPreloadIntegrity, checkContentSecurityPolicy } from './security';
import { checkMemoryUsage, checkPerformanceTiming } from './performance';
import { checkMcpHealth } from './mcp';

export const checkRunnerMap: Record<string, (settings: AppSettings) => Promise<SelfCheckItem>> = {
  'env-browser': () => checkBrowserEnvironment(),
  'env-network': () => checkNetworkConnectivity(),
  'settings-persistence': () => checkSettingsPersistence(),
  'error-boundary': () => checkErrorBoundary(),
  'console-errors': () => checkConsoleErrors(),
  'electron-api': () => checkElectronApi(),
  'electron-version': () => checkAppVersion(),
  'tool-policy': () => checkToolPermissionPolicy(),
  'ipc-ping': () => checkIpcRoundtrip(),
  'database-sessions': () => checkDatabase(),
  'database-projects': () => checkDatabaseProjects(),
  'filesystem-api': () => checkFilesystem(),
  'plugin-registry': () => checkPluginRegistry(),
  'automation-registry': () => checkAutomationRegistry(),
  'provider-config': (s) => checkModelProviders(s),
  'memory-usage': () => checkMemoryUsage(),
  'perf-timing': () => checkPerformanceTiming(),
  'preload-integrity': () => checkPreloadIntegrity(),
  'csp-header': () => checkContentSecurityPolicy(),
  'mcp-health': () => checkMcpHealth(),
};
