import { describe, expect, it, vi } from 'vitest';

import {
  applyOriaCoreWorkspaceConfigPatch,
  ORIA_CORE_WORKSPACE_CONFIG_KEYS,
  parseOriaCoreWorkspaceConfigPayload,
} from '../../electron/modules/oria-engine/workspace-config';
import { createInvalidOriaCoreRuntimeService } from '../../electron/modules/oria-engine/service';
import { createOriaCoreRuntimeService } from '../../electron/modules/oria-engine/service';
import type {
  OriaCoreGatewayEvent,
  OriaCoreRestBackendPort,
  OriaCoreRuntimeStatus,
} from '../../electron/modules/oria-engine';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function stubSupervisor() {
  const status: OriaCoreRuntimeStatus = {
    state: 'ready',
    version: 'fixture-version',
    commit: 'fixture-commit',
  };
  return {
    port: {
      start: vi.fn(async () => status),
      getStatus: vi.fn(() => status),
      request: vi.fn(async () => ({})),
      stop: vi.fn(async () => undefined),
      onGatewayEvent: (_listener: (event: OriaCoreGatewayEvent) => void) => () => undefined,
      onStatus: (_listener: (status: OriaCoreRuntimeStatus) => void) => () => undefined,
    },
  };
}

function restBackend(): OriaCoreRestBackendPort {
  return {
    resolveEndpoint: async () => ({ baseUrl: 'http://127.0.0.1:41999', token: 'tok' }),
    stop: vi.fn(async () => undefined),
  };
}

const VALID_RECORD = {
  terminal: {
    cwd: '/work/project',
    docker_image: 'registry.example/work:dev',
    ssh_host: 'build.example',
    ssh_user: 'dev',
    ssh_port: 2222,
    ssh_key: '~/.ssh/work-identity',
    ssh_password: 'fixture-password',
    ssh_passphrase: 'fixture-passphrase',
    persistent_shell: false,
    env_passthrough: ['ORIA_CORE_DEBUG'],
  },
  desktop: {
    device_alias: 'Studio monitor',
    remote_vnc_port: 5905,
    repo_scan_enabled: false,
    repo_scan_roots: ['/work'],
    repo_scan_exclude_paths: ['/work/vendor'],
  },
  code_execution: { mode: 'strict' },
  file_read_max_chars: 50_000,
  // Undeclared keys (including credential-shaped ones) must never surface.
  openai: { api_key: 'sk-secret' },
};

