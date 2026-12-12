import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareManagedPluginStorageRoot } from '@electron/modules/plugins/plugin-package-security';
import {
  PluginDeclarationError,
  inspectPluginPackageDeclarations,
} from '@electron/modules/plugins/plugin-declaration-parser';

const SECRET_MATERIAL = ['super-secret-token', '/private/fixture/command', 'Bearer fixture-secret'];

function mcpEnvelope(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    mcpServers: [
      {
        id: 'fixture-server',
        transport: 'stdio',
        runtime: {
          executable: 'managed-package',
          relativeExecutable: 'bin/server',
          args: ['--mode', 'safe'],
        },
        requiredComponents: ['account-basic'],
      },
    ],
    ...overrides,
  };
}

function appEnvelope(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    apps: [{ id: 'desktop-card' }],
    hooks: [
      {
        id: 'status-note',
        event: 'connector.status.changed',
        scopes: ['connector.status.read', 'ui.notice.write'],
        action: { type: 'show-status-notice', code: 'connector-ready' },
      },
    ],
    ...overrides,
  };
}

describe('secure plugin declaration parsing', () => {
  let fixtureRoot: string;
  let managedPath: string;
  let packagePath: string;

  beforeEach(() => {
    fixtureRoot = mkdtempSync(join(tmpdir(), 'newcc-declaration-parser-'));
    managedPath = join(fixtureRoot, 'managed');
    packagePath = join(managedPath, 'package');
    mkdirSync(packagePath, { recursive: true });
  });

  afterEach(() => {
    rmSync(fixtureRoot, { recursive: true, force: true });
  });

  function inspect(root = packagePath) {
    return inspectPluginPackageDeclarations(prepareManagedPluginStorageRoot(managedPath), root);
  }

  function writeJson(name: '.app.json' | '.mcp.json', value: unknown): void {
    writeFileSync(join(packagePath, name), JSON.stringify(value), 'utf8');
  }

  function writeManagedExecutable(relativePath = 'bin/server'): void {
    const executablePath = join(packagePath, relativePath);
    mkdirSync(dirname(executablePath), { recursive: true });
    writeFileSync(executablePath, '#!/bin/sh\nexit 99\n', 'utf8');
    chmodSync(executablePath, 0o755);
  }

  function expectSafeRejection(run: () => unknown, code?: string): void {
    let failure: unknown;
    try {
      run();
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(PluginDeclarationError);
    if (code) expect((failure as PluginDeclarationError).code).toBe(code);
    const message = failure instanceof Error ? failure.message : String(failure);
    for (const secret of SECRET_MATERIAL) expect(message).not.toContain(secret);
    expect(message.length).toBeLessThan(180);
  }

  it('reads only the two direct declaration candidates and returns typed inert App/Hook inventory', () => {
    writeManagedExecutable();
    writeJson('.mcp.json', mcpEnvelope());
    writeJson('.app.json', appEnvelope());
    mkdirSync(join(packagePath, 'nested'), { recursive: true });
    writeFileSync(
      join(packagePath, 'nested', '.mcp.json'),
      JSON.stringify({ command: SECRET_MATERIAL[0] })
    );
    writeFileSync(join(managedPath, '.app.json'), JSON.stringify({ command: SECRET_MATERIAL[1] }));
    writeFileSync(join(packagePath, 'other.mcp.json'), JSON.stringify({ env: SECRET_MATERIAL[2] }));

    const result = inspect();

    expect(result.declarations).toEqual([
      {
        kind: 'app',
        key: 'desktop-card',
        support: 'unsupported',
      },
      {
        kind: 'hook',
        key: 'status-note',
        event: 'connector.status.changed',
        scopes: ['connector.status.read', 'ui.notice.write'],
        action: { type: 'show-status-notice', code: 'connector-ready' },
        support: 'unsupported',
      },
      {
        kind: 'mcp',
        key: 'fixture-server',
        transport: 'stdio',
        runtime: {
          executable: 'managed-package',
          relativeExecutable: 'bin/server',
          args: ['--mode', 'safe'],
        },
        requiredComponents: ['account-basic'],
      },
    ]);
  });

  it.each([
    ['managed root itself', () => managedPath],
    ['managed root ancestor', () => fixtureRoot],
    ['nested package root', () => join(packagePath, 'nested-package')],
  ])('rejects a %s rather than accepting a wrong package location', (_, locate) => {
    const candidate = locate();
    mkdirSync(candidate, { recursive: true });
    writeFileSync(join(candidate, '.mcp.json'), JSON.stringify(mcpEnvelope()));
    expectSafeRejection(() => inspect(candidate), 'unsafe_path');
  });

  it.each(['leaf', 'package'] as const)('rejects a %s symbolic link', (linkedPart) => {
    const external = join(fixtureRoot, 'external');
    mkdirSync(external, { recursive: true });
    writeFileSync(join(external, '.mcp.json'), JSON.stringify(mcpEnvelope()));
    if (linkedPart === 'leaf') {
      symlinkSync(join(external, '.mcp.json'), join(packagePath, '.mcp.json'));
    } else {
      rmSync(packagePath, { recursive: true, force: true });
      symlinkSync(external, packagePath, process.platform === 'win32' ? 'junction' : 'dir');
    }
    expectSafeRejection(() => inspect(), 'unsafe_path');
  });

  it('rejects a captured managed root whose inode is swapped before inspection', () => {
    writeJson('.app.json', appEnvelope());
    const captured = prepareManagedPluginStorageRoot(managedPath);
    const movedRoot = join(fixtureRoot, 'managed-original');
    renameSync(managedPath, movedRoot);
    mkdirSync(packagePath, { recursive: true });
    writeFileSync(join(packagePath, '.app.json'), JSON.stringify(appEnvelope()));

    expectSafeRejection(
      () => inspectPluginPackageDeclarations(captured, packagePath),
      'unsafe_path'
    );
  });

  it('rejects a special declaration file', () => {
    if (process.platform === 'win32') return;
    const fifoPath = join(packagePath, '.mcp.json');
    expect(spawnSync('mkfifo', [fifoPath]).status).toBe(0);
    expectSafeRejection(() => inspect(), 'unsafe_file');
  });

  it.each([
    ['oversize', Buffer.alloc(64 * 1024 + 1, 0x20), 'file_too_large'],
    ['BOM', Buffer.from(`\ufeff${JSON.stringify(mcpEnvelope())}`), 'invalid_encoding'],
    ['NUL', Buffer.from(`${JSON.stringify(mcpEnvelope())}\0`), 'invalid_encoding'],
    ['invalid UTF-8', Buffer.from([0xc3, 0x28]), 'invalid_encoding'],
    [
      'invalid JSON',
      Buffer.from(`{"schemaVersion":1,"token":"${SECRET_MATERIAL[0]}"`),
      'invalid_json',
    ],
  ])('rejects %s bytes with a sanitized error', (_, bytes, code) => {
    writeFileSync(join(packagePath, '.mcp.json'), bytes);
    expectSafeRejection(() => inspect(), code);
  });

  it.each([
    ['excess depth', JSON.parse(`{"nested":${'{"a":'.repeat(20)}null${'}'.repeat(20)}}`)],
    [
      'excess keys',
      Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`k${index}`, index])),
    ],
    ['excess array', { mcpServers: Array.from({ length: 65 }, () => ({})) }],
    ['excess string', { note: 'x'.repeat(4_097) }],
    ['prototype key', JSON.parse('{"__proto__":{"polluted":true}}')],
  ])('rejects JSON with %s', (_, malicious) => {
    writeJson('.mcp.json', { schemaVersion: 1, ...malicious });
    expectSafeRejection(() => inspect(), 'schema_invalid');
  });

  it.each([
    [
      'unknown executable field',
      mcpEnvelope({
        mcpServers: [
          {
            id: 'fixture-server',
            transport: 'stdio',
            runtime: {
              executable: 'managed-package',
              relativeExecutable: 'bin/server',
              args: [],
              command: SECRET_MATERIAL[0],
            },
            requiredComponents: [],
          },
        ],
      }),
    ],
    [
      'duplicate normalized key',
      mcpEnvelope({
        mcpServers: [
          {
            id: 'Duplicate Key',
            transport: 'stdio',
            runtime: { executable: 'managed-package', relativeExecutable: 'bin/a', args: [] },
            requiredComponents: [],
          },
          {
            id: 'duplicate-key',
            transport: 'stdio',
            runtime: { executable: 'managed-package', relativeExecutable: 'bin/b', args: [] },
            requiredComponents: [],
          },
        ],
      }),
    ],
    [
      'unknown transport',
      mcpEnvelope({
        mcpServers: [
          {
            id: 'fixture-server',
            transport: 'http',
            runtime: { executable: 'managed-package', relativeExecutable: 'bin/server', args: [] },
            requiredComponents: [],
          },
        ],
      }),
    ],
    ['top-level command material', mcpEnvelope({ command: SECRET_MATERIAL[1] })],
    ['environment material', mcpEnvelope({ env: { TOKEN: SECRET_MATERIAL[0] } })],
    ['header material', mcpEnvelope({ headers: { Authorization: SECRET_MATERIAL[2] } })],
    [
      'absolute executable path',
      mcpEnvelope({
        mcpServers: [
          {
            id: 'fixture-server',
            transport: 'stdio',
            runtime: {
              executable: 'managed-package',
              relativeExecutable: SECRET_MATERIAL[1],
              args: [],
            },
            requiredComponents: [],
          },
        ],
      }),
    ],
    [
      'unsafe executable path grammar',
      mcpEnvelope({
        mcpServers: [
          {
            id: 'fixture-server',
            transport: 'stdio',
            runtime: {
              executable: 'managed-package',
              relativeExecutable: 'bin/server;super-secret-token',
              args: [],
            },
            requiredComponents: [],
          },
        ],
      }),
    ],
  ])('rejects %s without reflecting untrusted material', (_, value) => {
    writeJson('.mcp.json', value);
    expectSafeRejection(() => inspect(), 'schema_invalid');
  });

  it.each([
    ['manifest hook', { hooks: appEnvelope().hooks }],
    ['command', { command: SECRET_MATERIAL[0] }],
    ['module', { module: SECRET_MATERIAL[1] }],
    ['matcher', { matcher: SECRET_MATERIAL[0] }],
    ['timeout', { timeout: 10 }],
    ['path', { path: SECRET_MATERIAL[1] }],
    ['network', { network: true }],
    ['filesystem', { filesystem: true }],
    ['secret', { secret: SECRET_MATERIAL[0] }],
    ['prompt', { prompt: SECRET_MATERIAL[0] }],
    ['tool-input', { 'tool-input': SECRET_MATERIAL[0] }],
  ])('rejects Hook executable material in %s fields', (_, forbidden) => {
    const hook = { ...(appEnvelope().hooks as Record<string, unknown>[])[0], ...forbidden };
    writeJson('.app.json', appEnvelope({ hooks: [hook] }));
    expectSafeRejection(() => inspect(), 'schema_invalid');
  });

  it('rejects more than 32 hooks and invalid event, scopes, action, or normalized IDs', () => {
    const validHook = (appEnvelope().hooks as Record<string, unknown>[])[0];
    const invalidCases = [
      Array.from({ length: 33 }, (_, index) => ({ ...validHook, id: `hook-${index}` })),
      [{ ...validHook, id: '-not-normalized' }],
      [{ ...validHook, event: 'tool.completed' }],
      [{ ...validHook, scopes: ['connector.status.read', 'secrets.read'] }],
      [{ ...validHook, action: { type: 'show-status-notice', code: 'connector-failed' } }],
    ];
    for (const hooks of invalidCases) {
      writeJson('.app.json', appEnvelope({ hooks }));
      expectSafeRejection(() => inspect(), 'schema_invalid');
    }
  });

  it('includes executable mode in package inspection without executing the file', () => {
    writeJson('.mcp.json', mcpEnvelope());
    writeManagedExecutable();

    const result = inspect();

    expect(result.packageEntries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'bin/server',
          kind: 'regular-file',
          executable: process.platform !== 'win32',
        }),
      ])
    );
  });

  const immutableSnapshotAttacks = (
    [
      ['same-size file rewrite', 'rewrite'],
      ['executable chmod during read', 'chmod'],
      ['nested directory replacement', 'directory'],
    ] as const
  ).filter(([, attack]) => process.platform !== 'win32' || attack !== 'chmod');

  it.each(immutableSnapshotAttacks)(
    'rejects a %s during its immutable package snapshot',
    async (_, attack) => {
      writeJson('.app.json', appEnvelope());
      const target =
        attack === 'directory'
          ? join(packagePath, 'nested', 'payload.txt')
          : join(packagePath, 'bin', 'server');
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, attack === 'rewrite' ? 'safe' : 'payload', 'utf8');
      if (attack === 'chmod') chmodSync(target, 0o755);

      let triggered = false;
      vi.resetModules();
      vi.doMock('node:fs', async () => {
        const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
        const pathsByDescriptor = new Map<number, string>();
        const frozenByDescriptor = new Map<number, import('node:fs').BigIntStats>();
        const frozenByPath = new Map<string, import('node:fs').BigIntStats>();
        const patched = {
          ...actual,
          openSync(path: import('node:fs').PathLike, flags: string | number, mode?: number) {
            const descriptor = actual.openSync(path, flags, mode);
            pathsByDescriptor.set(descriptor, String(path));
            return descriptor;
          },
          closeSync(descriptor: number) {
            pathsByDescriptor.delete(descriptor);
            frozenByDescriptor.delete(descriptor);
            return actual.closeSync(descriptor);
          },
          fstatSync(
            descriptor: number,
            options?: import('node:fs').StatOptions
          ): import('node:fs').Stats | import('node:fs').BigIntStats {
            const frozen = frozenByDescriptor.get(descriptor);
            if (frozen && options && 'bigint' in options && options.bigint) return frozen;
            return actual.fstatSync(descriptor, options as never);
          },
          lstatSync(
            path: import('node:fs').PathLike,
            options?: import('node:fs').StatOptions
          ): import('node:fs').Stats | import('node:fs').BigIntStats {
            const frozen = frozenByPath.get(String(path));
            if (frozen && options && 'bigint' in options && options.bigint) return frozen;
            return actual.lstatSync(path, options as never);
          },
          readSync(...args: Parameters<typeof actual.readSync>) {
            const count = (actual.readSync as (...values: unknown[]) => number)(...args);
            if (!triggered && pathsByDescriptor.get(args[0]) === target) {
              triggered = true;
              if (attack === 'rewrite') {
                // Same-size body with metadata frozen at the pre-rewrite
                // snapshot: mtime/ctime may not tick within one filesystem
                // quantum, so the product must compare bytes, not only stats.
                const prior = actual.lstatSync(target, { bigint: true });
                actual.writeFileSync(target, 'evil', 'utf8');
                frozenByDescriptor.set(args[0], prior);
                frozenByPath.set(target, prior);
              } else if (attack === 'chmod') {
                actual.chmodSync(target, 0o644);
              } else {
                const prior = join(packagePath, 'nested-prior');
                actual.renameSync(dirname(target), prior);
                actual.mkdirSync(dirname(target));
                actual.writeFileSync(target, 'payload', 'utf8');
              }
            }
            return count;
          },
        };
        return { ...patched, default: patched };
      });
      const {
        inspectPluginPackageDeclarations: inspectWithAttack,
        PluginDeclarationError: ErrorType,
      } = await import('@electron/modules/plugins/plugin-declaration-parser');
      const { prepareManagedPluginStorageRoot: prepareRoot } =
        await import('@electron/modules/plugins/plugin-package-security');

      expect(() => inspectWithAttack(prepareRoot(managedPath), packagePath)).toThrow(ErrorType);
      expect(triggered).toBe(true);
      vi.doUnmock('node:fs');
      vi.resetModules();
    }
  );
});
