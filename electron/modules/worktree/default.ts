import path from 'node:path';
import { app } from 'electron';
import { sessionStore } from '../session-store/service';
import { ManagedWorktreeService } from './service';

let service: ManagedWorktreeService | undefined;
let managedRoot: string | undefined;

function readWorktreeSettings(): Record<string, unknown> {
  try {
    const settings: unknown = sessionStore.getSettings();
    return settings !== null && typeof settings === 'object' && !Array.isArray(settings)
      ? (settings as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function getDefaultManagedWorktreeBranchPrefix(): string | undefined {
  const prefix = readWorktreeSettings().gitBranchPrefix;
  return typeof prefix === 'string' ? prefix : undefined;
}

export function resolveDefaultWorktreeRoot(
  userDataPath: string,
  platform: NodeJS.Platform = process.platform,
  localAppData?: string
): string {
  if (platform !== 'win32') return path.posix.join(userDataPath, 'managed-worktrees');
  const localRoot = localAppData?.trim();
  return localRoot ? path.win32.join(localRoot, 'Oria', 'wt') : path.win32.join(userDataPath, 'wt');
}

export function getDefaultManagedWorktreeRoot(): string {
  if (managedRoot) return managedRoot;
  const storedRoot = readWorktreeSettings().worktreeRoot;
  const configuredRoot = typeof storedRoot === 'string' ? storedRoot.trim() : '';
  // Pin the root for this process so the cached service, journals and workspace
  // authority cannot diverge after a settings edit. Root changes apply on restart.
  managedRoot =
    configuredRoot && path.isAbsolute(configuredRoot) && !/[\0\r\n]/.test(configuredRoot)
      ? path.resolve(configuredRoot)
      : resolveDefaultWorktreeRoot(
          app.getPath('userData'),
          process.platform,
          process.env.LOCALAPPDATA
        );
  return managedRoot;
}

export function getDefaultManagedWorktreeService(): ManagedWorktreeService {
  if (service) return service;
  service = new ManagedWorktreeService({
    managedRoot: getDefaultManagedWorktreeRoot(),
  });
  return service;
}

export function resetDefaultManagedWorktreeServiceForTests(): void {
  service = undefined;
  managedRoot = undefined;
}
