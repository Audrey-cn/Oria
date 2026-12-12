import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type SessionToolWrittenHistoryMessage,
  accessSessionToolWrittenPath,
  clearSessionToolWrittenPaths,
  ensureSessionToolWrittenHydrated,
  extractToolWritePathCandidates,
  extractToolWritePathsFromHistory,
  listSessionToolWrittenPathsForTests,
  registerSessionToolWrittenHistoryHydrator,
  rememberToolCompleteForSession,
  resetSessionToolWrittenPathsForTests,
  resolveSessionToolWrittenPath,
  wasSessionToolWrittenHydratedForTests,
} from '../../electron/modules/oria-engine/session-tool-written-paths';

describe('session tool-written path registry', () => {
  afterEach(() => {
    resetSessionToolWrittenPathsForTests();
  });

  it('extracts absolute and relative write paths from tool.complete payloads', () => {
    expect(
      extractToolWritePathCandidates({
        name: 'write_file',
        args: { path: '/Users/example/Desktop/硬件调研报告.txt' },
        result: 'Wrote /Users/example/Desktop/硬件调研报告.txt',
      })
    ).toContain('/Users/example/Desktop/硬件调研报告.txt');

    expect(
      extractToolWritePathCandidates({
        name: 'read_file',
        args: { path: '/Users/example/Desktop/secret.txt' },
        result: 'ok',
      })
    ).toEqual([]);

    expect(
      extractToolWritePathCandidates({
        name: 'write_file',
        args: { path: '/tmp/x.txt' },
        result: '{"error":"denied"}',
      })
    ).toEqual([]);
  });

  it('extracts write paths only from successful complete tool rows', () => {
    const desktop = '/Users/example/Desktop/中文.txt';
    const paths = extractToolWritePathsFromHistory([
      {
        role: 'tool',
        toolName: 'write_file',
        toolStatus: 'complete',
        toolArgs: { path: desktop },
        toolResult: `Wrote ${desktop}`,
      },
      {
        role: 'tool',
        toolName: 'read_file',
        toolStatus: 'complete',
        toolArgs: { path: '/tmp/secret.txt' },
        toolResult: 'ok',
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            name: 'search_replace',
            arguments: { path: 'relative-out.md' },
          },
        ],
      },
    ]);
    expect(paths).toContain(desktop);
    expect(paths).not.toContain('relative-out.md');
    expect(paths).not.toContain('/tmp/secret.txt');
  });

  it('remembers tool-written paths and resolves Chinese absolute paths', () => {
    const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'ux4-tool-written-'));
    const file = path.join(root, '硬件调研报告.txt');
    writeFileSync(file, 'hello', 'utf8');

    rememberToolCompleteForSession(
      's1',
      {
        name: 'write_file',
        args: { path: file },
        result: `Wrote ${file}`,
      },
      root
    );

    expect(resolveSessionToolWrittenPath('s1', file, root)).toBeTruthy();
    expect(
      listSessionToolWrittenPathsForTests('s1').some((p) => p.endsWith('硬件调研报告.txt'))
    ).toBe(true);
    const other = path.join(root, 'other.txt');
    writeFileSync(other, 'nope', 'utf8');
    expect(resolveSessionToolWrittenPath('s1', other, root)).toBeNull();
  });

  it('resolves relative write paths against session cwd', () => {
    const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'ux4-rel-'));
    mkdirSync(root, { recursive: true });
    const file = path.join(root, 'out.md');
    writeFileSync(file, '# hi', 'utf8');
    rememberToolCompleteForSession(
      's2',
      { name: 'write_file', args: { path: 'out.md' }, result: 'Wrote out.md' },
      root
    );
    expect(resolveSessionToolWrittenPath('s2', 'out.md', root)).toBeTruthy();
    expect(resolveSessionToolWrittenPath('s2', file, root)).toBeTruthy();
  });

  it('clears paths when the session ends', () => {
    const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'ux4-clear-'));
    const file = path.join(root, 'a.txt');
    writeFileSync(file, 'x', 'utf8');
    rememberToolCompleteForSession(
      's3',
      { name: 'write_file', args: { path: file }, result: `Wrote ${file}` },
      root
    );
    expect(resolveSessionToolWrittenPath('s3', file, root)).toBeTruthy();
    clearSessionToolWrittenPaths('s3');
    expect(resolveSessionToolWrittenPath('s3', file, root)).toBeNull();
  });

  it.each(['success', 'failure'])(
    'ignores a late %s without completing or replacing a newer history load',
    async (outcome) => {
      const old = Promise.withResolvers<SessionToolWrittenHistoryMessage[]>();
      const current = Promise.withResolvers<SessionToolWrittenHistoryMessage[]>();
      const started = Promise.withResolvers<void>();
      const restarted = Promise.withResolvers<void>();
      let calls = 0;
      registerSessionToolWrittenHistoryHydrator(async () => {
        if (++calls === 1) {
          started.resolve();
          return old.promise;
        }
        restarted.resolve();
        return current.promise;
      });
      const product = (file: string) => ({
        role: 'tool',
        toolName: 'write_file',
        toolStatus: 'complete',
        toolArgs: { path: file },
      });
      const cwd = process.cwd();
      const stale = ensureSessionToolWrittenHydrated(41, 'same', cwd);
      await started.promise;
      clearSessionToolWrittenPaths('same');
      const active = ensureSessionToolWrittenHydrated(41, 'same', cwd);
      await restarted.promise;
      if (outcome === 'success') old.resolve([product('old.md')]);
      else old.reject(new Error('old connection closed'));
      await stale;
      expect(listSessionToolWrittenPathsForTests('same')).toEqual([]);
      expect(wasSessionToolWrittenHydratedForTests('same')).toBe(false);
      let joined = false;
      const viewer = ensureSessionToolWrittenHydrated(42, 'same', cwd).then(() => {
        joined = true;
      });
      await Promise.resolve();
      expect(joined).toBe(false);
      current.resolve([product('current.md')]);
      await Promise.all([active, viewer]);
      expect(calls).toBe(2);
      expect(wasSessionToolWrittenHydratedForTests('same')).toBe(true);
      expect(listSessionToolWrittenPathsForTests('same')).toEqual([
        expect.stringMatching(/current\.md$/),
      ]);
    }
  );

  it('permits fresh hydration after a transient history request failure', async () => {
    let calls = 0;
    registerSessionToolWrittenHistoryHydrator(async () => {
      if (++calls === 1) throw new Error('history temporarily unavailable');
      return [];
    });
    await ensureSessionToolWrittenHydrated(41, 'retry');
    expect(wasSessionToolWrittenHydratedForTests('retry')).toBe(false);
    await ensureSessionToolWrittenHydrated(41, 'retry');
    await ensureSessionToolWrittenHydrated(41, 'retry');
    expect(calls).toBe(2);
    expect(wasSessionToolWrittenHydratedForTests('retry')).toBe(true);
  });

  it('hydrates an empty registry from persisted history (old-session restart)', async () => {
    const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'ux4-hydrate-'));
    const file = path.join(root, '中文.txt');
    writeFileSync(file, '桌面产物', 'utf8');

    // Simulate restart: registry empty, only history available.
    expect(listSessionToolWrittenPathsForTests('old-sess')).toEqual([]);

    registerSessionToolWrittenHistoryHydrator(async (ownerId, sessionId) => {
      expect(ownerId).toBe(42);
      expect(sessionId).toBe('old-sess');
      return [
        {
          role: 'tool',
          toolName: 'write_file',
          toolStatus: 'complete',
          toolArgs: { path: file },
          toolResult: `Wrote ${file}`,
        },
      ];
    });

    await ensureSessionToolWrittenHydrated(42, 'old-sess', root);
    expect(wasSessionToolWrittenHydratedForTests('old-sess')).toBe(true);
    expect(accessSessionToolWrittenPath('old-sess', file, root).status).toBe('allowed');
    // Path not in history → denied
    const stranger = path.join(root, 'stranger.txt');
    writeFileSync(stranger, 'x', 'utf8');
    expect(accessSessionToolWrittenPath('old-sess', stranger, root).status).toBe('denied');
    // Second call is a no-op cache hit (hydrator would throw if called again)
    registerSessionToolWrittenHistoryHydrator(async () => {
      throw new Error('should not re-hydrate');
    });
    await ensureSessionToolWrittenHydrated(42, 'old-sess', root);
  });

  it('reports missing when a remembered product was deleted', () => {
    const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'ux4-missing-'));
    const file = path.join(root, 'gone.txt');
    writeFileSync(file, 'temp', 'utf8');
    rememberToolCompleteForSession(
      's-miss',
      { name: 'write_file', args: { path: file }, result: `Wrote ${file}` },
      root
    );
    unlinkSync(file);
    expect(accessSessionToolWrittenPath('s-miss', file, root)).toEqual({ status: 'missing' });
  });

  it('denies history-hydrated path after symlink retarget (restart-safe)', async () => {
    const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'ux4-hyd-sym-'));
    const file = path.join(root, '中文.txt');
    const secret = path.join(root, 'secret.txt');
    writeFileSync(file, 'product', 'utf8');
    writeFileSync(secret, 'nope', 'utf8');
    registerSessionToolWrittenHistoryHydrator(async () => [
      {
        role: 'tool',
        toolName: 'write_file',
        toolStatus: 'complete',
        toolArgs: { path: file },
        toolResult: `Wrote ${file}`,
      },
    ]);
    await ensureSessionToolWrittenHydrated(7, 'hyd-sym', root);
    expect(accessSessionToolWrittenPath('hyd-sym', file, root).status).toBe('allowed');
    unlinkSync(file);
    symlinkSync(secret, file);
    expect(accessSessionToolWrittenPath('hyd-sym', file, root).status).toBe('denied');
  });
});

