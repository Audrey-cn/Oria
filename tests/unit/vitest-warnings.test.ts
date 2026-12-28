// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { expect, it } from 'vitest';
import { summarizeWarnings } from '../../tools/run-vitest.mjs';

const decompress =
  '(node:123) ExperimentalWarning: DecompressInterceptor is experimental and subject to change\n';
const sqlite =
  '(node:321) ExperimentalWarning: SQLite is an experimental feature and might change at any time\r\n';
const hint = '(Use `node --trace-warnings ...` to show where the warning was created)\n';

it('keeps both first diagnostics and counts only complete duplicates across chunks and PIDs', async () => {
  const first = decompress + hint + sqlite;
  const repeated = decompress.replace('123', '234') + hint + sqlite;
  const other = '(node:345) ExperimentalWarning: A new API\n' + hint;
  const input = Buffer.from(first + repeated + other);
  const chunks = Array.from(input, (byte) => Buffer.from([byte]));
  expect((await buffer(summarizeWarnings(chunks))).toString()).toBe(
    first +
      other +
      '[vitest] DecompressInterceptor: 2 total (repeats: 1), node:sqlite: 2 total (repeats: 1). ' +
      'ORIA_VITEST_RAW_WARNINGS=1 for full output.\n'
  );
});

it('preserves new wording, prefixes, unrelated hints, binary data and unterminated lines', async () => {
  const chunks = [
    Buffer.from(
      decompress + decompress.replace('change', 'change!') + hint + 'prefix ' + decompress
    ),
    Buffer.from('x'.repeat(500)),
    Buffer.from(decompress + '\x1b[31m诊断\x1b[0m\n'),
    Buffer.from([255, 0, 10]),
    Buffer.from(decompress.trimEnd()),
  ];
  expect(await buffer(summarizeWarnings(chunks))).toEqual(Buffer.concat(chunks));
});

it('passes CLI arguments, stdout, failure status and raw or traced stderr through the runner', () => {
  const root = mkdtempSync(join(tmpdir(), 'oria-vitest-'));
  try {
    const pkg = join(root, 'node_modules/vitest');
    mkdirSync(pkg, { recursive: true });
    copyFileSync('tools/run-vitest.mjs', join(root, 'runner.mjs'));
    writeFileSync(join(pkg, 'package.json'), '{}');
    writeFileSync(
      join(pkg, 'vitest.mjs'),
      `process.stdout.write(JSON.stringify(process.argv.slice(2)));
       process.stderr.write(${JSON.stringify(decompress.repeat(2) + 'failure')});
       process.exitCode = 17;`
    );
    for (const [raw, options] of [
      ['0', ''],
      ['1', ''],
      ['0', '--trace-warnings'],
    ]) {
      const result = spawnSync(process.execPath, ['runner.mjs', 'a b', '--no-color'], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, ORIA_VITEST_RAW_WARNINGS: raw, NODE_OPTIONS: options },
        timeout: 5000,
      });
      expect(result.status, result.stderr).toBe(17);
      expect(JSON.parse(result.stdout)).toEqual(['run', 'a b', '--no-color']);
      if (raw === '1' || options) expect(result.stderr).toBe(decompress.repeat(2) + 'failure');
      else expect(result.stderr).toContain(decompress + 'failure\n[vitest]');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
