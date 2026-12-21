import { ipcMain } from 'electron';
import { z } from 'zod';
import { sessionStore } from '../session-store/service';
import { windowRegistryService } from '../window-registry';
import type { OriaCoreInitializationApi } from '../../shared/oria-initialization';

export const INITIALIZATION_CHANNELS = {
  status: 'oria-core-initialization:status',
  initialize: 'oria-core-initialization:initialize',
  cancel: 'oria-core-initialization:cancel',
  setBackupPinned: 'oria-core-initialization:set-backup-pinned',
  startGateway: 'oria-core-initialization:start-gateway',
  /** Main → all registered windows; copy progress broadcast. */
  progress: 'oria-core-initialization:progress',
} as const;
const inputSchema = z
  .object({
    mode: z.enum(['fresh', 'import', 'restore', 'switch']),
    instanceId: z.string().uuid().optional(),
    backupId: z.string().uuid().optional(),
    config: z.boolean().optional(),
    memories: z.boolean().optional(),
    cron: z.boolean().optional(),
    deferred: z.boolean().optional(),
    credentials: z.boolean().optional(),
    extensions: z.boolean().optional(),
    history: z.boolean().optional(),
    reimport: z.boolean().optional(),
  })
  .strict()
  .refine(
    (input) =>
      input.mode !== 'switch' ||
      (!!input.instanceId &&
        Object.keys(input).every((key) => ['mode', 'instanceId'].includes(key)))
  )
  .refine((input) => input.mode === 'switch' || input.instanceId === undefined);
const pinSchema = z
  .object({
    backupId: z.string().uuid(),
    pinned: z.boolean(),
  })
  .strict();

export function registerOriaCoreInitializationIpc(
  api: OriaCoreInitializationApi,
  restart?: () => void
): () => void {
  const requireMain = (event: Electron.IpcMainInvokeEvent) => {
    if (
      event.sender.isDestroyed() ||
      windowRegistryService.getByWebContentsId(event.sender.id)?.type !== 'main'
    ) {
      throw new Error('Main window access required.');
    }
  };
  // 首启门在每个窗口渲染同一 App（src/App.tsx 的 OriaCoreInitializationGate），
  // thread/quick 窗口也必须能读到初始化状态，否则已初始化实例的这些窗口会
  // 因 status 被拒而永远停在首启 UI。status 仅返回元数据（见
  // shared/oria-initialization.ts），对全部注册窗口放开；initialize 仍仅限主窗口。
  const requireRegisteredWindow = (event: Electron.IpcMainInvokeEvent) => {
    if (event.sender.isDestroyed() || !windowRegistryService.getByWebContentsId(event.sender.id)) {
      throw new Error('Window access required.');
    }
  };
  ipcMain.handle(INITIALIZATION_CHANNELS.status, (event, purpose: unknown) => {
    requireRegisteredWindow(event);
    if (purpose !== 'launch') return api.status();
    return api.status('launch').then((status) => {
      if (!status.initialized || status.busy) return status;
      const pending = sessionStore.getSettings()?.onboardingPending;
      return typeof pending === 'boolean' ? { ...status, onboardingPending: pending } : status;
    });
  });
  ipcMain.handle(INITIALIZATION_CHANNELS.initialize, (event, input: unknown) => {
    requireMain(event);
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) throw new Error('Invalid Oria Core initialization selection.');
    return api.initialize(parsed.data).then((result) => {
      if (parsed.data.mode === 'switch' && result.ok && result.restartRequired && restart)
        setImmediate(restart);
      return result;
    });
  });
  ipcMain.handle(INITIALIZATION_CHANNELS.setBackupPinned, (event, input: unknown) => {
    requireMain(event);
    const parsed = pinSchema.safeParse(input);
    if (!parsed.success) throw new Error('Invalid Oria Core backup pin request.');
    return api.setBackupPinned(parsed.data);
  });
  // Cancel is idempotent and main-window only, like initialize. Nothing in
  // progress answers { cancelled: false } instead of failing.
  ipcMain.handle(INITIALIZATION_CHANNELS.cancel, (event) => {
    requireMain(event);
    return api.cancel();
  });
  // start-gateway 无载荷（空调用）；与 initialize 一样仅限主窗口，因为它是
  // 会改变运行时状态的维护操作。
  ipcMain.handle(INITIALIZATION_CHANNELS.startGateway, (event) => {
    requireMain(event);
    return api.startGateway();
  });
  return () => {
    ipcMain.removeHandler(INITIALIZATION_CHANNELS.status);
    ipcMain.removeHandler(INITIALIZATION_CHANNELS.initialize);
    ipcMain.removeHandler(INITIALIZATION_CHANNELS.setBackupPinned);
    ipcMain.removeHandler(INITIALIZATION_CHANNELS.cancel);
    ipcMain.removeHandler(INITIALIZATION_CHANNELS.startGateway);
  };
}
