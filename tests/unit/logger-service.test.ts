import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { join } from 'path';
import { tmpdir } from 'os';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'fs';

// ── Mock electron ────────────────────────────────────────────────────────────
vi.mock('electron', () => ({
  app: { getPath: vi.fn() },
}));

// ── Selective statSync mock ──────────────────────────────────────────────────
// Returns a large size for log file paths to trigger rotation, falls through
// to the real fs for everything else.
const originalFs = await vi.importActual<typeof import('fs')>('fs');
let mockStatSize: number | null = null;

vi.mock('fs', async () => {
  const actual = await vi.importActual<typeof import('fs')>('fs');
  const patched = {
    ...actual,
    statSync: vi.fn((p: string) => {
      if (mockStatSize !== null && typeof p === 'string' && p.includes('oria-')) {
        return { size: mockStatSize } as ReturnType<typeof actual.statSync>;
      }
      return actual.statSync(p);
    }),
  };
  return {
    ...patched,
    default: patched,
  };
});

// ── Dynamic import after mocks ───────────────────────────────────────────────
const { createLoggerService } = await import('@electron/modules/logger/service');
const { app } = await import('electron');

let logDir: string;

beforeEach(() => {
  logDir = join(
    originalFs.realpathSync(tmpdir()),
    `logger-test-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  mkdirSync(logDir, { recursive: true });
  (app.getPath as ReturnType<typeof vi.fn>).mockReturnValue(logDir);
  mockStatSize = null;
});

afterEach(() => {
  rmSync(logDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

// ── Tests ────────────────────────────────────────────────────────────────────

describe('LoggerService', () => {
  describe('configure / getConfig', () => {
    it('starts with defaults (level=info, maxEntries=1000)', () => {
      const svc = createLoggerService();
      expect(svc.getConfig()).toEqual({ level: 'info', maxEntries: 1000 });
    });

    it('merges partial config with defaults', () => {
      const svc = createLoggerService();
      svc.configure({ level: 'debug' });
      expect(svc.getConfig()).toEqual({ level: 'debug', maxEntries: 1000 });
    });
  });

  describe('log level filtering', () => {
    it('suppresses entries below the configured level', () => {
      const svc = createLoggerService();
      svc.configure({ level: 'warn' });
      svc.log('debug', 'dbg');
      svc.log('info', 'inf');
      svc.log('warn', 'wrn');
      svc.log('error', 'err');
      expect(svc.getEntries()).toHaveLength(2);
      expect(svc.getEntries().map((e) => e.level)).toEqual(['warn', 'error']);
    });
  });

  describe('getEntries', () => {
    it('returns all entries when no filter is provided', () => {
      const svc = createLoggerService();
      svc.log('info', 'a');
      svc.log('error', 'b');
      expect(svc.getEntries()).toHaveLength(2);
    });

    it('filters by level', () => {
      const svc = createLoggerService();
      svc.log('info', 'a');
      svc.log('error', 'b');
      svc.log('warn', 'c');
      expect(svc.getEntries('error')).toHaveLength(1);
      expect(svc.getEntries('error')[0].message).toBe('b');
    });

    it('applies limit (returns last N entries)', () => {
      const svc = createLoggerService();
      svc.log('info', 'a');
      svc.log('info', 'b');
      svc.log('info', 'c');
      expect(svc.getEntries(undefined, 2)).toHaveLength(2);
      expect(svc.getEntries(undefined, 2)[0].message).toBe('b');
    });
  });

  describe('module filter in getEntries', () => {
    it('filters by exact module name', () => {
      const svc = createLoggerService();
      svc.configure({ level: 'debug' });
      svc.log('info', 'a', 'auth');
      svc.log('info', 'b', 'db');
      svc.log('info', 'c', 'auth');
      expect(svc.getEntries(undefined, undefined, 'auth')).toHaveLength(2);
    });

    it('matches hierarchical modules with / separator', () => {
      const svc = createLoggerService();
      svc.configure({ level: 'debug' });
      svc.log('info', 'top', 'core');
      svc.log('info', 'child', 'core/auth');
      svc.log('info', 'unrelated', 'db');
      expect(svc.getEntries(undefined, undefined, 'core')).toHaveLength(2);
    });

    it('matches hierarchical modules with . separator', () => {
      const svc = createLoggerService();
      svc.configure({ level: 'debug' });
      svc.log('info', 'top', 'core');
      svc.log('info', 'child', 'core.auth');
      svc.log('info', 'unrelated', 'db');
      expect(svc.getEntries(undefined, undefined, 'core')).toHaveLength(2);
    });

    it('excludes entries with no module when filtering by module', () => {
      const svc = createLoggerService();
      svc.configure({ level: 'debug' });
      svc.log('info', 'no module');
      svc.log('info', 'with module', 'auth');
      expect(svc.getEntries(undefined, undefined, 'auth')).toHaveLength(1);
    });
  });

  describe('clearEntries', () => {
    it('empties the in-memory buffer', () => {
      const svc = createLoggerService();
      svc.log('info', 'a');
      svc.log('error', 'b');
      expect(svc.getEntries()).toHaveLength(2);
      svc.clearEntries();
      expect(svc.getEntries()).toHaveLength(0);
    });

    it('clear() also empties the buffer', () => {
      const svc = createLoggerService();
      svc.log('info', 'x');
      svc.clear();
      expect(svc.getEntries()).toHaveLength(0);
    });
  });

  describe('maxEntries trimming', () => {
    it('trims entries beyond maxEntries', () => {
      const svc = createLoggerService();
      svc.configure({ maxEntries: 3 });
      svc.log('info', 'a');
      svc.log('info', 'b');
      svc.log('info', 'c');
      svc.log('info', 'd');
      expect(svc.getEntries()).toHaveLength(3);
      expect(svc.getEntries()[0].message).toBe('b');
    });
  });

  describe('log entry format', () => {
    it('includes module and data when provided', () => {
      const svc = createLoggerService();
      svc.log('info', 'hello', 'my-mod', { key: 'value' });
      const entry = svc.getEntries()[0];
      expect(entry.module).toBe('my-mod');
      expect(entry.data).toEqual({ key: 'value' });
    });

    it('omits module when not provided', () => {
      const svc = createLoggerService();
      svc.log('info', 'bare');
      const entry = svc.getEntries()[0];
      expect(entry.module).toBeUndefined();
    });
  });

  describe('createModuleLogger', () => {
    it('returns an object with debug/info/warn/error methods', () => {
      const svc = createLoggerService();
      svc.configure({ level: 'debug' });
      const mod = svc.createModuleLogger('test');
      expect(typeof mod.debug).toBe('function');
      expect(typeof mod.info).toBe('function');
      expect(typeof mod.warn).toBe('function');
      expect(typeof mod.error).toBe('function');
    });

    it('module logger entries include the module name', () => {
      const svc = createLoggerService();
      svc.configure({ level: 'debug' });
      const mod = svc.createModuleLogger('auth');
      mod.info('login', { user: 'alice' });
      mod.error('fail');
      const entries = svc.getEntries();
      expect(entries).toHaveLength(2);
      expect(entries[0].module).toBe('auth');
      expect(entries[0].data).toEqual({ user: 'alice' });
      expect(entries[1].module).toBe('auth');
    });
  });

  describe('log rotation', () => {
    it('rotates the current log file when it exceeds size limit and creates a new file', () => {
      // Mock statSync to report a size above MAX_LOG_FILE_SIZE (5 MB)
      mockStatSize = 5 * 1024 * 1024 + 1;

      const svc = createLoggerService();
      // Create a dummy current log file so rotation logic triggers
      const date = new Date().toISOString().slice(0, 10);
      const currentPath = join(logDir, `oria-${date}.log`);
      writeFileSync(currentPath, 'existing content');

      svc.log('info', 'rotation trigger');

      // After rotation: current file is renamed to .1, new file is created
      expect(existsSync(join(logDir, `oria-${date}.1.log`))).toBe(true);
      expect(existsSync(currentPath)).toBe(true); // new file with the just-logged entry

      // The rotated file should contain the original content
      const rotatedContent = originalFs.readFileSync(join(logDir, `oria-${date}.1.log`), 'utf-8');
      expect(rotatedContent).toBe('existing content');
    });

    it('shifts rotated files (.1 -> .2, etc.) and deletes the last one', () => {
      mockStatSize = 5 * 1024 * 1024 + 1;

      const svc = createLoggerService();
      const date = new Date().toISOString().slice(0, 10);
      // Pre-create .5 (oldest) and .1 files
      writeFileSync(join(logDir, `oria-${date}.5.log`), 'oldest');
      writeFileSync(join(logDir, `oria-${date}.1.log`), 'previous-1');
      const currentPath = join(logDir, `oria-${date}.log`);
      writeFileSync(currentPath, 'current content');

      svc.log('info', 'trigger');

      // .5 should be deleted, .1 should have moved to .2, current should be .1
      expect(existsSync(join(logDir, `oria-${date}.5.log`))).toBe(false);
      expect(existsSync(join(logDir, `oria-${date}.2.log`))).toBe(true);
      expect(originalFs.readFileSync(join(logDir, `oria-${date}.2.log`), 'utf-8')).toBe(
        'previous-1'
      );
      expect(existsSync(join(logDir, `oria-${date}.1.log`))).toBe(true);
    });

    it('does not rotate when file size is below the limit', () => {
      mockStatSize = 100; // well below 5 MB

      const svc = createLoggerService();
      const date = new Date().toISOString().slice(0, 10);
      const currentPath = join(logDir, `oria-${date}.log`);
      writeFileSync(currentPath, 'small file');

      svc.log('info', 'no rotation');

      // No .1 file should be created
      expect(existsSync(join(logDir, `oria-${date}.1.log`))).toBe(false);
      // Current file should still exist with original + new content
      expect(existsSync(currentPath)).toBe(true);
    });

    it('skips writing when daily budget is exceeded', () => {
      // Simulate all rotated files being huge
      mockStatSize = 6 * 1024 * 1024; // 6 MB each

      const svc = createLoggerService();
      const date = new Date().toISOString().slice(0, 10);
      // Pre-create rotated files so total exceeds DAILY_BUDGET (30 MB)
      for (let i = 1; i <= 5; i++) {
        writeFileSync(join(logDir, `oria-${date}.${i}.log`), 'x');
      }
      const currentPath = join(logDir, `oria-${date}.log`);
      writeFileSync(currentPath, 'current');

      // Clear statSync mock call count to isolate this check
      vi.mocked(originalFs.statSync);

      svc.log('info', 'should not be written');

      // Current file should remain unchanged (budget exceeded, write skipped)
      expect(originalFs.readFileSync(currentPath, 'utf-8')).toBe('current');
    });
  });

  describe('old log cleanup', () => {
    it('deletes log files older than 14 days', () => {
      // Ensure the logDir exists on disk before cleanup runs
      mkdirSync(logDir, { recursive: true });
      // Create files with old dates (> 14 days ago)
      const oldDate = new Date();
      oldDate.setDate(oldDate.getDate() - 20);
      const oldDateStr = oldDate.toISOString().slice(0, 10);
      writeFileSync(join(logDir, `oria-${oldDateStr}.log`), 'old');
      writeFileSync(join(logDir, `newcc-${oldDateStr}.1.log`), 'old rotated');

      // Create a recent file that should NOT be deleted
      const recentDate = new Date().toISOString().slice(0, 10);
      writeFileSync(join(logDir, `oria-${recentDate}.log`), 'recent');

      // Constructing LoggerService triggers cleanupOldLogs()
      createLoggerService();

      expect(existsSync(join(logDir, `oria-${oldDateStr}.log`))).toBe(false);
      expect(existsSync(join(logDir, `newcc-${oldDateStr}.1.log`))).toBe(false);
      expect(existsSync(join(logDir, `oria-${recentDate}.log`))).toBe(true);
    });

    it('does not delete files that are not old-cc log files', () => {
      mkdirSync(logDir, { recursive: true });
      writeFileSync(join(logDir, 'other-app.log'), 'not ours');
      writeFileSync(join(logDir, 'readme.txt'), 'readme');

      createLoggerService();

      expect(existsSync(join(logDir, 'other-app.log'))).toBe(true);
      expect(existsSync(join(logDir, 'readme.txt'))).toBe(true);
    });
  });

  describe('secret / PII redaction (parity with Sentry scrubber)', () => {
    it('redacts API keys, emails, and JWTs from log messages', () => {
      const svc = createLoggerService();
      svc.configure({ level: 'debug' });
      svc.log('error', 'auth failed api_key=sk-live-abc123 for user@example.com');
      svc.log('error', 'token eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.sig-part');

      const [first, second] = svc.getEntries();
      expect(first.message).not.toContain('sk-live-abc123');
      expect(first.message).not.toContain('user@example.com');
      expect(first.message).toContain('[REDACTED]');
      expect(second.message).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9');
    });

    it('redacts secret-shaped fields inside structured data', () => {
      const svc = createLoggerService();
      svc.configure({ level: 'debug' });
      svc.log('info', 'mcp add', 'mcp', {
        server: 'filesystem',
        env: { API_KEY: 'sk-secret-value', PATH: '/usr/bin' },
        headers: { Authorization: 'Bearer super-secret' },
      });

      const entry = svc.getEntries()[0];
      const data = entry.data as { env: Record<string, string>; headers: Record<string, string> };
      expect(data.env.API_KEY).toBe('[REDACTED]');
      expect(data.headers.Authorization).toBe('[REDACTED]');
      expect(JSON.stringify(entry)).not.toContain('sk-secret-value');
      expect(JSON.stringify(entry)).not.toContain('super-secret');
    });

    it('keeps non-sensitive messages readable', () => {
      const svc = createLoggerService();
      svc.configure({ level: 'debug' });
      svc.log('info', 'server started on port 7777', 'app', { port: 7777 });

      const entry = svc.getEntries()[0];
      expect(entry.message).toBe('server started on port 7777');
      expect(entry.data).toEqual({ port: 7777 });
    });
  });
});
