import { vi } from 'vitest';

// Import before lifecycle so boot tests with virtual profiles never reconcile
// real worktrees, prewarm native windows or leave a Dream timer behind.
export const reconcileWorktrees = vi.fn(async () => []);

vi.mock('@electron/modules/worktree/default', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@electron/modules/worktree/default')>()),
  getDefaultManagedWorktreeService: () => ({ reconcile: reconcileWorktrees }),
}));
vi.mock('@electron/modules/companion-window', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@electron/modules/companion-window')>()),
  updateCompanionShortcut: vi.fn(),
}));
vi.mock('@electron/modules/memory/dream-scheduler', () => ({
  startDesktopDreamScheduler: () => ({ refresh: vi.fn(), dispose: vi.fn() }),
}));
