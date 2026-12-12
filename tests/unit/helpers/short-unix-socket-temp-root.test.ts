// R14-D01 auditable length / regression coverage for the short unix-socket temp
// root helper. Always runs (NOT gated on the bundled Hermes runtime): the budget
// math is pure, and the bind demos only need node:net plus a POSIX filesystem.
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  allocateShortUnixSocketFixtureRoot,
  CONSERVATIVE_SUN_PATH_BUDGET_BYTES,
  darwinListenPathBytes,
  darwinNormalizedPath,
  LISTEN_SUFFIX,
  listenPathBytes,
  listenPathFor,
  NAIVE_LISTEN_SUFFIX,
  NAIVE_LISTEN_SUFFIX_BYTES,
  naiveListenPathBytes,
  planShortUnixSocketTempRoot,
  SHORT_TMP_PARENT,
  SUN_PATH_BUDGET_BYTES,
  utf8Bytes,
} from './short-unix-socket-temp-root';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('short unix-socket temp root budget (R14-D01)', () => {
  it('exposes auditable budget constants', () => {
    expect(SUN_PATH_BUDGET_BYTES).toBe(104); // Darwin unix(4): sun_path[104]
    expect(CONSERVATIVE_SUN_PATH_BUDGET_BYTES).toBe(103); // NUL occupies one byte
    expect(SHORT_TMP_PARENT).toBe('/tmp');
    expect(NAIVE_LISTEN_SUFFIX).toBe('/newcc-initialize-XXXXXX/.hermes/memories/sock');
    expect(NAIVE_LISTEN_SUFFIX_BYTES).toBe(46);
    expect(utf8Bytes(NAIVE_LISTEN_SUFFIX)).toBe(46); // 24 + 22, all ASCII
    expect(utf8Bytes(LISTEN_SUFFIX)).toBe(22);
    expect(utf8Bytes(NAIVE_LISTEN_SUFFIX)).toBe(
      utf8Bytes('/newcc-initialize-XXXXXX') + utf8Bytes(LISTEN_SUFFIX)
    );
  });

  it('rewrites only a leading /tmp to /private/tmp', () => {
    expect(darwinNormalizedPath('/tmp')).toBe('/private/tmp');
    expect(darwinNormalizedPath('/tmp/')).toBe('/private/tmp');
    expect(darwinNormalizedPath('/tmp/newcc-initialize-AbCdEf')).toBe(
      '/private/tmp/newcc-initialize-AbCdEf'
    );
    expect(darwinNormalizedPath('/var/folders/51/x/T')).toBe('/var/folders/51/x/T');
    expect(darwinNormalizedPath('/tmpfoo/bar')).toBe('/tmpfoo/bar');
  });

  it('allocates under /tmp with an exact 50-byte listen path (58 after the Darwin rewrite)', async () => {
    const root = await allocateShortUnixSocketFixtureRoot();
    roots.push(root);
    expect(root).toMatch(/^\/tmp\/newcc-initialize-[A-Za-z0-9]{6}$/);
    // As returned: 28-byte root + 22-byte LISTEN_SUFFIX.
    expect(listenPathFor(root)).toBe(`${root}${LISTEN_SUFFIX}`);
    expect(listenPathBytes(root)).toBe(50);
    // Darwin rewrites /tmp -> /private/tmp (+8): 36 + 22 = 58, within 104 (and 103).
    expect(darwinNormalizedPath(root)).toBe(`/private${root}`);
    expect(darwinListenPathBytes(root)).toBe(58);
    expect(listenPathBytes(root)).toBeLessThanOrEqual(SUN_PATH_BUDGET_BYTES);
    expect(darwinListenPathBytes(root)).toBeLessThanOrEqual(SUN_PATH_BUDGET_BYTES);
    expect(darwinListenPathBytes(root)).toBeLessThanOrEqual(CONSERVATIVE_SUN_PATH_BUDGET_BYTES);
  });

  it('never mutates process.env.TMPDIR, TMP or TEMP', async () => {
    const before = { TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP };
    planShortUnixSocketTempRoot('/definitely/not/the/real/tmpdir');
    const root = await allocateShortUnixSocketFixtureRoot();
    roots.push(root);
    expect(root.startsWith('/tmp/')).toBe(true);
    expect(process.env.TMPDIR).toBe(before.TMPDIR);
    expect(process.env.TMP).toBe(before.TMP);
    expect(process.env.TEMP).toBe(before.TEMP);
  });

  it('plans a 58-byte chosen listen path when the ambient tmpdir is the 75-byte r14 shape (naive 121)', () => {
    // r14 shape: a deep isolated tmp root whose final segment is `tmp`
    // (TMPDIR=TMP=TEMP: 75 bytes -> naive listen path 75 + 46 = 121 > 104).
    const tail = '/tmp';
    const prefix = '/private/tmp/oria-core-verify-0123456789abcdef';
    const longAmbient = `${prefix}/${'d'.repeat(75 - utf8Bytes(prefix) - 1 - utf8Bytes(tail))}${tail}`;
    expect(utf8Bytes(longAmbient)).toBe(75);
    expect(naiveListenPathBytes(longAmbient)).toBe(121);
    const plan = planShortUnixSocketTempRoot(longAmbient);
    expect(plan.naiveListenBytes).toBe(121);
    expect(plan.naiveFitsSunPath).toBe(false);
    expect(plan.parent).toBe('/tmp');
    // Chosen: /private/tmp (12 bytes) + 46 = 58, within budget after the +8 rewrite.
    expect(plan.chosenListenBytes).toBe(58);
    expect(plan.chosenFitsSunPath).toBe(true);
    expect(plan.naiveListenBytes).toBeGreaterThan(SUN_PATH_BUDGET_BYTES);
    expect(plan.chosenListenBytes).toBeLessThanOrEqual(SUN_PATH_BUDGET_BYTES);
    expect(plan.chosenListenBytes).toBeLessThanOrEqual(CONSERVATIVE_SUN_PATH_BUDGET_BYTES);
  });

  it.skipIf(process.platform === 'win32')(
    'really listens on the helper-allocated socket path',
    async () => {
      const root = await allocateShortUnixSocketFixtureRoot();
      roots.push(root);
      await mkdir(path.join(root, '.hermes', 'memories'), { recursive: true });
      const sockPath = listenPathFor(root);
      expect(utf8Bytes(sockPath)).toBe(50);
      expect(darwinListenPathBytes(root)).toBeLessThanOrEqual(SUN_PATH_BUDGET_BYTES);
      const server = createServer();
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(sockPath, resolve);
      });
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  );

  it.skipIf(process.platform !== 'linux')(
    'rejects the naive 121-byte listen path on Linux',
    async () => {
      // Linux demonstration of the length failure mode behind R14-D01: this
      // host's sun_path boundary is 108 bytes (measured in r14d01-evidence), so
      // a 121-byte naive path fails here the same way the r14 Mac run failed at
      // 121 > 104. This is NOT a reproduction of the Mac failure and NOT a
      // measurement of the Darwin boundary.
      const ambientParent = await mkdtemp(path.join('/tmp', 'oria-core-verify-'));
      roots.push(ambientParent);
      const tail = '/tmp';
      const longAmbient = `${ambientParent}/${'d'.repeat(75 - utf8Bytes(ambientParent) - 1 - utf8Bytes(tail))}${tail}`;
      await mkdir(longAmbient, { recursive: true });
      const fixtureRoot = await mkdtemp(path.join(longAmbient, 'newcc-initialize-'));
      const sockPath = listenPathFor(fixtureRoot);
      expect(naiveListenPathBytes(longAmbient)).toBe(121);
      expect(utf8Bytes(sockPath)).toBe(121);
      const server = createServer();
      try {
        const outcome = await new Promise<{ error?: NodeJS.ErrnoException }>((resolve) => {
          server.once('error', (error: NodeJS.ErrnoException) => resolve({ error }));
          server.listen(sockPath, () => resolve({}));
        });
        expect(outcome.error, 'expected the 121-byte listen path to fail').toBeDefined();
        expect(outcome.error).toMatchObject({ syscall: 'listen' });
        expect(['EINVAL', 'EACCES', 'ENAMETOOLONG']).toContain(outcome.error?.code);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  );
});
