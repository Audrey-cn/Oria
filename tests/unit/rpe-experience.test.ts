import { describe, expect, it } from 'vitest';
import {
  experienceScope,
  learnRecipe,
  recallRecipe,
  synthesizeReuse,
} from '../../electron/modules/rsi/rpe-experience';

const scope = experienceScope('default', '/tmp/oria');
const header = ['test_path', 'runner', 'job'];
const example = (id: string, keys = ['test_path']) =>
  learnRecipe({ scope, header, operationId: id, runId: id, keys, keep: 'first', version: 'v1' })!;
const query = { scope, header, text: '请按上次的规则去重' };
describe('verified work experience', () => {
  it('only recalls deliberate reuse within the same profile, workspace and schema', () => {
    const rows = [example('1')];
    expect(recallRecipe(rows, query)?.recipe?.keys).toEqual(['test_path']);
    for (const override of [
      { scope: experienceScope('other', '/tmp/oria') },
      { scope: experienceScope('default', '/tmp/other') },
      { header: ['test_path'] },
      { text: '去重' },
      { text: '纠正一下，改按 runner 去重' },
    ])
      expect(recallRecipe(rows, { ...query, ...override })).toBeUndefined();
  });
  it('does not resurrect superseded rules, count a replay, or auto-approve a change', () => {
    const a = example('1'),
      b = example('2'),
      c = example('3');
    expect(synthesizeReuse([a, b, b])).toHaveLength(0);
    const proposals = synthesizeReuse([a, b, c]);
    expect(proposals).toHaveLength(1);
    const neutral = {
      ...query,
      text: '请给清单去重',
      approved: proposals.map((p) => ({ ...p, status: 'accepted' as const })),
    };
    expect(recallRecipe([a, b, c], { ...neutral, approved: proposals })).toBeUndefined();
    expect(recallRecipe([a, b, c], neutral)?.recipe?.keys).toEqual(['test_path']);
    const rows = [a, b, c, example('4', ['test_path', 'runner']), a];
    expect(recallRecipe(rows, query)?.recipe?.keys).toEqual(['test_path', 'runner']);
    expect(recallRecipe(rows, neutral)).toBeUndefined();
    expect(synthesizeReuse(rows)).toHaveLength(0);
  });
});

import { realpath, mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  readMatchingHeader,
  verifiedSignal,
  readinessFrom,
  executorSummary,
} from '../../electron/modules/rpe-workflow/experience';

it('requires a matching published and verified Host receipt, rejects input replacement and outside files', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'oria-verified-')));
  try {
    const csv = 'test_path,runner,job\nabc,linux,a\n',
      sha = createHash('sha256').update(csv).digest('hex');
    await writeFile(path.join(root, 'input.csv'), csv);
    const artifact = {
      published: true,
      sha256: sha,
      input_sha256: sha,
      plan_sha256: sha,
      actual_executor: {
        kind: 'builtin',
        executor_id: 'builtin/dedupe',
        code_sha256: sha,
        plan_sha256: sha,
      },
    };
    const payload = {
      status: 'succeeded',
      run_id: 'r1',
      operation_id: 'op',
      artifact,
      draft: {
        capability: 'tabular.deduplicate',
        execution: { input_path: 'input.csv', key_columns: ['runner'] },
      },
      run: {
        run_id: 'r1',
        status: 'succeeded',
        verification: { passed: true, output_sha256: sha, input_sha256: sha, plan_sha256: sha },
      },
    };
    const signal = await verifiedSignal(payload, scope, root);
    expect(signal?.recipe).toMatchObject({ keys: ['runner'] });
    expect(executorSummary(artifact)).toContain(sha.slice(0, 12));
    expect(await verifiedSignal({ ...payload, run_id: 'r2' }, scope, root)).toBeUndefined();
    expect(
      await verifiedSignal(
        { ...payload, artifact: { ...artifact, sha256: 'e'.repeat(64) } },
        scope,
        root
      )
    ).toBeUndefined();
    expect(await readMatchingHeader(root, '给 input.csv 去重')).toEqual(header);
    await symlink(path.join(root, 'input.csv'), path.join(root, 'other.csv'));
    expect(await readMatchingHeader(root, '按以前给 other.csv 去重')).toBeUndefined();
    await writeFile(path.join(root, 'input.csv'), 'other\n');
    expect((await verifiedSignal(payload, scope, root))?.recipe).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it('accepts only contract states from the registered ids', () => {
  expect(
    readinessFrom({
      contracts: ['xlsx.inspect'],
      contract_readiness: {
        'xlsx.inspect': { status: 'unsupported', reason: 'no_adapter' },
        unknown: { status: 'ready' },
      },
    })
  ).toEqual({ 'xlsx.inspect': { status: 'unsupported', reason: 'no_adapter' } });
});

it('suppresses a withdrawn example and does not let old feedback revoke a later correction', async () => {
  const { withdrawExperience } = await import('../../electron/modules/rsi/rpe-experience');
  const first = example('1'),
    next = example('2', ['test_path', 'runner']);
  const feedback = withdrawExperience([first], scope, '1', '1');
  expect(feedback).toBeDefined();
  expect(recallRecipe([first, feedback!], query)).toBeUndefined();
  expect(withdrawExperience([first, next], scope, '1', '1')).toBeUndefined();
  expect(withdrawExperience([first], 'other', '1', '1')).toBeUndefined();
  expect(recallRecipe([first, next, feedback!], query)?.recipe?.keys).toEqual([
    'test_path',
    'runner',
  ]);
  expect(recallRecipe([first], { ...query, text: '按上次去重，不要执行。' })).toBeDefined();
});

it('cools only the failed version, leaving a verified builtin fallback eligible', async () => {
  const { executionFailure } = await import('../../electron/modules/rpe-workflow/experience');
  const digest = 'a'.repeat(64);
  const failure = executionFailure(
    {
      operation_id: 'o',
      run_id: 'r',
      draft: { capability: 'tabular.deduplicate' },
      run: {
        run_id: 'r',
        status: 'succeeded',
        steps: [
          {
            stage: 'candidate_fallback',
            evidence: {
              verification: { passed: false },
              actual_executor: {
                kind: 'candidate',
                executor_id: 'builtin/dedupe',
                candidate_version_id: 'old',
                plan_sha256: digest,
                code_sha256: digest,
              },
              plan_sha256: digest,
            },
          },
        ],
      },
    },
    scope
  );
  expect(failure?.failureKind).toBe('verification-failed');
  expect(failure?.version).toMatch(/^[a-f0-9]{64}$/);
  const a = example('1');
  expect(recallRecipe([{ ...a, version: failure!.version! }, failure!], query)).toBeUndefined();
  expect(recallRecipe([a, failure!], query)).toEqual(a);
  expect(executionFailure({ status: 'interrupted' }, scope)).toBeUndefined();
});
it('requires three recent runs and ignores an explicit new key even after review', () => {
  const a = example('1'),
    b = example('2'),
    c = example('3');
  const old = { ...a, timestamp: new Date(Date.now() - 91 * 86400000).toISOString() };
  expect(synthesizeReuse([old, b, c])).toHaveLength(0);
  const approved = synthesizeReuse([a, b, c]);
  expect(
    recallRecipe([a, b, c], { scope, header, text: '请按 runner 去重', approved })
  ).toBeUndefined();
});