describe('Hermes workspace config registry', () => {
  it('declares the official workspace key paths', () => {
    expect(
      Object.values(ORIA_CORE_WORKSPACE_CONFIG_KEYS)
        .map((entry) => entry.path)
        .sort()
    ).toEqual(
      [
        'code_execution.mode',
        'desktop.device_alias',
        'desktop.remote_vnc_port',
        'desktop.repo_scan_enabled',
        'desktop.repo_scan_exclude_paths',
        'desktop.repo_scan_roots',
        'file_read_max_chars',
        'terminal.cwd',
        'terminal.docker_image',
        'terminal.env_passthrough',
        'terminal.persistent_shell',
        'terminal.ssh_host',
        'terminal.ssh_user',
        'terminal.ssh_port',
        'terminal.ssh_key',
      ].sort()
    );
  });

  it('declares the environment setup defaults', () => {
    expect(ORIA_CORE_WORKSPACE_CONFIG_KEYS).toMatchObject({
      dockerImage: { officialDefault: 'oria/shared-desktop:latest' },
      sshHost: { officialDefault: '' },
      sshUser: { officialDefault: '' },
      sshPort: { officialDefault: 22 },
      remoteVncPort: { officialDefault: 5900 },
      sshKey: { officialDefault: '' },
    });
  });

  it('parses a valid payload into the camelCase slice without undeclared keys', () => {
    expect(parseOriaCoreWorkspaceConfigPayload(VALID_RECORD)).toEqual({
      terminalCwd: '/work/project',
      dockerImage: 'registry.example/work:dev',
      sshHost: 'build.example',
      sshUser: 'dev',
      sshPort: 2222,
      deviceAlias: 'Studio monitor',
      remoteVncPort: 5905,
      sshKey: '~/.ssh/work-identity',
      repoScanEnabled: false,
      repoScanRoots: ['/work'],
      repoScanExcludePaths: ['/work/vendor'],
      codeExecutionMode: 'strict',
      persistentShell: false,
      envPassthrough: ['ORIA_CORE_DEBUG'],
      fileReadMaxChars: 50_000,
    });
  });

  it('maps missing or null keys to null', () => {
    expect(parseOriaCoreWorkspaceConfigPayload({ terminal: { cwd: null } })).toEqual({
      terminalCwd: null,
      dockerImage: null,
      sshHost: null,
      sshUser: null,
      sshPort: null,
      deviceAlias: null,
      remoteVncPort: null,
      sshKey: null,
      repoScanEnabled: null,
      repoScanRoots: null,
      repoScanExcludePaths: null,
      codeExecutionMode: null,
      persistentShell: null,
      envPassthrough: null,
      fileReadMaxChars: null,
    });
  });

  it('rejects malformed payloads fail-closed', () => {
    expect(() => parseOriaCoreWorkspaceConfigPayload(null)).toThrow(/invalid workspace config/);
    expect(() => parseOriaCoreWorkspaceConfigPayload([])).toThrow(/invalid workspace config/);
    expect(() => parseOriaCoreWorkspaceConfigPayload({ file_read_max_chars: 'lots' })).toThrow(
      /file_read_max_chars/
    );
    expect(() => parseOriaCoreWorkspaceConfigPayload({ terminal: { cwd: 42 } })).toThrow(
      /terminal\.cwd/
    );
    expect(() =>
      parseOriaCoreWorkspaceConfigPayload({ terminal: { env_passthrough: ['NOT AN ENV'] } })
    ).toThrow(/terminal\.env_passthrough/);
    expect(() => parseOriaCoreWorkspaceConfigPayload({ code_execution: { mode: 'yolo' } })).toThrow(
      /code_execution\.mode/
    );
    expect(() =>
      parseOriaCoreWorkspaceConfigPayload({ desktop: { repo_scan_enabled: 'yes' } })
    ).toThrow(/desktop\.repo_scan_enabled/);
  });

  it.each([
    ['dockerImage', 'docker_image', [false, 'a'.repeat(513)]],
    ['sshHost', 'ssh_host', [5, 'a'.repeat(256)]],
    ['sshUser', 'ssh_user', [[], 'a'.repeat(129)]],
    ['sshPort', 'ssh_port', ['22', 0, 65536, 70000, 22.5]],
    [
      'sshKey',
      'ssh_key',
      [
        {},
        '/' + 'a'.repeat(4096),
        '-----BEGIN OPENSSH PRIVATE KEY-----',
        '-----BEGIN RSA PRIVATE KEY-----\nfixture\n-----END RSA PRIVATE KEY-----',
        'ssh-ed25519 AAAAfixture user@host',
        'PuTTY-User-Key-File-3: ssh-ed25519',
        '---- BEGIN SSH2 PUBLIC KEY ----',
        'b3BlbnNzaC1rZXktdjEAAAAAfixture',
        '/tmp/id\nfixture',
        '/tmp/id\0fixture',
      ],
    ],
  ] as const)('rejects invalid %s values on reads and writes', (key, path, invalid) => {
    for (const value of invalid) {
      expect(() => parseOriaCoreWorkspaceConfigPayload({ terminal: { [path]: value } })).toThrow(
        `invalid value for workspace config key terminal.${path}`
      );
      expect(() => applyOriaCoreWorkspaceConfigPatch({}, { [key]: value })).toThrow(
        'Invalid Oria Core workspace config patch'
      );
    }
  });

  it('accepts the declared limits and supports clearing an optional SSH identity', () => {
    const patch = {
      dockerImage: 'a'.repeat(512),
      sshHost: 'b'.repeat(255),
      sshUser: 'c'.repeat(128),
      sshPort: 65535,
      sshKey: '/' + 'a'.repeat(4095),
    };
    const merged = applyOriaCoreWorkspaceConfigPatch({}, patch);
    expect(parseOriaCoreWorkspaceConfigPayload(merged)).toMatchObject(patch);
    const cleared = applyOriaCoreWorkspaceConfigPatch(merged, { sshKey: '', sshPort: 1 });
    expect(parseOriaCoreWorkspaceConfigPayload(cleared)).toMatchObject({ sshKey: '', sshPort: 1 });
  });

  it.each([
    '/home/dev/.ssh/id',
    '~/.ssh/my key',
    'id_ed25519',
    'keys/team identity',
    'ssh-office keys/team-identity',
    './keys/id',
    'C:\\Users\\Dev Doe\\.ssh\\id',
    '\\\\server\\share\\keys\\id',
    '//server/share/key',
  ])('round-trips identity-file path %s unchanged', (sshKey) => {
    const merged = applyOriaCoreWorkspaceConfigPatch({}, { sshKey });
    expect(merged).toEqual({ terminal: { ssh_key: sshKey } });
    expect(parseOriaCoreWorkspaceConfigPayload(merged).sshKey).toBe(sshKey);
  });

  it('rejects credential fields in a renderer patch', () => {
    for (const key of ['sshPassword', 'sshPassphrase', 'sshPrivateKey', 'terminal.ssh_password']) {
      expect(() => applyOriaCoreWorkspaceConfigPatch({}, { [key]: 'fixture' })).toThrow(
        'Invalid Oria Core workspace config patch'
      );
    }
  });

  it('keeps the existing relative path semantics for cwd and scan roots', () => {
    const patch = { terminalCwd: 'project', repoScanRoots: ['repos'] };
    expect(
      parseOriaCoreWorkspaceConfigPayload(applyOriaCoreWorkspaceConfigPatch({}, patch))
    ).toMatchObject(patch);
  });
});

