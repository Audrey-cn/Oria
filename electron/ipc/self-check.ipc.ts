import { ipcMain, app } from 'electron';
import { agentBridgeService } from '../modules/agent-bridge/service';
import { modelSettingsService } from '../modules/model-settings';
import { databaseService } from '../services/database';
import { wrapIpcHandler } from './ipc-logger';

export interface SelfCheckResult {
  id: string;
  category: string;
  status: 'ok' | 'warn' | 'error';
  message: string;
  detail?: unknown;
  durationMs: number;
}

async function runCheck(
  id: string,
  category: string,
  fn: () => Promise<{ status: 'ok' | 'warn' | 'error'; message: string; detail?: unknown }>
): Promise<SelfCheckResult> {
  const start = Date.now();
  try {
    const result = await fn();
    return { id, category, ...result, durationMs: Date.now() - start };
  } catch (err: unknown) {
    return {
      id,
      category,
      status: 'error',
      message: err instanceof Error ? err.message : String(err),
      detail: err instanceof Error ? { stack: err.stack } : undefined,
      durationMs: Date.now() - start,
    };
  }
}

export function registerSelfCheckIpc(): void {
  ipcMain.handle(
    'self-check:run-server-side',
    wrapIpcHandler('self-check:run-server-side', async () => {
      const checks = await Promise.all([
        runCheck('kernel-health', 'agent', async () => {
          const diagnostics = await agentBridgeService.getKernelDiagnostics();
          const hasActiveKernel = !!diagnostics.activeKernelId;
          return {
            status: hasActiveKernel ? 'ok' : 'warn',
            message: hasActiveKernel
              ? `Active kernel: ${diagnostics.activeKernelId}`
              : 'No active kernel',
            detail: diagnostics,
          };
        }),

        runCheck('provider-connectivity', 'settings', async () => {
          const settings = await modelSettingsService.get();
          const providerCount = Object.keys(settings.providers ?? {}).length;
          return {
            status: providerCount > 0 ? 'ok' : 'warn',
            message: `${providerCount} provider(s) configured`,
            detail: { providerCount },
          };
        }),

        runCheck('database-integrity', 'database', async () => {
          // Probe DB responsiveness; '__probe' is intentionally non-existent
          await databaseService.getSessionById('__probe');
          return {
            status: 'ok',
            message: 'Database is responsive',
          };
        }),

        runCheck('main-process-memory', 'system', async () => {
          const mem = process.memoryUsage();
          const uptime = process.uptime();
          return {
            status: 'ok',
            message: `RSS: ${(mem.rss / 1024 / 1024).toFixed(1)} MB, uptime: ${Math.floor(uptime)}s`,
            detail: {
              rss: mem.rss,
              heapTotal: mem.heapTotal,
              heapUsed: mem.heapUsed,
              external: mem.external,
              uptime,
            },
          };
        }),

        runCheck('disk-space', 'system', async () => {
          const fs = await import('fs');
          const userDataPath = app.getPath('userData');

          // fs.statfs is available in Node >= 18
          if (typeof fs.statfs === 'function') {
            return new Promise<{
              status: 'ok' | 'warn' | 'error';
              message: string;
              detail?: unknown;
            }>((resolve) => {
              fs.statfs(userDataPath, (err, stats) => {
                if (err) {
                  resolve({
                    status: 'error',
                    message: `Failed to stat disk: ${err.message}`,
                    detail: { path: userDataPath },
                  });
                  return;
                }
                const freeBytes = stats.bsize * stats.bfree;
                const totalBytes = stats.bsize * stats.blocks;
                const freeGB = (freeBytes / 1024 / 1024 / 1024).toFixed(2);
                const totalGB = (totalBytes / 1024 / 1024 / 1024).toFixed(2);
                resolve({
                  status: freeBytes < 500 * 1024 * 1024 ? 'warn' : 'ok',
                  message: `Free: ${freeGB} GB / ${totalGB} GB`,
                  detail: { freeBytes, totalBytes, path: userDataPath },
                });
              });
            });
          }

          // Fallback: statSync on userData directory
          const stat = fs.statSync(userDataPath);
          return {
            status: 'ok',
            message: `userData path accessible (${stat.isDirectory() ? 'directory' : 'file'})`,
            detail: { path: userDataPath },
          };
        }),
      ]);

      return checks;
    })
  );
}
