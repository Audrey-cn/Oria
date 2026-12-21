import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const component = [
  'switches from bundled to candidate and back on one disposable ledger',
  'blocks pending approval, unconsumed confirmation, admission and uncertain worker cleanup',
];
const previous = [
  'preserves Host receipts across the previous Oria bundle, current bundle and rollback',
  'isolates old approvals and Bot sources without blocking new work after restart',
  'delivers a normalized file from a real MCP proposal after independent Host adoption and confirmation',
  'finds a real pending MCP proposal without seeing the tool result or executing it',
];

// A successful Vitest exit can still mean the entire Python suite was skipped.
export function checkReport(report, mode) {
  assert(['bundled', 'candidate'].includes(mode));
  const tests = report.testResults.flatMap((suite) => suite.assertionResults);
  for (const title of mode === 'bundled' ? [...component, ...previous] : component) {
    const matches = tests.filter((test) => test.title === title);
    assert.equal(matches.length, 1, title);
    assert.equal(matches[0].status, 'passed', title);
  }
  assert(
    tests.every((test) => test.status === 'passed'),
    'Incomplete RPE acceptance suite'
  );
  return tests.length;
}

export function runAcceptance(mode, env = process.env) {
  assert(env.ORIA_VERIFY_RPE_PYTHON, 'A provisioned base interpreter is required');
  const suites = ['rpe-component-manager.test.ts', 'rpe-component-sandbox.test.ts'];
  if (mode === 'bundled') {
    assert(
      env.ORIA_RPE_PREVIOUS_PYTHON && !env.ORIA_RPE_CANDIDATE,
      'Expected previous Oria interpreter'
    );
    suites.push('rpe-delivery.test.ts', 'rpe-mcp-recovery.test.ts', 'rpe-reuse-review-ui.test.tsx');
  } else {
    assert(
      mode === 'candidate' && env.ORIA_RPE_CANDIDATE && env.ORIA_RPE_VERSION,
      'Expected candidate wheel and version'
    );
  }
  const dir = mkdtempSync(join(tmpdir(), 'oria-rpe-report-'));
  try {
    const report = join(dir, 'results.json');
    execFileSync(
      process.execPath,
      [
        'node_modules/vitest/vitest.mjs',
        'run',
        ...suites.map((file) => 'tests/unit/' + file),
        '--reporter=default',
        '--reporter=json',
        '--outputFile=' + report,
      ],
      { env, stdio: 'inherit' }
    );
    const count = checkReport(JSON.parse(readFileSync(report, 'utf8')), mode);
    console.log('RPE acceptance passed', mode, count);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  runAcceptance(process.argv[2]);
