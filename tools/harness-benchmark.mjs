#!/usr/bin/env node
/**
 * verify:harness-benchmark — runs the Model-Agnostic Harness E2E benchmark
 * suite (H1-H5) offline with zero external API calls, then reports the real
 * passed/total counts parsed from Vitest's output.
 */
import { spawnSync } from 'node:child_process';

const res = spawnSync(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['vitest', 'run', 'tests/unit/harness-benchmark.test.ts'],
  { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }
);

const output = `${res.stdout ?? ''}${res.stderr ?? ''}`;
process.stdout.write(output);

if (res.status !== 0) {
  process.exit(res.status ?? 1);
}

const summary = output
  // eslint-disable-next-line no-control-regex
  .replace(/\u001b\[[0-9;]*m/g, '')
  .split('\n')
  .find((line) => /^\s*Tests\s+\d/.test(line));
const passed = /(\d+)\s+passed/.exec(summary ?? '')?.[1];
const total = /\((\d+)\)/.exec(summary ?? '')?.[1];

if (!passed || !total || Number(passed) === 0 || Number(passed) < Number(total)) {
  console.error(
    `\nHARNESS_BENCHMARK_FAILED could not confirm all scenarios passed (${passed ?? '?'}/${total ?? '?'}).`
  );
  process.exit(1);
}

console.log(`\nHARNESS_BENCHMARK_OK ${passed}/${total} scenarios passed (H1-H5)`);
