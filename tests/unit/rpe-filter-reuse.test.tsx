import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { verifiedSignal, workflowContext } from '../../electron/modules/rpe-workflow/experience';
import { readRsiRpeSignals, recordRsiRpeSignal } from '../../electron/modules/rsi/rpe-evolve';
import {
  activeRecipeIds,
  experienceScope,
  fingerprint,
  learnRecipe,
  missingReuseChoice,
  recipeSchema,
  synthesizeReuse,
  withdrawExperience,
} from '../../electron/modules/rsi/rpe-experience';
import { rpeReuseProposalSchema } from '../../electron/shared/rsi';
import { RsiEvolutionPanel } from '../../src/widgets/memory-starmap/RsiEvolutionPanel';

let dir: string;
const scope = experienceScope('default', 'project');
const header = ['id', 'runner', 'job'];
const csv = 'id,runner,job\n001,private-old,private-row\n002,other,some-job\n';
const sha = createHash('sha256').update(csv).digest('hex');
const digest = 'd'.repeat(64);
const ready = {
  'tabular.filter': { status: 'ready' as const },
  'tabular.deduplicate': { status: 'ready' as const },
  'json.normalize': { status: 'ready' as const },
};
const raw = '按上次的筛选列筛选 next.csv，只保留值为 windows-latest 的行，另存为 out.csv';
const neutral = '筛选 next.csv，只保留值等于 windows-latest 的行';
const hint = {
  source: 'requested',
  capability: 'tabular.filter',
  column: 'runner',
  operator: 'equals',
};
const recipe = { schema: fingerprint(header), column: 'runner', operator: 'equals' };
const rows = () => readRsiRpeSignals(dir);

function receipt(n: number, column = 'runner', operator = 'equals') {
  const run_id = 'run' + n;
  return {
    status: 'succeeded',
    operation_id: 'op' + n,
    run_id,
    draft: {
      capability: 'tabular.filter',
      execution: {
        input_path: 'source.csv',
        output_path: 'delivery.csv',
        column,
        operator,
        ...(operator === 'in'
          ? { values: ['private-old'] }
          : operator === 'not_empty'
            ? {}
            : { value: 'private-old' }),
      },
    },
    artifact: {
      format: 'csv',
      published: true,
      input_sha256: sha,
      sha256: digest,
      plan_sha256: digest,
      actual_executor: {
        kind: 'builtin',
        executor_id: 'builtin/tabular-filter',
        plan_sha256: digest,
        code_sha256: digest,
      },
    },
    run: {
      run_id,
      status: 'succeeded',
      verification: {
        passed: true,
        output_sha256: digest,
        input_sha256: sha,
        plan_sha256: digest,
        checks: {
          header_preserved: true,
          rows_match_predicate_and_order: true,
          leading_zeros_preserved: true,
        },
      },
    },
  };
}
async function record(n: number, column?: string, operator?: string) {
  const event = await verifiedSignal(receipt(n, column, operator), scope, dir);
  expect(event).toBeDefined();
  await recordRsiRpeSignal(dir, event!);
  return event!;
}
async function suggest(text = raw, owner = scope, enabled: Partial<typeof ready> = ready) {
  const context = await workflowContext(dir, owner, dir, text, enabled);
  return context.hint && JSON.parse(context.hint);
}
async function approve() {
  for (const n of [1, 2, 3]) await record(n);
  const [proposal] = synthesizeReuse(await rows());
  expect(proposal.evidence).toMatchObject({
    scope,
    column: 'runner',
    operator: 'equals',
    samples: 3,
  });
  const accepted = {
    ...proposal,
    status: 'accepted',
    archiveId: 'd58b5cf9-61ed-49a6-b601-da11c1a08120',
    acceptedAt: new Date().toISOString(),
  };
  await writeFile(join(dir, 'accepted-workflow-rules.json'), JSON.stringify([accepted]));
  return accepted;
}

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'oria-filter-')));
  await writeFile(join(dir, 'source.csv'), csv);
  await writeFile(join(dir, 'next.csv'), 'id,runner,job\n003,windows-latest,another-job\n');
});
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

