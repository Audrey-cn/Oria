import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rpeLearningEnabled } from '../../electron/modules/rpe-workflow/learning-policy';
import {
  listRsiProposals,
  refreshDreamRsiProposals,
} from '../../electron/modules/rsi/dream-evolve';
import { readRsiRpeSignals, recordRsiRpeSignal } from '../../electron/modules/rsi/rpe-evolve';
import { recordRsiRoutineSignal } from '../../electron/modules/rsi/routine-evolve';
import { createRpeWorkflowService } from '../../electron/modules/rpe-workflow/service';
import { getRpeWorkflowService } from '../../electron/modules/rpe-workflow/default-service';

const getPath = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ app: { getPath, getAppPath: getPath, isPackaged: false } }));
vi.mock('../../electron/modules/rpe-workflow/service', () => ({
  createRpeWorkflowService: vi.fn(),
}));
vi.mock('../../electron/modules/rpe-workflow/runner', () => ({ createRpeHostCliRunner: vi.fn() }));
vi.mock('../../electron/modules/window-registry', () => ({ windowRegistryService: {} }));
vi.mock('../../electron/modules/proposal-ledger/production', () => ({
  createProductionProposalLedgerService: vi.fn(),
}));

let userData: string;
let home: string;
const memory = (enabled: boolean) => 'memory:\n  memory_enabled: ' + enabled;
const configure = (dir: string, yaml: string) => writeFile(join(dir, 'config.yaml'), yaml);
const setting = (enabled: boolean) =>
  writeFile(join(userData, 'store.json'), JSON.stringify({ settings: { memoryEnabled: enabled } }));

beforeEach(async () => {
  userData = await mkdtemp(join(tmpdir(), 'oria-rpe-policy-'));
  home = join(userData, 'oria-core');
  await mkdir(home);
  getPath.mockReturnValue(userData);
  vi.stubEnv('ORIA_ENGINE_HOME', '');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(userData, { recursive: true, force: true });
});

