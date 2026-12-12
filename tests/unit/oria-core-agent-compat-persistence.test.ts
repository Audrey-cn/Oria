import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/newcc-compat-unused' }, ipcMain: {} }));
import { buildAgentEvaluatorModelCompatHandler } from '../../electron/modules/oria-engine/agentCompatBridge';

it('keeps evaluator JSON readable while selections are being saved', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'newcc-evaluator-concurrent-'));
  try {
    const file = path.join(dir, 'evaluator.json');
    const writer = buildAgentEvaluatorModelCompatHandler(file);
    const reader = buildAgentEvaluatorModelCompatHandler(file);
    await writer.set('previous');
    const saving = (async () => {
      for (let index = 0; index < 40; index += 1) {
        await writer.set(`model-${index}-${'x'.repeat(128_000)}`);
      }
    })();
    const reading = (async () => {
      for (let index = 0; index < 120; index += 1) {
        expect((await reader.get()).modelId).toMatch(/^(previous|model-)/);
      }
    })();
    const results = await Promise.allSettled([saving, reading]);
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('reads the previous evaluator selection and gives later canonical writes precedence', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'oria-evaluator-migration-'));
  try {
    const previous = { providerId: 'local', modelId: 'existing', updatedAt: '2026-12-05' };
    await writeFile(path.join(dir, 'hermes-evaluator-model.json'), JSON.stringify(previous));
    const handler = buildAgentEvaluatorModelCompatHandler(
      path.join(dir, 'oria-core-evaluator-model.json')
    );
    await expect(handler.get()).resolves.toMatchObject(previous);
    await handler.set({ providerId: 'local', modelId: 'changed' });
    await expect(handler.get()).resolves.toMatchObject({ modelId: 'changed' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
