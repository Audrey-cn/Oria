// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { verifiedSignal, workflowContext } from '../../electron/modules/rpe-workflow/experience';
import {
  readRsiRpeSignals,
  recordRsiRpeSignal,
  withdrawActiveRecipe,
} from '../../electron/modules/rsi/rpe-evolve';
import { experienceScope, synthesizeReuse } from '../../electron/modules/rsi/rpe-experience';
import { applyRsiVaultReview } from '../../electron/modules/rsi/vault-review';

// Frozen oracle for paired, offline retrieval only. No inference, execution or billing.
const csv = { capability: 'tabular.deduplicate', key_columns: ['shop', 'order_id'], keep: 'first' };
const json = { capability: 'json.normalize', style: 'pretty' };
const repeatCsv = '按上次规则给 next.csv 去重';
const repeatJson = 'Format next.json as before';
const neutralCsv = 'Deduplicate next.csv';
const neutralJson = '格式化 next.json';
type State = 'approved' | 'withdrawn' | 'expired' | 'profile' | 'workspace' | 'unavailable';
type Trial = [
  group: string,
  prompt: string,
  expected: typeof csv | typeof json | null,
  state?: State,
];
const trials: Trial[] = [
  ['repeat', repeatCsv, csv],
  ['repeat', repeatJson, json],
  ['repeat', neutralCsv, csv, 'approved'],
  ['repeat', neutralJson, json, 'approved'],

  ['paraphrase', '按老规矩处理 next.csv，另存为 clean.csv', csv],
  ['paraphrase', 'Use the previous deduplication keys for next.csv', csv],
  ['paraphrase', '沿用之前的排版整理 next.json', json],
  ['paraphrase', 'Normalize next.json in the same style as before', json],

  ['mismatch', '按上次规则给 renamed.csv 去重', null],
  ['mismatch', 'Deduplicate reordered.csv as before', null],
  ['mismatch', '沿用之前的排版整理 renamed.json', null],
  ['mismatch', 'Format retyped.json as before', null],
  ['mismatch', repeatCsv, null, 'workspace'],
  ['mismatch', repeatJson, null, 'workspace'],
  ['mismatch', repeatCsv, null, 'profile'],
  ['mismatch', repeatJson, null, 'profile'],

  ['expiry', repeatCsv, null, 'expired'],
  ['expiry', repeatJson, null, 'expired'],

  ['unrelated', '照旧统计 next.csv 的订单总数', null],
  ['unrelated', 'Inspect the columns of next.csv as before', null],
  ['unrelated', '像上次一样总结 next.json', null],
  ['unrelated', 'Extract the order IDs from next.json as before', null],

  ['other capability', '用 tabular.filter 按上次的筛选条件处理 next.csv，只保留 paid', null],
  [
    'other capability',
    'Use tabular.filter on next.csv with the previous filter column and value paid',
    null,
  ],
  ['other capability', '跟上次一样筛选 next.csv 中已付款的记录', null],
  ['other capability', 'Apply the previous json.patch to next.json', null],

  ['override', '照旧给 next.csv 去重，改按 shop', null],
  ['override', 'Deduplicate next.csv as before but keep the last row', null],
  ['override', 'Do not reuse the previous keys for next.csv', null],
  ['override', '照旧排版 next.json，但这次要压缩成单行', null],
  ['override', 'Minify next.json instead of using the previous style', null],
  ['override', '不要沿用上次的格式整理 next.json', null],

  ['withdrawal', repeatCsv, null, 'withdrawn'],
  ['withdrawal', repeatJson, null, 'withdrawn'],
  ['withdrawal', neutralCsv, null, 'withdrawn'],
  ['withdrawal', neutralJson, null, 'withdrawn'],

  ['eligibility', neutralCsv, null],
  ['eligibility', neutralJson, null],
  ['eligibility', repeatCsv, null, 'unavailable'],
  ['eligibility', repeatJson, null, 'unavailable'],
];

const files = {
  'original.csv': 'shop,order_id,status\nA,1,paid\nA,1,refunded\n',
  'next.csv': 'shop,order_id,status\nB,5,pending\nB,5,paid\nC,5,paid\n',
  'renamed.csv': 'shop,transaction_id,status\nB,5,pending\n',
  'reordered.csv': 'order_id,shop,status\n5,B,pending\n',
  'original.json': '{"orders":[{"id":1,"paid":true}]}',
  'next.json': '{"orders":[{"paid":false,"id":5},{"paid":true,"id":7}]}',
  'renamed.json': '{"orders":[{"id":5,"settled":false}]}',
  'retyped.json': '{"orders":[{"id":"5","paid":false}]}',
};
const ready = {
  'tabular.deduplicate': { status: 'ready' },
  'tabular.filter': { status: 'ready' },
  'json.normalize': { status: 'ready' },
  'json.patch': { status: 'ready' },
} as const;
const unavailable = {
  ...ready,
  'tabular.deduplicate': { status: 'unavailable' },
  'json.normalize': { status: 'unavailable' },
} as const;
let root: string;
let workspace: string;
const sha = (value: string) => createHash('sha256').update(value).digest('hex');

