import {
  chmodSync,
  closeSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  configureMcpSettingsStorage,
  getMcpSettingsPath,
  McpSettingsConflictError,
  mutateMcpSettingsFile,
  readMcpSettingsFile,
  writeMcpSettingsFileAtomically,
} from '../../electron/modules/mcp/settings-store';

const originalHome = process.env.HOME;

function snapshotFile(filePath: string) {
  const stat = statSync(filePath);
  return {
    contents: readFileSync(filePath, 'utf8'),
    mode: stat.mode & 0o777,
    mtimeMs: stat.mtimeMs,
  };
}

describe('MCP settings file security', () => {
  afterEach(() => {
    if (originalHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = originalHome;
    }
    vi.resetModules();
  });

  it('atomically replaces settings with owner-only POSIX mode where supported', async () => {
    const home = mkdtempSync(join(tmpdir(), 'newcc-mcp-settings-'));
    process.env.HOME = home;
    vi.resetModules();

    const serviceSettingsStore = await import('../../electron/modules/mcp/settings-store');
    serviceSettingsStore.configureMcpSettingsStorage({
      userDataDir: join(home, '.newcc'),
      migrateLegacy: false,
    });
    const { mcpHostService } = await import('../../electron/modules/mcp/service');
    const settingsPath = join(home, '.newcc', 'mcp-settings.json');
    let originalFd: number | undefined;

    try {
      mcpHostService.addServer('secure', {
        type: 'stdio',
        command: 'node',
        args: ['first.mjs'],
        disabled: true,
      });
      const originalContents = readFileSync(settingsPath, 'utf8');
      originalFd = openSync(settingsPath, 'r');
      if (process.platform === 'win32') {
        closeSync(originalFd);
        originalFd = undefined;
      }

      mcpHostService.addServer('second', {
        type: 'stdio',
        command: 'node',
        args: ['second.mjs'],
        disabled: true,
      });

      expect(JSON.parse(readFileSync(settingsPath, 'utf8')).mcpServers).toEqual({
        secure: {
          type: 'stdio',
          command: 'node',
          args: ['first.mjs'],
          disabled: true,
        },
        second: {
          type: 'stdio',
          command: 'node',
          args: ['second.mjs'],
          disabled: true,
        },
      });
      if (originalFd !== undefined) {
        expect(readFileSync(originalFd, 'utf8')).toBe(originalContents);
      }
      const settingsStat = statSync(settingsPath);
      expect(settingsStat.isFile()).toBe(true);
      if (process.platform !== 'win32') {
        expect(settingsStat.mode & 0o777).toBe(0o600);
      }
      expect(readdirSync(join(home, '.newcc'))).toEqual(['mcp-settings.json']);
    } finally {
      if (originalFd !== undefined) closeSync(originalFd);
      await mcpHostService.shutdown();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('hardens an existing settings file before loading it where POSIX modes are supported', async () => {
    const home = mkdtempSync(join(tmpdir(), 'newcc-mcp-settings-existing-'));
    const settingsDir = join(home, '.newcc');
    const settingsPath = join(settingsDir, 'mcp-settings.json');
    mkdirSync(settingsDir, { recursive: true });
    writeFileSync(settingsPath, JSON.stringify({ mcpServers: {} }), { mode: 0o644 });
    chmodSync(settingsPath, 0o644);
    process.env.HOME = home;
    vi.resetModules();

    const serviceSettingsStore = await import('../../electron/modules/mcp/settings-store');
    serviceSettingsStore.configureMcpSettingsStorage({
      userDataDir: settingsDir,
      migrateLegacy: false,
    });
    const { mcpHostService } = await import('../../electron/modules/mcp/service');
    try {
      await mcpHostService.initialize();
      const settingsStat = statSync(settingsPath);
      expect(settingsStat.isFile()).toBe(true);
      if (process.platform !== 'win32') {
        expect(settingsStat.mode & 0o777).toBe(0o600);
      }
    } finally {
      await mcpHostService.shutdown();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('rejects a settings symlink without touching its external target', () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-mcp-settings-link-'));
    const settingsDir = join(root, 'profile');
    const externalPath = join(root, 'external-settings.json');
    const settingsPath = join(settingsDir, 'mcp-settings.json');
    mkdirSync(settingsDir, { recursive: true });
    writeFileSync(externalPath, JSON.stringify({ mcpServers: {} }), { mode: 0o644 });
    chmodSync(externalPath, 0o644);
    const oldTime = new Date(Date.now() - 60_000);
    utimesSync(externalPath, oldTime, oldTime);
    symlinkSync(externalPath, settingsPath);
    const before = snapshotFile(externalPath);

    try {
      expect(() => readMcpSettingsFile(settingsPath)).toThrow(/symbolic link|unsafe/i);
      expect(snapshotFile(externalPath)).toEqual(before);
      expect(lstatSync(settingsPath).isSymbolicLink()).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects a hard-linked settings file without touching the external inode', () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-mcp-settings-hardlink-'));
    const settingsDir = join(root, 'profile');
    const externalPath = join(root, 'external-settings.json');
    const settingsPath = join(settingsDir, 'mcp-settings.json');
    mkdirSync(settingsDir, { recursive: true });
    writeFileSync(externalPath, JSON.stringify({ mcpServers: {} }), { mode: 0o644 });
    chmodSync(externalPath, 0o644);
    const oldTime = new Date(Date.now() - 60_000);
    utimesSync(externalPath, oldTime, oldTime);
    linkSync(externalPath, settingsPath);
    const before = snapshotFile(externalPath);

    try {
      expect(() => readMcpSettingsFile(settingsPath)).toThrow(/hard link|unsafe/i);
      expect(snapshotFile(externalPath)).toEqual(before);
      expect(statSync(externalPath).nlink).toBe(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects a non-regular settings entry before changing its permissions', () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-mcp-settings-directory-'));
    const settingsPath = join(root, 'mcp-settings.json');
    mkdirSync(settingsPath, { mode: 0o755 });
    chmodSync(settingsPath, 0o755);
    const beforeMode = statSync(settingsPath).mode & 0o777;

    try {
      expect(() => readMcpSettingsFile(settingsPath)).toThrow(/regular file|unsafe/i);
      expect(statSync(settingsPath).mode & 0o777).toBe(beforeMode);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects a symlinked settings root without touching the external directory', () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-mcp-root-link-'));
    const externalDir = join(root, 'external-profile');
    const userDataLink = join(root, 'profile-link');
    mkdirSync(externalDir, { mode: 0o700 });
    writeFileSync(join(externalDir, 'sentinel'), 'unchanged', 'utf8');
    symlinkSync(externalDir, userDataLink);
    const before = statSync(externalDir);

    try {
      expect(() =>
        configureMcpSettingsStorage({ userDataDir: userDataLink, migrateLegacy: false })
      ).toThrow(/symbolic link|unsafe/i);
      expect(readFileSync(join(externalDir, 'sentinel'), 'utf8')).toBe('unchanged');
      expect(statSync(externalDir).mode & 0o777).toBe(before.mode & 0o777);
      expect(statSync(externalDir).mtimeMs).toBe(before.mtimeMs);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects a symlinked lock without unlinking it or touching its target', () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-mcp-lock-link-'));
    const settingsPath = join(root, 'mcp-settings.json');
    const lockPath = join(root, '.mcp-settings.json.lock');
    const externalPath = join(root, 'external-lock');
    writeFileSync(externalPath, 'external sentinel', { mode: 0o644 });
    chmodSync(externalPath, 0o644);
    const oldTime = new Date(Date.now() - 60_000);
    utimesSync(externalPath, oldTime, oldTime);
    symlinkSync(externalPath, lockPath);
    const before = snapshotFile(externalPath);

    try {
      expect(() =>
        mutateMcpSettingsFile(settingsPath, (settings) => {
          settings.mcpServers.blocked = { type: 'stdio', command: 'node', disabled: true };
        })
      ).toThrow(/lock|symbolic link|unsafe/i);
      expect(snapshotFile(externalPath)).toEqual(before);
      expect(lstatSync(lockPath).isSymbolicLink()).toBe(true);
      expect(() => statSync(settingsPath)).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('scopes storage to Electron userData and migrates legacy settings only once', () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-mcp-migration-'));
    const userData = join(root, 'profile-a');
    const legacyHome = join(root, 'home');
    const legacyDir = join(legacyHome, '.newcc');
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(
      join(legacyDir, 'mcp-settings.json'),
      JSON.stringify({
        mcpServers: {
          legacy: { type: 'stdio', command: 'node', args: ['legacy.mjs'], disabled: true },
        },
      })
    );
    chmodSync(join(legacyDir, 'mcp-settings.json'), 0o644);

    try {
      const settingsPath = configureMcpSettingsStorage({
        userDataDir: userData,
        legacyHomeDir: legacyHome,
      });
      expect(settingsPath).toBe(join(userData, 'mcp-settings.json'));
      expect(getMcpSettingsPath()).toBe(settingsPath);
      expect(readMcpSettingsFile(settingsPath).mcpServers).toHaveProperty('legacy');
      const legacyStat = statSync(join(legacyDir, 'mcp-settings.json'));
      expect(legacyStat.isFile()).toBe(true);
      if (process.platform !== 'win32') {
        expect(legacyStat.mode & 0o777).toBe(0o644);
      }

      mutateMcpSettingsFile(settingsPath, (settings) => {
        settings.mcpServers.current = {
          type: 'stdio',
          command: 'node',
          args: ['current.mjs'],
          disabled: true,
        };
      });
      configureMcpSettingsStorage({ userDataDir: userData, legacyHomeDir: legacyHome });
      expect(Object.keys(readMcpSettingsFile(settingsPath).mcpServers).sort()).toEqual([
        'current',
        'legacy',
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects a symlinked legacy settings file without copying or touching its target', () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-mcp-migration-link-'));
    const userData = join(root, 'profile');
    const legacyHome = join(root, 'home');
    const legacyDir = join(legacyHome, '.newcc');
    const externalPath = join(root, 'external-legacy.json');
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(externalPath, JSON.stringify({ mcpServers: {} }), { mode: 0o644 });
    chmodSync(externalPath, 0o644);
    const oldTime = new Date(Date.now() - 60_000);
    utimesSync(externalPath, oldTime, oldTime);
    symlinkSync(externalPath, join(legacyDir, 'mcp-settings.json'));
    const before = snapshotFile(externalPath);

    try {
      expect(() =>
        configureMcpSettingsStorage({ userDataDir: userData, legacyHomeDir: legacyHome })
      ).toThrow(/symbolic link|unsafe/i);
      expect(snapshotFile(externalPath)).toEqual(before);
      expect(() => statSync(join(userData, 'mcp-settings.json'))).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects a stale snapshot instead of overwriting another writer', () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-mcp-cas-'));
    const settingsPath = join(root, 'mcp-settings.json');
    try {
      const stale = readMcpSettingsFile(settingsPath);
      mutateMcpSettingsFile(settingsPath, (settings) => {
        settings.mcpServers.concurrent = {
          type: 'stdio',
          command: 'node',
          disabled: true,
        };
      });
      stale.mcpServers.stale = { type: 'stdio', command: 'node', disabled: true };

      expect(() => writeMcpSettingsFileAtomically(settingsPath, stale)).toThrow(
        McpSettingsConflictError
      );
      expect(readMcpSettingsFile(settingsPath).mcpServers).toEqual({
        concurrent: { type: 'stdio', command: 'node', disabled: true },
      });
      expect(readdirSync(root)).toEqual(['mcp-settings.json']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