it('denies a tool-written path after it is replaced by a symlink to an unregistered file', () => {
  resetSessionToolWrittenPathsForTests();
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'ux4-symlink-'));
  const written = path.join(root, 'written.txt');
  const secret = path.join(root, 'secret.txt');
  writeFileSync(written, 'ok', 'utf8');
  writeFileSync(secret, 'nope', 'utf8');
  rememberToolCompleteForSession(
    's-sym',
    { name: 'write_file', args: { path: written }, result: `Wrote ${written}` },
    root
  );
  expect(resolveSessionToolWrittenPath('s-sym', written, root)).toBeTruthy();
  unlinkSync(written);
  symlinkSync(secret, written);
  expect(resolveSessionToolWrittenPath('s-sym', written, root)).toBeNull();
  expect(accessSessionToolWrittenPath('s-sym', written, root).status).toBe('denied');
  resetSessionToolWrittenPathsForTests();
});

describe('validateSessionAccessiblePath ownership', () => {
  it('requires isSessionAuthorized before consulting the tool-written registry', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const source = readFileSync(
      join(process.cwd(), 'electron/modules/workspace-fs/root-registry.ts'),
      'utf8'
    );
    expect(source).toContain('isSessionAuthorized');
    expect(source).toContain('accessSessionToolWrittenPath');
    const authAt = source.indexOf('isSessionAuthorized');
    const accessAt = source.indexOf(
      'accessSessionToolWrittenPath',
      source.indexOf('validateSessionAccessiblePathDetailed')
    );
    expect(authAt).toBeGreaterThan(-1);
    expect(accessAt).toBeGreaterThan(-1);
    expect(authAt).toBeLessThan(accessAt);
  });

  it('registers a main-process history hydrator behind requireOwner', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const source = readFileSync(
      join(process.cwd(), 'electron/modules/oria-engine/service.ts'),
      'utf8'
    );
    expect(source).toContain('registerSessionToolWrittenHistoryHydrator');
    expect(source).toContain('requireOwner(ownerId, sessionId)');
    expect(source).toContain('session.history');
  });
});
