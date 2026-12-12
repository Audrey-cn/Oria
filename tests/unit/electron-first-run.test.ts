import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Page } from '@playwright/test';
import { completeOriaCoreFirstRun } from '../electron/oria-core-first-run';

function harness(authority: string) {
  const status = vi.fn().mockResolvedValue({ initialized: true });
  const getStatus = vi.fn();
  vi.stubGlobal('window', {
    electronAPI: {
      oriaCore: { getAuthority: async () => authority, getStatus },
      oriaCoreInitialization: { status },
    },
  });
  const page = { evaluate: (run: () => unknown) => Promise.resolve().then(run) } as unknown as Page;
  return { page, status, getStatus };
}

describe('Electron first-run helper', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('never invokes Core-only IPC for an explicit legacy runtime', async () => {
    const { page, status, getStatus } = harness('legacy-dev');
    await completeOriaCoreFirstRun(page);
    await expect(completeOriaCoreFirstRun(page, { waitReady: true })).rejects.toThrow('legacy-dev');
    expect(status).not.toHaveBeenCalled();
    expect(getStatus).not.toHaveBeenCalled();
  });

  it('reports missing handlers in a real Core runtime', async () => {
    const { page, status } = harness('oriaCore');
    status.mockRejectedValueOnce(
      new Error('No handler registered for oria-core-initialization:status')
    );
    await expect(completeOriaCoreFirstRun(page)).rejects.toThrow('No handler registered');
    await completeOriaCoreFirstRun(page);
    expect(status).toHaveBeenCalledTimes(2);
  });

  it('rejects unknown authority without touching initialization', async () => {
    const { page, status } = harness('unknown');
    await expect(completeOriaCoreFirstRun(page)).rejects.toThrow('authority unavailable');
    expect(status).not.toHaveBeenCalled();
  });
});