describe('applyOriaCoreWorkspaceConfigPatch', () => {
  it('merges a validated patch without touching undeclared keys', () => {
    const merged = applyOriaCoreWorkspaceConfigPatch(VALID_RECORD, {
      terminalCwd: '/tmp',
      fileReadMaxChars: 10_000,
    });
    expect(merged).toMatchObject({
      terminal: { cwd: '/tmp', persistent_shell: false, env_passthrough: ['ORIA_CORE_DEBUG'] },
      file_read_max_chars: 10_000,
      openai: { api_key: 'sk-secret' },
    });
    // The input record is never mutated in place.
    expect((VALID_RECORD.terminal as { cwd: string }).cwd).toBe('/work/project');
  });

  it('merges repoScanEnabled into the desktop section without touching siblings', () => {
    const merged = applyOriaCoreWorkspaceConfigPatch(VALID_RECORD, { repoScanEnabled: true });
    expect(merged.desktop).toEqual({
      device_alias: 'Studio monitor',
      remote_vnc_port: 5905,
      repo_scan_enabled: true,
      repo_scan_roots: ['/work'],
      repo_scan_exclude_paths: ['/work/vendor'],
    });
  });

  it('creates missing intermediate objects', () => {
    const merged = applyOriaCoreWorkspaceConfigPatch({}, { repoScanRoots: ['/work'] });
    expect(merged).toEqual({ desktop: { repo_scan_roots: ['/work'] } });
  });

  it('rejects unknown keys fail-closed', () => {
    expect(() => applyOriaCoreWorkspaceConfigPatch(VALID_RECORD, { bogusKey: true })).toThrow(
      /Invalid Oria Core workspace config patch/
    );
  });

  it('rejects invalid values fail-closed', () => {
    expect(() => applyOriaCoreWorkspaceConfigPatch(VALID_RECORD, { fileReadMaxChars: -5 })).toThrow(
      /Invalid Oria Core workspace config patch/
    );
    expect(() =>
      applyOriaCoreWorkspaceConfigPatch(VALID_RECORD, { envPassthrough: ['DROP TABLE'] })
    ).toThrow(/Invalid Oria Core workspace config patch/);
    expect(() =>
      applyOriaCoreWorkspaceConfigPatch(VALID_RECORD, { codeExecutionMode: 'yolo' })
    ).toThrow(/Invalid Oria Core workspace config patch/);
    expect(() =>
      applyOriaCoreWorkspaceConfigPatch(VALID_RECORD, { repoScanEnabled: 'off' })
    ).toThrow(/Invalid Oria Core workspace config patch/);
  });
});