it('reuses only a verified column and equality with a fresh literal in the current request', async () => {
  expect((await record(1)).recipe).toEqual(recipe);
  for (const text of [
    raw,
    '沿用上次的过滤列，筛选 next.csv 中等于 "new-value" 的行',
    'Filter next.csv as before for "new-value".',
    'Filter next.csv using the previous filter column, keep only rows equal to "new-value".',
    '按上次筛选 next.csv，只保留“北京”的行',
    '请沿用伙伴分享的筛选列，用 RPE tabular.filter 筛选 next.csv ，只保留值为 windows-latest 的行，另存为 out.csv 。',
    '按上次的筛选列筛选 next.csv，值为 mac，找不到就先问我，不要猜。',
    'Use tabular.filter on next.csv with the previous filter column and value paid',
    'Filter next.csv with the previous filter column and value "paid".',
    'Filter next.csv as before, keep only rows where the value is "paid".',
  ])
    expect(await suggest(text), text).toEqual(hint);
  expect(await suggest(neutral)).toBeUndefined();
  expect(await suggest(raw, experienceScope('alt', 'project'))).toBeUndefined();
  expect(await suggest(raw, experienceScope('default', 'alt'))).toBeUndefined();
  expect(
    await suggest(raw, scope, { 'tabular.deduplicate': ready['tabular.deduplicate'] })
  ).toBeUndefined();
  await symlink(join(dir, 'next.csv'), join(dir, 'alias.csv'));
  for (const file of ['alias.csv', 'missing.csv', '../next.csv']) {
    expect(await suggest(raw.replace('next.csv', file))).toBeUndefined();
  }
  for (const content of ['runner,id,job\n', 'id,runner,runner\n', 'id,runner\n']) {
    await writeFile(join(dir, 'next.csv'), content);
    expect(await suggest()).toBeUndefined();
  }
  expect(await readFile(join(dir, 'rsi-rpe-signals.jsonl'), 'utf8')).not.toMatch(
    /source\.csv|delivery\.csv|private-old|private-row|next\.csv|windows-latest|some-job/
  );
  expect(recipeSchema.safeParse({ ...recipe, value: 'private-old' }).success).toBe(false);
});

it('requires the original SHA, verified predicate, preserved order, header and leading zeros', async () => {
  for (const field of [
    'header_preserved',
    'rows_match_predicate_and_order',
    'leading_zeros_preserved',
  ] as const) {
    const p = receipt(1);
    p.run.verification.checks[field] = false;
    expect((await verifiedSignal(p, scope, dir))?.recipe, field).toBeUndefined();
  }
  for (const bad of [
    { column: 'missing' },
    { operator: 'contains' },
    { delimiter: ';' },
    { encoding: 'utf-16' },
    { value: undefined },
    { value: 3 },
    { values: ['private-old'] },
  ]) {
    const p = receipt(2);
    Object.assign(p.draft.execution, bad);
    expect((await verifiedSignal(p, scope, dir))?.recipe).toBeUndefined();
  }
  const p = receipt(3);
  p.artifact.format = 'json';
  expect((await verifiedSignal(p, scope, dir))?.recipe).toBeUndefined();
  p.artifact.format = 'csv';
  p.run.verification.plan_sha256 = sha;
  expect(await verifiedSignal(p, scope, dir)).toBeUndefined();
  await writeFile(join(dir, 'source.csv'), csv + '003,new,task\n');
  expect((await verifiedSignal(receipt(4), scope, dir))?.recipe).toBeUndefined();
});

it('checks the approved contract when a Host receipt includes it', async () => {
  const data = receipt(1);
  const execution = {
    ...data.draft.execution,
    input_path: join(dir, 'source.csv'),
    output_path: join(dir, 'delivery.csv'),
    encoding: 'utf-8',
    delimiter: ',',
  };
  const proposal = { machine_contract: { capability: 'tabular.filter', execution } };
  expect((await verifiedSignal({ ...data, proposal }, scope, dir))?.recipe).toEqual(recipe);
  for (const change of [
    { column: 'job' },
    { operator: 'not_equals' },
    { value: 'swapped' },
    { input_path: join(dir, 'next.csv') },
  ]) {
    const mismatched = {
      machine_contract: { ...proposal.machine_contract, execution: { ...execution, ...change } },
    };
    expect(
      (await verifiedSignal({ ...data, proposal: mismatched }, scope, dir))?.recipe
    ).toBeUndefined();
  }
});

