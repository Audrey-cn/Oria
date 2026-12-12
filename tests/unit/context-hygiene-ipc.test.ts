import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcRenderer } from 'electron';
import { createContextEngineApi } from '../../electron/preload-api/context-engine';
import { registerContextEngineIpc } from '../../electron/modules/context-engine/ipc';
import type { ContextHygieneAssetRecord } from '../../electron/modules/context-engine/hygiene-types';

const electron = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
}));
vi.mock('electron', () => ({
  app: { getPath: () => electron.userData },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      electron.handlers.set(channel, handler),
  },
}));
// Existing compaction owns the database and is outside these new IPC contracts.
vi.mock('../../electron/modules/context-engine/service', () => ({ contextEngineService: {} }));

const inventory: ContextHygieneAssetRecord[] = [
  {
    id: 'demo',
    name: 'Demo',
    kind: 'skill',
    tier: 'active',
    summary: 'Useful helper',
    estimatedTokens: 25_600,
    useCount: 0,
    lastUsedAt: null,
    confidence: 'low',
  },
];
let root: string;
beforeEach(() => {
  // The main singleton lives for the whole process; keep its base directory stable across cases.
  if (!electron.userData) electron.userData = fs.mkdtempSync(join(tmpdir(), 'newcc-hygiene-ipc-'));
  root = electron.userData;
  fs.mkdirSync(root, { recursive: true });
  electron.handlers.clear();
  registerContextEngineIpc();
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const api = createContextEngineApi({
  invoke: async (channel: string, ...args: unknown[]) => {
    const handler = electron.handlers.get(channel);
    if (!handler) throw new Error(`Missing IPC handler: ${channel}`);
    return handler({}, ...args);
  },
} as IpcRenderer);

describe('context hygiene preload/main contract', () => {
  it('returns persisted plan transitions and reminder preferences through the public API', async () => {
    expect(
      await api.getHygieneSummary({ assets: inventory, reminderEnabled: false })
    ).toMatchObject({
      ok: true,
      result: { totalLoaded: 1, reminderDue: false, tokenSharePercent: 20 },
    });
    expect(
      await api.applyHygienePlan({
        assets: inventory,
        actions: [{ assetId: 'demo', kind: 'skill', targetTier: 'cooling' }],
      })
    ).toMatchObject({ ok: true, result: { appliedCount: 1, activeCount: 0, coolingCount: 1 } });
    expect(await api.getHygieneSummary({ assets: inventory })).toMatchObject({
      ok: true,
      result: { totalLoaded: 0, estimatedPromptTokens: 15, coolingIndexCount: 1 },
    });
    expect(await api.getCoolingPool()).toEqual({
      ok: true,
      result: [{ id: 'demo', name: 'Demo', kind: 'skill', summary: 'Useful helper' }],
    });
    expect(JSON.parse(fs.readFileSync(join(root, 'cooling-pool-index.json'), 'utf8'))).toEqual([
      { id: 'demo', name: 'Demo', kind: 'skill', summary: 'Useful helper' },
    ]);
  });

  it('returns typed validation errors without partially applying untrusted requests', async () => {
    expect(await api.getHygieneSummary(undefined as never)).toMatchObject({
      ok: false,
      error: expect.any(String),
    });
    expect(
      await api.applyHygienePlan({
        assets: inventory,
        actions: [
          { assetId: 'demo', kind: 'skill', targetTier: 'cooling' },
          { assetId: 'missing', kind: 'skill', targetTier: 'archived' },
        ],
      })
    ).toMatchObject({ ok: false, error: expect.stringContaining('Unknown context asset') });
    expect(fs.existsSync(join(root, 'context-hygiene-pool.json'))).toBe(false);
  });
});
