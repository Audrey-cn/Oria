// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rename, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RpeComponentManager } from '../../electron/modules/rpe-workflow/component-manager';
import { createRpeWorkflowStore } from '../../electron/modules/rpe-workflow/store';
import { createRpeWorkflowService } from '../../electron/modules/rpe-workflow/service';

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, rename: vi.fn(fs.rename), unlink: vi.fn(fs.unlink) };
});
vi.mock('../../electron/modules/rpe-workflow/component-sandbox', () => ({
  checkGeneration: async () => undefined,
  snapshotRpeDatabase: async () => 'empty',
  prepareLedger: async (_python: string, _source: null, target: string) => {
    writeFileSync(target, 'new ledger');
  },
}));

let root: string, desktop: string, legacy: string, index: string, dbPath: string;
const key = 'd6747998-b8e6-4772-8ffa-e6686098c199';
function save(file: string, enabled: boolean) {
  createRpeWorkflowStore(file).save({
    version: 1,
    owners: [{ key, identity: 'main', enabled }],
    links: [],
  });
}
function launch(confirm = vi.fn(async () => false)) {
  const activate = vi.fn();
  const manager = new RpeComponentManager({
    dbPath,
    basePython: 'python',
    development: false,
    changed: vi.fn(),
    activate,
    confirm,
    chooseFile: async () => null,
  });
  const runHostCommand = vi.fn(async () => ({
    schema_version: 'rpe.host/v1',
    version: '2.5.0',
    methods: ['start', 'show', 'confirm', 'execute', 'cancel', 'reconcile'],
    automatic_confirmation: false,
    automatic_execution: false,
    trusted_confirmation_required: true,
  }));
  const service = createRpeWorkflowService({
    runner: { runHostCommand },
    dbPath,
    statePath: index,
    indexReady: manager.indexReady(),
    resolveOwnerIdentity: () => 'main',
    bundledOriaCoreVersion: 'test',
    buildMcpConfig: vi.fn(),
  });
  return { manager, service, runHostCommand, confirm, activate };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'oria-migration-'));
  desktop = join(root, 'desktop-v1');
  legacy = join(root, 'state.json');
  index = join(root, 'state-v1.json');
  dbPath = join(root, 'host.sqlite');
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it('does not publish an index or opt in before a successful directory commit', async () => {
  save(legacy, true);
  vi.mocked(rename).mockRejectedValueOnce(Object.assign(new Error('EIO'), { code: 'EIO' }));
  const { service, manager, activate, runHostCommand } = launch();
  const switching = service.setEnabled(1, true);
  expect(existsSync(index)).toBe(false);
  await expect(switching).rejects.toThrow('review-required');
  expect(await manager.dispatch({ type: 'state' })).toMatchObject({ problem: 'review-required' });
  expect(await service.getStatus(1)).toMatchObject({ enabled: false, available: false });
  expect(runHostCommand).not.toHaveBeenCalled();
  expect(activate).not.toHaveBeenCalled();
  expect(existsSync(desktop)).toBe(false);
  expect(existsSync(index)).toBe(false);
  save(legacy, false);
  for (let retry = 0; retry < 2; retry++) {
    expect(await launch().service.getStatus(1)).toMatchObject({ enabled: false, available: true });
    expect(readFileSync(index)).toEqual(readFileSync(legacy));
  }
});

it('preserves conflicting Beta.15 orphan indexes and rejects all access even after restart', async () => {
  save(legacy, false);
  save(index, true);
  const before = [readFileSync(index), readFileSync(legacy)];
  for (let retry = 0; retry < 2; retry++) {
    const { service, runHostCommand, activate } = launch();
    await expect(service.listTasks(1)).rejects.toThrow('review-required');
    expect(await service.getStatus(1)).toMatchObject({ enabled: false, available: false });
    await expect(service.setEnabled(1, true)).rejects.toThrow('review-required');
    await expect(
      service.startTask(1, { sessionId: 'test', workspace: root, raw: 'test' })
    ).rejects.toThrow('review-required');
    expect(await service.getMcpServerConfig(1, 'test', root)).toBeNull();
    expect(runHostCommand).not.toHaveBeenCalled();
    expect(activate).not.toHaveBeenCalled();
    expect([readFileSync(index), readFileSync(legacy)]).toEqual(before);
    expect(existsSync(desktop)).toBe(false);
  }
});

it('finishes the interrupted seed link without replacing a separately written index', async () => {
  save(legacy, false);
  vi.mocked(unlink).mockRejectedValueOnce(new Error('interrupted'));
  expect(await launch().manager.indexReady()).toBe(false);
  const seed = join(desktop, 'initial-index.json');
  expect(existsSync(seed)).toBe(true);
  expect(await launch().service.getStatus(1)).toMatchObject({ enabled: false, available: true });
  expect(existsSync(seed)).toBe(false);
});

it('retains the staged choice and pauses if the older preference changes during commit', async () => {
  save(legacy, true);
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(rename).mockImplementationOnce(async (from, to) => {
    await fs.rename(from, to);
    save(legacy, false);
  });
  for (let retry = 0; retry < 2; retry++) {
    const { service, confirm } = launch(vi.fn(async () => true));
    expect(await service.getStatus(1)).toMatchObject({ enabled: false, available: false });
    expect(confirm).not.toHaveBeenCalled();
    expect(existsSync(index)).toBe(false);
    expect(createRpeWorkflowStore(legacy).load().owners[0].enabled).toBe(false);
    expect(
      createRpeWorkflowStore(join(desktop, 'initial-index.json')).load().owners[0].enabled
    ).toBe(true);
  }
});

it('requires consent to reopen completed newer records after a legacy index-only change', async () => {
  save(legacy, true);
  save(index, true);
  expect(await launch().manager.indexReady()).toBe(true);
  writeFileSync(join(desktop, 'host.sqlite'), 'newer receipts');
  save(legacy, false);
  const denied = launch();
  expect(await denied.service.getStatus(1)).toMatchObject({ enabled: false, available: false });
  expect(denied.confirm).toHaveBeenCalledWith(expect.anything(), 'resume');
  expect(await launch(vi.fn(async () => true)).service.getStatus(1)).toMatchObject({
    enabled: true,
    available: true,
  });
  expect(await launch().manager.indexReady()).toBe(true);
  expect(createRpeWorkflowStore(legacy).load().owners[0].enabled).toBe(false);
  expect(readFileSync(join(desktop, 'host.sqlite'), 'utf8')).toBe('newer receipts');
});

it('waits for the committed index before saving the first explicit owner preference', async () => {
  save(legacy, false);
  const { service } = launch();
  expect(await service.setEnabled(1, true)).toMatchObject({ enabled: true, available: true });
  expect(createRpeWorkflowStore(index).load().owners).toEqual([
    { key, identity: 'main', enabled: true },
  ]);
  expect(createRpeWorkflowStore(legacy).load().owners[0].enabled).toBe(false);
});

it('accepts a first-launch preference without an older database or parent links', async () => {
  save(index, false);
  expect(await launch().service.getStatus(1)).toMatchObject({ enabled: false, available: true });
});