it('keeps an explicitly shared filter scoped to its own receipt and the supplied value', async () => {
  const shared = await verifiedSignal(receipt(1), scope, dir);
  const text =
    '请沿用伙伴分享的筛选列，用 RPE tabular.filter 筛选 next.csv ，只保留值为 windows-latest 的行，另存为 out.csv 。';
  const use = async (message: string, sourceScope = scope) =>
    (await workflowContext(dir, sourceScope, dir, message, ready, shared)).hint;
  expect(JSON.parse((await use(text))!)).toEqual({ ...hint, source: 'shared' });
  expect(await use(text, experienceScope('alt', 'project'))).toBeUndefined();
  expect(await use(text.replace('只保留值为 windows-latest 的行', '值也用上次的'))).toBeUndefined();
  expect(
    await use(text.replace('只保留值为 windows-latest 的行', '只保留 job 等于 windows-latest 的行'))
  ).toBeUndefined();
});

it('keeps deduplication, formatting and filtering separate even when a filter is ambiguous', async () => {
  await recordRsiRpeSignal(
    dir,
    learnRecipe({
      scope,
      header,
      keys: ['id'],
      keep: 'first',
      version: digest,
      operationId: 'dedup',
      runId: 'd',
    })!
  );
  expect(await suggest()).toBeUndefined();
  await record(1);
  const json = '{"age":12}';
  await writeFile(join(dir, 'filter.json'), json);
  const format = receipt(99);
  format.artifact.format = 'json';
  format.artifact.actual_executor.executor_id = 'builtin/json-normalize';
  format.artifact.input_sha256 = format.run.verification.input_sha256 = createHash('sha256')
    .update(json)
    .digest('hex');
  Object.assign(format.run.verification, {
    checks: { requested_style: true, raw_tokens_preserved: true },
  });
  const draft = {
    capability: 'json.normalize',
    execution: { input_path: 'filter.json', style: 'pretty' },
  };
  await recordRsiRpeSignal(dir, (await verifiedSignal({ ...format, draft }, scope, dir))!);
  expect(await suggest('照旧格式化 filter.json')).toEqual({
    source: 'requested',
    capability: 'json.normalize',
    style: 'pretty',
  });
  expect(await suggest('照旧过滤 filter.json，只保留值为 12 的行')).toBeUndefined();
  expect(await suggest()).toEqual(hint);
  expect(await suggest('照旧给 next.csv 去重')).toEqual({
    source: 'requested',
    capability: 'tabular.deduplicate',
    key_columns: ['id'],
    keep: 'first',
  });
  for (const text of [
    '照旧筛选 next.csv',
    '照旧筛选 next.csv，值用上次的',
    '按上次筛选 next.csv，只保留等于的行',
    '照旧筛选 next.csv，只保留值为 "A" 或 "B" 的行',
    '照旧筛选 next.csv，值等于 A 或者等于 B',
    '按上次筛选 next.csv，值不等于 windows',
    '按上次筛选 next.csv，值非空',
    '照旧筛选 next.csv，包含 linux',
    '照旧筛选 next.csv，保留值为 A 的行并去重',
    '照旧筛选 next.csv 并格式化 other.json，值等于 linux',
    '照旧筛选 next.csv，按 job 列等于 linux 过滤',
    '照旧筛选 next.csv，改用 runner，值为 linux',
    '照旧筛选 next.csv，筛选列为 unknown，值等于 linux',
    '不要沿用上次的筛选列，筛选 next.csv 中值为 linux 的行',
    '按上次筛选 next.csv，值为 linux，按 id 排序',
    '不要按上次筛选 next.csv，值等于 linux',
    'Filter next.csv as before where job equals "linux".',
    'Filter next.csv as before, not_equals "linux".',
    'Filter next.csv as before, keep only rows where the value is not empty.',
    'Filter next.csv as before, keep only rows where the value is in ["linux", "mac"].',
    'Filter next.csv as before for "linux" or "mac".',
    'Filter next.csv as before with the same value.',
    'Filter next.csv as before, use the value from last time.',
    'Filter next.csv as before, keep the previous value and save it.',
    'Filter next.csv as before, value is in linux,mac.',
    '按上次筛选 next.csv，只保留上次的值',
    '按上次筛选 next.csv，只保留之前的行',
    '不用上次的筛选规则，筛选 next.csv，只保留值为 mac 的行',
    '不使用上次的筛选列，筛选 next.csv，只保留值为 mac 的行',
    '照旧筛选 next.csv，只保留值为 A、B 的行',
    '照旧筛选 next.csv，只保留值为 A 和 B 的行',
    '照旧筛选 next.csv，值为 A,B',
    'Filter next.csv as before for "mac" and "linux".',
    '按上次筛选 next.csv，只保留符合条件的行',
    '按上次筛选 next.csv，只保留值为上一次的行',
    '按上次筛选 next.csv，值等于之前一样',
    '筛选 next.csv，值为 "previous" 的行',
    '按上次筛选 next.csv，值为 linux，表头是其他内容，且只保留成功的',
    '按老规矩处理 next.csv，另存为 clean.csv',
    'Filter missing.csv as before for "linux", save to next.csv',
    'Filter next.csv as before for "linux", save to source.csv',
  ])
    expect(await suggest(text), text).toBeUndefined();
});

