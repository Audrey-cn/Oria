import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

// jsdom creates an undici interceptor in each fork. Two RPE suites load node:sqlite.
// Match only Node's exact diagnostics so any change in wording remains visible.
const known = new Map([
  ['DecompressInterceptor is experimental and subject to change', 'DecompressInterceptor'],
  ['SQLite is an experimental feature and might change at any time', 'node:sqlite'],
]);
const hint = '(Use `node --trace-warnings ...` to show where the warning was created)';

export async function* summarizeWarnings(chunks) {
  const counts = new Map();
  let skipHint = false;
  let pending = '';
  let longLine = false;
  for await (const chunk of chunks) {
    // latin1 round-trips every byte, including ANSI output and split UTF-8 characters.
    for (const part of chunk.toString('latin1').split(/(?<=\n)/)) {
      pending += part;
      if (longLine || pending.length > 160) {
        longLine = !part.endsWith('\n');
        skipHint = false;
        yield Buffer.from(pending, 'latin1');
        pending = '';
        continue;
      }
      if (!pending.endsWith('\n')) continue;
      const line = pending.replace(/\r?\n$/, '');
      const message = line.match(/^\(node:\d+\) ExperimentalWarning: (.+)$/)?.[1];
      const name = known.get(message);
      const duplicate = name && counts.has(name);
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
      if (!duplicate && !(skipHint && line === hint)) yield Buffer.from(pending, 'latin1');
      skipHint = duplicate;
      pending = '';
    }
  }
  if (pending) yield Buffer.from(pending, 'latin1');
  const summary = [];
  for (const [name, count] of counts) {
    if (count > 1) summary.push(`${name}: ${count} total (repeats: ${count - 1})`);
  }
  if (summary.length) {
    const separator = pending || longLine ? '\n' : '';
    yield `${separator}[vitest] ${summary.join(', ')}. ORIA_VITEST_RAW_WARNINGS=1 for full output.\n`;
  }
}

if (import.meta.main) {
  const cli = fileURLToPath(new URL('vitest.mjs', import.meta.resolve('vitest/package.json')));
  const raw =
    process.stderr.isTTY ||
    process.env.ORIA_VITEST_RAW_WARNINGS === '1' ||
    /--trace[-_]warnings/.test([process.env.NODE_OPTIONS, ...process.execArgv].join(' '));
  const args = [...process.execArgv, cli, 'run', ...process.argv.slice(2)];
  const child = spawn(process.execPath, args, {
    stdio: ['inherit', 'inherit', raw ? 'inherit' : 'pipe'],
  });
  const forward = (signal) => child.kill(signal);
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) process.on(signal, forward);
  const [[code, signal]] = await Promise.all([
    once(child, 'close'),
    child.stderr && pipeline(child.stderr, summarizeWarnings, process.stderr, { end: false }),
  ]);
  for (const signal of signals) process.off(signal, forward);
  if (signal) process.kill(process.pid, signal);
  else process.exitCode = code ?? 1;
}