describe('RPE optional experience policy', () => {
  it('uses the task profile for production vault access and failed verification writes', async () => {
    vi.stubEnv('NEW_CC_RPE_SOURCE_ROOT', '');
    getRpeWorkflowService();
    const [{ experienceVault, onVerification }] = vi.mocked(createRpeWorkflowService).mock.calls[0];
    const named = join(home, 'profiles', 'research');
    await mkdir(named, { recursive: true });
    await configure(named, memory(false));
    const vault = join(userData, 'memory-vault');
    const failure = {
      scope: 'a'.repeat(64),
      timestamp: new Date().toISOString(),
      succeeded: false,
      failureKind: 'conflict',
      toolCategory: 'tabular',
    } as const;
    expect(await experienceVault!('default')).toBe(vault);
    expect(await experienceVault!('research')).toBeNull();
    expect(await experienceVault!()).toBeNull();
    await onVerification!(failure, 'research');
    await onVerification!(failure);
    expect(await readRsiRpeSignals(vault)).toEqual([]);
    await configure(named, memory(true));
    await onVerification!(failure, 'research');
    await setting(false);
    await onVerification!(failure, 'research');
    expect(await readRsiRpeSignals(vault)).toEqual([{ ...failure, toolCategory: 'spreadsheet' }]);
  });

  it('checks desktop and Core opt-outs on each request, including profile overrides', async () => {
    const named = join(home, 'profiles', 'research');
    await mkdir(named, { recursive: true });
    expect(await rpeLearningEnabled('default')).toBe(true);
    await configure(named, memory(false));
    expect(await rpeLearningEnabled('default')).toBe(true);
    expect(await rpeLearningEnabled('research')).toBe(false);
    expect(await rpeLearningEnabled()).toBe(false);
    await configure(named, memory(true));
    await configure(home, memory(false));
    expect(await rpeLearningEnabled('research')).toBe(false);
    await configure(home, memory(true));
    await setting(false);
    expect(await rpeLearningEnabled('research')).toBe(false);
    await setting(true);
    expect(await rpeLearningEnabled('research')).toBe(true);
    expect(await rpeLearningEnabled()).toBe(true);
  });

  it('uses the selected recovery instance, and refuses a damaged selection', async () => {
    const id = randomUUID();
    const recovered = join(userData, 'oria-core-recovered-' + id);
    const control = join(userData, 'oria-core-control');
    await Promise.all([mkdir(recovered), mkdir(control)]);
    const selection = join(control, 'active-instance.json');
    await configure(recovered, memory(false));
    await writeFile(selection, JSON.stringify({ formatVersion: 1, id }));
    expect(await rpeLearningEnabled('default')).toBe(false);
    await configure(recovered, 'model: {}');
    await configure(home, memory(false));
    expect(await rpeLearningEnabled('default')).toBe(true);
    await writeFile(selection, '{');
    expect(await rpeLearningEnabled('default')).toBe(false);
  });

  it('fails closed for corrupt stores, ambiguous memory values and unsafe or missing profiles', async () => {
    for (const profile of ['../outside', '', 'missing', '/tmp']) {
      expect(await rpeLearningEnabled(profile)).toBe(false);
    }
    await mkdir(join(home, 'profiles'));
    await symlink(userData, join(home, 'profiles', 'alias'), 'dir');
    expect(await rpeLearningEnabled('alias')).toBe(false);
    expect(await rpeLearningEnabled()).toBe(false);
    for (const yaml of [
      'memory: [',
      'memory: false',
      'memory: {memory_enabled: "false"}',
      'memory: {memory_enabled: no}',
      'defaults: &d {memory_enabled: false}\nmemory: {<<: *d}',
    ]) {
      await configure(home, yaml);
      expect(await rpeLearningEnabled('default')).toBe(false);
    }
    await configure(home, memory(true));
    for (const raw of ['{', '{}', '{"settings":{"memoryEnabled":"false"}}']) {
      await writeFile(join(userData, 'store.json'), raw);
      expect(await rpeLearningEnabled('default')).toBe(false);
    }
    await setting(true);
    await rm(join(home, 'config.yaml'));
    await symlink(join(userData, 'store.json'), join(home, 'config.yaml'));
    expect(await rpeLearningEnabled('default')).toBe(false);
  });

  it('skips shared RPE reads and preserves pending rules while routine analysis continues', async () => {
    const vault = join(userData, 'vault');
    const refresh = () => refreshDreamRsiProposals(vault, { noteCount: 0, tokenEstimate: 0 });
    const timestamp = new Date().toISOString();
    const record = (scope: string) =>
      recordRsiRpeSignal(vault, {
        toolCategory: 'file',
        failureKind: 'conflict',
        succeeded: false,
        timestamp,
        scope,
      });
    for (let i = 0; i < 3; i++) await record('a'.repeat(64));
    await setting(false);
    await refresh();
    expect(await listRsiProposals(vault)).toEqual([]);
    await setting(true);
    await refresh();
    const [pending] = await listRsiProposals(vault);
    expect(pending).toMatchObject({ kind: 'workflow-rule', evidence: { samples: 3 } });
    await configure(home, memory(false));
    await record('a'.repeat(64));
    for (let i = 0; i < 3; i++) await record('b'.repeat(64));
    for (let i = 0; i < 5; i++)
      await recordRsiRoutineSignal(vault, {
        routineId: 'routine',
        durationMs: 1,
        succeeded: false,
        userAdopted: false,
        timestamp,
      });
    await refresh();
    expect(await listRsiProposals(vault)).toEqual([
      pending,
      expect.objectContaining({ kind: 'routine-tune' }),
    ]);
    const rows = join(vault, 'rsi-rpe-signals.jsonl');
    await rm(rows);
    await mkdir(rows);
    await expect(refresh()).resolves.toBeUndefined();
    expect((await listRsiProposals(vault))[0]).toEqual(pending);
  });
});