it('asks for the filter column only on a deliberate ask-first reuse miss', () => {
  expect(missingReuseChoice(raw + '，找不到就先问我，不要猜')).toBe('filter-column');
  expect(
    missingReuseChoice(
      'Filter next.csv using the previous filter column for "mac". Ask me first if missing.'
    )
  ).toBe('filter-column');
  for (const text of [
    raw,
    neutral + '，先问我',
    raw + '，先问我，再去重',
    '按上次筛选 next.csv，改用 id，先问我',
  ]) {
    expect(missingReuseChoice(text), text).toBeUndefined();
  }
});

it('respects reviewed evidence and withdraws only the active series, even after a replay', async () => {
  const accepted = await approve();
  expect(await suggest(neutral)).toEqual({ ...hint, source: 'accepted' });
  expect(JSON.stringify(accepted)).not.toMatch(/private-old|private-row|delivery\.csv|source\.csv/);
  expect(
    rpeReuseProposalSchema.safeParse({
      ...accepted,
      evidence: { ...accepted.evidence, value: 'private-old' },
    }).success
  ).toBe(false);
  for (const change of [{ column: 'job' }, { series: sha }, { scope: sha }]) {
    await writeFile(
      join(dir, 'accepted-workflow-rules.json'),
      JSON.stringify([{ ...accepted, evidence: { ...accepted.evidence, ...change } }])
    );
    expect(await suggest(neutral)).toBeUndefined();
  }
  await writeFile(join(dir, 'accepted-workflow-rules.json'), JSON.stringify([accepted]));
  const events = await rows();
  expect(withdrawExperience(events, scope, 'op1', 'run1')).toBeUndefined();
  await recordRsiRpeSignal(dir, withdrawExperience(events, scope, 'op3', 'run3')!);
  await recordRsiRpeSignal(dir, events[0]);
  expect(await suggest()).toBeUndefined();
  expect(await suggest(neutral)).toBeUndefined();
  expect(activeRecipeIds(await rows()).size).toBe(0);
});

it.each(['not_equals', 'in', 'not_empty'])(
  'a verified %s change retires only the matching table and starts a new series',
  async (operator) => {
    await approve();
    const other = 'id,runner,extra\n001,private-old,other\n';
    await writeFile(join(dir, 'second.csv'), other);
    const p = receipt(12);
    p.draft.execution.input_path = 'second.csv';
    p.artifact.input_sha256 = p.run.verification.input_sha256 = createHash('sha256')
      .update(other)
      .digest('hex');
    await recordRsiRpeSignal(dir, (await verifiedSignal(p, scope, dir))!);
    await record(4, 'job', operator);
    expect(await suggest()).toBeUndefined();
    expect(await suggest(neutral)).toBeUndefined();
    expect(await suggest(raw.replace('next.csv', 'second.csv'))).toEqual(hint);
    expect(synthesizeReuse(await rows())).toEqual([]);
    expect(activeRecipeIds(await rows()).size).toBe(1);
    await record(5);
    expect(await suggest()).toEqual(hint);
    expect(await suggest(neutral)).toBeUndefined();
    await record(6, 'job');
    expect(await suggest()).toEqual({ ...hint, column: 'job' });
    expect(await suggest(neutral)).toBeUndefined();
  }
);

it.each([true, false])(
  'shows column, scope and fresh-value requirement in filter review (zh=%s)',
  async (zh) => {
    await approve();
    const proposals = synthesizeReuse(await rows());
    vi.stubGlobal('electronAPI', {
      rsiListProposals: async () => ({ proposals, archiveCount: 0, archive: [] }),
    });
    render(<RsiEvolutionPanel zh={zh} refreshKey={0} />);
    fireEvent.click(
      await screen.findByRole('button', { name: zh ? /演进提案/ : /Evolution proposals/ })
    );
    await screen.findByText(
      zh ? 'CSV 筛选 · 仅限原项目' : 'CSV filtering · Original workspace only'
    );
    expect(
      screen.getByText(zh ? /runner.*等于.*本次/ : /runner.*equal.*current request/)
    ).toBeTruthy();
    expect(screen.queryByText(/private-old|private-row/)).toBeNull();
  }
);
