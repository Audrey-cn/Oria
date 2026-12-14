import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
const faults = vi.hoisted(() => ({ directorySync: false }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const file = await actual.open(...args);
      if (faults.directorySync && String(args[0]).endsWith('oria-core-control')) {
        return {
          sync: async () => {
            throw new Error('fsync failed');
          },
          close: () => file.close(),
        };
      }
      return file;
    },
  };
});
import { resolveOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import {
  listOriaCoreInstances,
  loadOriaCoreInstanceSelection,
  selectOriaCoreInstance,
} from '../../electron/modules/oria-engine/instance-selection';
import { OriaCoreInstanceImport } from '../../electron/modules/oria-engine/instance-import';
const options = { paths: { pythonExecutable: 'unused', sourceRoot: 'unused' } };
const roots: string[] = [];
afterEach(async () => {
  faults.directorySync = false;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function fixture(originalDir = 'oria-core') {
  const root = await mkdtemp(path.join(os.tmpdir(), 'newcc-selection-'));
  roots.push(root);
  await mkdir(path.join(root, originalDir));
  const instance = resolveOriaCoreInstance({ userDataPath: root });
  await writeFile(path.join(instance.home, 'latest'), 'preserved');
  const id = randomUUID();
  await mkdir(path.join(root, `oria-core-recovered-${id}`));
  await writeFile(
    path.join(
      root,
      `oria-core-recovered-${id}`,
      originalDir === 'hermes' ? '.newcc-recovery.json' : '.oria-recovery.json'
    ),
    JSON.stringify({ backupId: randomUUID(), createdAt: 1, schema: 32 })
  );
  return { root, instance, id };
}
it.each(['oria-core', 'engine', 'hermes'])(
  'preserves the %s home and switches back after selecting a recovered home',
  async (originalDir) => {
    const { root, instance, id } = await fixture(originalDir);
    expect(instance.home).toBe(path.join(root, originalDir));
    const choices = await listOriaCoreInstances(instance);
    expect(choices).toHaveLength(2);
    const original = choices.find((c) => c.original)!;
    expect(original.active).toBe(true);
    const validate = async (candidate: typeof instance) => {
      expect(candidate.home).toBe(path.join(root, `oria-core-recovered-${id}`));
    };
    await selectOriaCoreInstance(instance, id, validate, options);
    const loaded = await loadOriaCoreInstanceSelection(instance);
    expect(loaded.home).toBe(path.join(root, `oria-core-recovered-${id}`));
    expect(await readFile(path.join(instance.home, 'latest'), 'utf8')).toBe('preserved');
    await selectOriaCoreInstance(loaded, original.id, async () => {}, options);
    expect((await loadOriaCoreInstanceSelection(instance)).home).toBe(instance.home);
  }
);
it('rejects unsafe IDs, linked homes and failed compatibility without changing selection', async () => {
  const { root, instance, id } = await fixture();
  for (const bad of ['../hermes', root, 'not-a-uuid'])
    await expect(selectOriaCoreInstance(instance, bad, async () => {}, options)).rejects.toThrow();
  await expect(
    selectOriaCoreInstance(
      instance,
      id,
      async () => {
        throw new Error('incompatible');
      },
      options
    )
  ).rejects.toThrow('incompatible');
  expect((await loadOriaCoreInstanceSelection(instance)).home).toBe(instance.home);
  const linked = randomUUID();
  await symlink(instance.home, path.join(root, `oria-core-recovered-${linked}`));
  expect((await listOriaCoreInstances(instance)).some((c) => c.id === linked)).toBe(false);
  await expect(selectOriaCoreInstance(instance, linked, async () => {}, options)).rejects.toThrow();
});
it('uses the maintenance lock and rejects a corrupt selection record', async () => {
  const { instance, id } = await fixture();
  const release = await new OriaCoreInstanceImport(instance, options).lock();
  try {
    await expect(
      selectOriaCoreInstance(instance, id, async () => {}, options)
    ).rejects.toMatchObject({ code: 'INSTANCE_BUSY' });
  } finally {
    await release();
  }
  await writeFile(path.join(instance.controlDir, 'active-instance.json'), '{broken');
  await expect(loadOriaCoreInstanceSelection(instance)).rejects.toThrow();
});

it('permits the selected recovered home rename gap only when maintenance recovery is pending', async () => {
  const { root, instance, id } = await fixture();
  await selectOriaCoreInstance(instance, id, async () => {}, options);
  const selected = path.join(root, `oria-core-recovered-${id}`);
  await rm(selected, { recursive: true });
  await expect(loadOriaCoreInstanceSelection(instance)).rejects.toThrow();
  await writeFile(path.join(instance.controlDir, 'upgrade-journal.json'), '{}');
  expect((await loadOriaCoreInstanceSelection(instance)).home).toBe(selected);
});

it('rejects an unfinished restored directory without its completion record', async () => {
  const { root, instance, id } = await fixture();
  await rm(path.join(root, `oria-core-recovered-${id}`, '.oria-recovery.json'));
  expect((await listOriaCoreInstances(instance)).some((i) => i.id === id)).toBe(false);
  await expect(selectOriaCoreInstance(instance, id, async () => {}, options)).rejects.toThrow();
});

it('reports the committed selection even when post-rename directory sync fails', async () => {
  const { instance, id } = await fixture();
  faults.directorySync = true;
  await expect(
    selectOriaCoreInstance(instance, id, async () => {}, options)
  ).resolves.toBeUndefined();
  expect((await loadOriaCoreInstanceSelection(instance)).home).toContain(id);
});
