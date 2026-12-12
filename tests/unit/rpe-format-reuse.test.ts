// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile, readFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, it, expect } from 'vitest';
import {
  workflowContext,
  verifiedSignal,
  readMatchingHeader,
} from '../../electron/modules/rpe-workflow/experience';
import { readRsiRpeSignals, recordRsiRpeSignal } from '../../electron/modules/rsi/rpe-evolve';
import {
  experienceScope,
  synthesizeReuse,
  withdrawExperience,
  learnRecipe,
  recallRecipe,
} from '../../electron/modules/rsi/rpe-experience';

let dir: string;
const scope = experienceScope('default', 'project');
const bytes = '{"privateName":"sensitive","builds":[{"ready":true,"number":4}]}';
const same =
  '{"builds":[{"number":1,"ready":false},{"ready":true,"number":2}],"privateName":"another"}';
const inputHash = createHash('sha256').update(bytes).digest('hex');
const ready = { 'json.normalize': { status: 'ready' as const } };
const raw = '照旧整理 next.json，另存为 out.json';
async function suggest(text = raw, root = scope, allowed = ready) {
  return (await workflowContext(dir, root, dir, text, allowed)).hint;
}
function payload(n: number, style: string) {
  const hash = 'b'.repeat(64);
  return {
    operation_id: 'op' + n,
    status: 'succeeded',
    run_id: 'run' + n,
    artifact: {
      published: true,
      sha256: hash,
      input_sha256: inputHash,
      plan_sha256: hash,
      format: 'json',
      actual_executor: {
        kind: 'builtin',
        executor_id: 'builtin/json-normalize',
        code_sha256: hash,
        plan_sha256: hash,
      },
    },
    draft: {
      capability: 'json.normalize',
      execution: { input_path: 'source.json', output_path: 'delivery.json', style },
    },
    run: {
      run_id: 'run' + n,
      status: 'succeeded',
      verification: {
        passed: true,
        input_sha256: inputHash,
        output_sha256: hash,
        plan_sha256: hash,
        checks: { requested_style: true, raw_tokens_preserved: true },
      },
    },
  };
}
async function record(n: number, style: string) {
  const signal = await verifiedSignal(payload(n, style), scope, dir);
  expect(signal?.recipe).toMatchObject({ style });
  await recordRsiRpeSignal(dir, signal!);
  return signal!;
}
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oria-format-')));
  await writeFile(join(dir, 'source.json'), bytes);
  await writeFile(join(dir, 'next.json'), same);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});
it('recalls only whitespace style for a matching JSON structure and verified scope', async () => {
  await record(1, 'minify');
  expect(JSON.parse((await suggest())!)).toEqual({
    source: 'requested',
    capability: 'json.normalize',
    style: 'minify',
  });
  expect(await suggest('帮我整理 next.json')).toBeUndefined();
  expect(await suggest(raw, experienceScope('other', 'project'))).toBeUndefined();
  expect(await suggest(raw, experienceScope('default', 'other'))).toBeUndefined();
  expect(await suggest(raw, scope, {} as typeof ready)).toBeUndefined();
  for (const text of [
    '按上次的流程，但这次请缩进 next.json',
    '不要照旧整理 next.json',
    '按上次的规则给 next.json 打补丁',
    '像上次一样解释 next.json 的内容',
    '照旧处理 source.json 和 next.json',
    '照旧整理 missing.json，另存为 next.json',
    '按上次整理 next.json 和 table.csv',
  ])
    expect(await suggest(text), text).toBeUndefined();
  expect(await readFile(join(dir, 'rsi-rpe-signals.jsonl'), 'utf8')).not.toMatch(
    /source.json|privateName|sensitive|builds|delivery.json/
  );
});
it('rejects changed nested fields and types, malformed objects, aliases, duplicate keys and out of budget inputs', async () => {
  await record(1, 'pretty');
  await symlink(join(dir, 'next.json'), join(dir, 'alias.json'));
  expect(await suggest('照旧处理 alias.json')).toBeUndefined();
  for (const content of [
    same.replace('number', 'code'),
    same.replaceAll('true', '"true"'),
    same.replace('false', 'null'),
    '{',
    '[]',
    '{}',
    same.replace('{', '{"privateName":0,'),
    same + ' '.repeat(1024 * 1024),
  ]) {
    await writeFile(join(dir, 'next.json'), content);
    expect(await suggest()).toBeUndefined();
  }
});
it('retains corrections only after verification and forgets on withdrawal even if an accepted proposal remains', async () => {
  const first = await record(1, 'pretty');
  await recordRsiRpeSignal(dir, first);
  await record(2, 'minify');
  await record(3, 'minify');
  expect(synthesizeReuse(await readRsiRpeSignals(dir))).toEqual([]);
  expect(JSON.parse((await suggest())!).style).toBe('minify');
  await record(4, 'minify');
  const rows = await readRsiRpeSignals(dir);
  const rules = synthesizeReuse(rows);
  expect(rules).toHaveLength(1);
  expect(rules[0].evidence).toMatchObject({ style: 'minify', samples: 3 });
  expect(await suggest('格式化 next.json')).toBeUndefined();
  const approved = {
    ...rules[0],
    status: 'accepted',
    archiveId: 'd58b5cf9-61ed-49a6-b601-da11c1a08120',
    acceptedAt: new Date().toISOString(),
  };
  await writeFile(join(dir, 'accepted-workflow-rules.json'), JSON.stringify([approved]));
  expect(JSON.parse((await suggest('格式化 next.json'))!)).toEqual({
    source: 'accepted',
    capability: 'json.normalize',
    style: 'minify',
  });
  expect(await suggest('美化 next.json')).toBeUndefined();
  expect(withdrawExperience(rows, scope, 'op1', 'run1')).toBeUndefined();
  await recordRsiRpeSignal(dir, withdrawExperience(rows, scope, 'op4', 'run4')!);
  await recordRsiRpeSignal(dir, first);
  expect(await suggest()).toBeUndefined();
  expect(await suggest('格式化 next.json')).toBeUndefined();
});
it('never turns unverified or mismatched JSON evidence into defaults', async () => {
  const data = payload(1, 'pretty');
  data.run.verification.checks.requested_style = false;
  expect((await verifiedSignal(data, scope, dir))?.recipe).toBeUndefined();
  expect((await verifiedSignal(payload(2, 'other'), scope, dir))?.recipe).toBeUndefined();
  await writeFile(join(dir, 'source.json'), same);
  expect((await verifiedSignal(payload(3, 'minify'), scope, dir))?.recipe).toBeUndefined();
});
it('does not take a CSV destination as the input or inject an old rule over negation or an explicit new key', async () => {
  const header = ['id', 'platform'];
  await writeFile(join(dir, 'old.csv'), 'id,platform\n1,mac\n');
  expect(await readMatchingHeader(dir, '按上次给 missing.csv 去重，存为 old.csv')).toBeUndefined();
  const row = learnRecipe({
    scope,
    header,
    operationId: 'x',
    runId: 'y',
    keys: ['id'],
    keep: 'first',
    version: 'v1',
  })!;
  for (const text of [
    '这次不要照旧去重',
    '与上次不同，按平台区分',
    '照旧去重，去重列为 platform',
    '和上回一样，保留最后一条',
    'do not reuse the previous keys',
  ]) {
    expect(recallRecipe([row], { scope, header, text }), text).toBeUndefined();
  }
});