describe('OriaCoreRuntimeService workspace config slice', () => {
  it('fails closed without a REST backend', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port);
    await expect(service.getOriaCoreWorkspaceConfig(1, { profile: null })).rejects.toThrow(
      /not available/
    );
    await expect(
      service.saveOriaCoreWorkspaceConfig(1, { profile: null, patch: { terminalCwd: '/tmp' } })
    ).rejects.toThrow(/not available/);
  });

  it('rejects from the invalid-runtime service', async () => {
    const service = createInvalidOriaCoreRuntimeService(new Error('missing runtime'));
    await expect(service.getOriaCoreWorkspaceConfig(1, { profile: null })).rejects.toThrow(
      /invalid/
    );
    await expect(
      service.saveOriaCoreWorkspaceConfig(1, { profile: null, patch: {} })
    ).rejects.toThrow(/invalid/);
  });

  it('reads the typed slice through GET /api/config', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async () => jsonResponse(200, VALID_RECORD));
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const result = await service.getOriaCoreWorkspaceConfig(1, { profile: 'work' });
      expect(result.profile).toBe('work');
      expect(result.values).toMatchObject({ terminalCwd: '/work/project', persistentShell: false });
      const url = fetchImpl.mock.calls[0]![0] as URL;
      expect(url.pathname).toBe('/api/config');
      expect(url.searchParams.get('profile')).toBe('work');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('saves via GET → merge → PUT, preserving undeclared keys', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL, init?: RequestInit) => {
      if (init?.method === 'PUT') return jsonResponse(200, { ok: true });
      return jsonResponse(200, VALID_RECORD);
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const result = await service.saveOriaCoreWorkspaceConfig(1, {
        profile: null,
        patch: {
          persistentShell: true,
          repoScanEnabled: true,
          dockerImage: 'alpine:edge',
          sshHost: 'other.example',
          sshUser: 'other',
          sshPort: 23,
          sshKey: '/tmp/work key',
        },
      });
      expect(result.ok).toBe(true);
      expect(result.values.persistentShell).toBe(true);
      expect(result.values.repoScanEnabled).toBe(true);
      expect(result.values).toMatchObject({
        dockerImage: 'alpine:edge',
        sshHost: 'other.example',
        sshUser: 'other',
        sshPort: 23,
        sshKey: '/tmp/work key',
      });
      expect(JSON.stringify(result.values)).not.toContain('fixture-password');
      expect(JSON.stringify(result.values)).not.toContain('fixture-passphrase');
      // Undeclared keys survive the merge round-trip.
      expect(result.values).not.toHaveProperty('openai');

      const [, putInit] = fetchImpl.mock.calls[1]!;
      expect(putInit).toMatchObject({ method: 'PUT' });
      const body = JSON.parse(putInit!.body as string) as {
        config: Record<string, unknown>;
      };
      expect(body.config).toMatchObject({
        terminal: {
          persistent_shell: true,
          cwd: '/work/project',
          docker_image: 'alpine:edge',
          ssh_host: 'other.example',
          ssh_user: 'other',
          ssh_port: 23,
          ssh_key: '/tmp/work key',
          ssh_password: 'fixture-password',
          ssh_passphrase: 'fixture-passphrase',
        },
        desktop: {
          repo_scan_enabled: true,
          repo_scan_roots: ['/work'],
          repo_scan_exclude_paths: ['/work/vendor'],
        },
        openai: { api_key: 'sk-secret' },
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('rejects an unknown patch key before any request leaves the process', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async () => jsonResponse(200, VALID_RECORD));
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      await expect(
        service.saveOriaCoreWorkspaceConfig(1, {
          profile: null,
          patch: { bogus: 1 } as never,
        })
      ).rejects.toThrow(/Invalid Oria Core workspace config patch/);
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('rejects stored key contents before GET returns values or save sends a PUT', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, { terminal: { ssh_key: '-----BEGIN OPENSSH PRIVATE KEY-----' } })
    );
    vi.stubGlobal('fetch', fetchImpl);
    try {
      await expect(service.getOriaCoreWorkspaceConfig(1, { profile: null })).rejects.toThrow(
        'invalid value for workspace config key terminal.ssh_key'
      );
      await expect(
        service.saveOriaCoreWorkspaceConfig(1, { profile: null, patch: { sshPort: 22 } })
      ).rejects.toThrow('invalid value for workspace config key terminal.ssh_key');
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