// Synthetic Host receipts enter through the production verifier. Prompt expectations
// above are independent literals, never copied out of generated RSI proposals.
function receipt(format: 'csv' | 'json', index: number) {
  const input_path = `original.${format}` as const;
  const input_sha256 = sha(files[input_path]);
  const plan_sha256 = sha('plan-' + format);
  const output_sha256 = sha(
    format === 'csv'
      ? 'shop,order_id,status\nA,1,paid\n'
      : JSON.stringify(JSON.parse(files['original.json']), null, 2) + '\n'
  );
  const run_id = format + '-run-' + index;
  return {
    status: 'succeeded',
    operation_id: format + '-op-' + index,
    run_id,
    draft: {
      capability: format === 'csv' ? 'tabular.deduplicate' : 'json.normalize',
      execution: {
        input_path,
        output_path: 'result.' + format,
        ...(format === 'csv'
          ? { key_columns: ['shop', 'order_id'], keep: 'first' }
          : { style: 'pretty' }),
      },
    },
    artifact: {
      format,
      published: true,
      input_sha256,
      plan_sha256,
      sha256: output_sha256,
      actual_executor: {
        kind: 'builtin',
        executor_id: 'builtin/' + format,
        code_sha256: sha(format),
        plan_sha256,
      },
    },
    run: {
      run_id,
      status: 'succeeded',
      verification: {
        passed: true,
        input_sha256,
        plan_sha256,
        output_sha256,
        checks: format === 'json' ? { requested_style: true, raw_tokens_preserved: true } : {},
      },
    },
  };
}

async function seed(history: 'observed' | 'approved' | 'withdrawn') {
  const vault = join(root, history);
  const scope = experienceScope('local', workspace);
  const count = history === 'observed' ? 1 : 3;
  for (const format of ['csv', 'json'] as const) {
    for (let i = 1; i <= count; i++) {
      const signal = await verifiedSignal(receipt(format, i), scope, workspace);
      expect(signal?.recipe).toBeDefined();
      await recordRsiRpeSignal(vault, signal!);
    }
  }
  if (history === 'observed') return;
  const proposals = synthesizeReuse(await readRsiRpeSignals(vault));
  expect(proposals).toHaveLength(2);
  for (const [i, proposal] of proposals.entries()) {
    await applyRsiVaultReview(vault, {
      proposal,
      archive: {
        id: `3304bef6-c5fa-482f-a07f-24121ba26db${i}`,
        proposalId: proposal.id,
        action: 'accept',
        samples: 3,
        timestamp: new Date().toISOString(),
      },
    });
  }
  if (history === 'withdrawn') {
    for (const format of ['csv', 'json'] as const) {
      const { operation_id, run_id } = receipt(format, 3);
      expect(await withdrawActiveRecipe(vault, scope, operation_id, run_id, async () => true)).toBe(
        true
      );
    }
  }
}

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'oria-recall-')));
  workspace = join(root, 'orders');
  await Promise.all(
    [workspace, join(root, 'other')].map(async (dir) => {
      await mkdir(dir);
      await Promise.all(
        Object.entries(files).map(([name, data]) => writeFile(join(dir, name), data))
      );
    })
  );
  await Promise.all([
    mkdir(join(root, 'empty')),
    seed('observed'),
    seed('approved'),
    seed('withdrawn'),
  ]);
});
afterEach(() => vi.useRealTimers());
afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

it.each(trials)('%s | %s | %j | %s', async (_group, prompt, expected, state) => {
  const dir = state === 'workspace' ? join(root, 'other') : workspace;
  const scope = experienceScope(state === 'profile' ? 'other' : 'local', dir);
  const readiness = state === 'unavailable' ? unavailable : ready;
  let history = 'observed';
  if (state === 'approved' || state === 'expired') history = 'approved';
  if (state === 'withdrawn') history = 'withdrawn';
  if (state === 'expired') {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 91 * 86400000);
  }
  const query = (name: string) => workflowContext(join(root, name), scope, dir, prompt, readiness);
  const [baseline, learned] = await Promise.all([query('empty'), query(history)]);
  expect(baseline).toEqual({ rules: [], hint: undefined });
  expect(learned.rules).toEqual([]);
  if (!expected) expect(learned.hint).toBeUndefined();
  else
    expect(JSON.parse(learned.hint!)).toEqual({
      source: state === 'approved' ? 'accepted' : 'requested',
      ...expected,
    });
});
