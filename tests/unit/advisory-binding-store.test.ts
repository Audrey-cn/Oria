import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { AdvisoryBindingStore } from '../../electron/modules/agent-bridge/advisory/binding-store';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('AdvisoryBindingStore', () => {
  it('persists only bindings and acknowledgements atomically', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'newcc-advisory-store-'));
    tempDirs.push(dir);
    const settingsPath = join(dir, 'advisers.json');
    const store = new AdvisoryBindingStore(settingsPath);

    await store.setBinding('codex', '/opt/bin/codex');
    await store.acknowledge('codex');

    expect(await store.read()).toEqual({
      bindings: { codex: { executablePath: '/opt/bin/codex' } },
      acknowledgements: { codex: true },
    });
    expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toEqual(await store.read());
  });

  it('returns an empty safe shape for missing or invalid storage', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'newcc-advisory-store-'));
    tempDirs.push(dir);
    const settingsPath = join(dir, 'advisers.json');
    const store = new AdvisoryBindingStore(settingsPath);

    expect(await store.read()).toEqual({ bindings: {}, acknowledgements: {} });
    await writeFile(settingsPath, '{invalid', 'utf8');
    expect(await store.read()).toEqual({ bindings: {}, acknowledgements: {} });
  });
});
