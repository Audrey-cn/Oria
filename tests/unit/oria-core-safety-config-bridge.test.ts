import { describe, expect, it, vi } from 'vitest';

import {
  applyOriaCoreSafetyConfigPatch,
  ORIA_CORE_SAFETY_CONFIG_KEYS,
  parseOriaCoreSafetyConfigPayload,
} from '../../electron/modules/oria-engine/safety-config';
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
  approvals: {
    mode: 'manual',
    timeout: 120,
    mcp_reload_confirm: false,
    // Undeclared sibling keys must never surface to the renderer.
    smart_policy: 'always escalate',
  },
  command_allowlist: ['docker compose restart*'],
  security: {
    redact_secrets: false,
    allow_private_urls: true,
  },
  browser: {
    allow_private_urls: true,
    auto_local_for_private_urls: false,
  },
  checkpoints: { enabled: true },
  // Undeclared keys (including credential-shaped ones) must never surface.
  openai: { api_key: 'sk-secret' },
};

describe('Hermes safety config registry', () => {
  it('declares the official safety key paths', () => {
    expect(
      Object.values(ORIA_CORE_SAFETY_CONFIG_KEYS)
        .map((entry) => entry.path)
        .sort()
    ).toEqual(
      [
        'approvals.execution_policy',
        'approvals.mcp_reload_confirm',
        'approvals.mode',
        'approvals.timeout',
        'browser.allow_private_urls',
        'browser.auto_local_for_private_urls',
        'checkpoints.enabled',
        'command_allowlist',
        'security.allow_private_urls',
        'security.redact_secrets',
      ].sort()
    );
  });

  it('parses a valid payload into the camelCase slice without undeclared keys', () => {
    expect(parseOriaCoreSafetyConfigPayload(VALID_RECORD)).toEqual({
      executionPolicy: null,
      approvalsMode: 'manual',
      approvalsTimeout: 120,
      mcpReloadConfirm: false,
      commandAllowlist: ['docker compose restart*'],
      redactSecrets: false,
      securityAllowPrivateUrls: true,
      browserAllowPrivateUrls: true,
      browserAutoLocalForPrivateUrls: false,
      checkpointsEnabled: true,
    });
  });

  it('maps missing or null keys to null', () => {
    expect(parseOriaCoreSafetyConfigPayload({ approvals: { mode: null } })).toEqual({
      executionPolicy: null,
      approvalsMode: null,
      approvalsTimeout: null,
      mcpReloadConfirm: null,
      commandAllowlist: null,
      redactSecrets: null,
      securityAllowPrivateUrls: null,
      browserAllowPrivateUrls: null,
      browserAutoLocalForPrivateUrls: null,
      checkpointsEnabled: null,
    });
  });

  it('rejects malformed payloads fail-closed', () => {
    expect(() => parseOriaCoreSafetyConfigPayload(null)).toThrow(/invalid safety config/);
    expect(() => parseOriaCoreSafetyConfigPayload([])).toThrow(/invalid safety config/);
    expect(() => parseOriaCoreSafetyConfigPayload({ approvals: { mode: 'yolo' } })).toThrow(
      /approvals\.mode/
    );
    expect(() => parseOriaCoreSafetyConfigPayload({ approvals: { timeout: 'soon' } })).toThrow(
      /approvals\.timeout/
    );
    expect(() => parseOriaCoreSafetyConfigPayload({ command_allowlist: 'rm -rf /' })).toThrow(
      /command_allowlist/
    );
    expect(() =>
      parseOriaCoreSafetyConfigPayload({ command_allowlist: ['x'.repeat(4097)] })
    ).toThrow(/command_allowlist/);
    expect(() =>
      parseOriaCoreSafetyConfigPayload({ command_allowlist: Array(257).fill('ok') })
    ).toThrow(/command_allowlist/);
    expect(() => parseOriaCoreSafetyConfigPayload({ security: { redact_secrets: 'yes' } })).toThrow(
      /security\.redact_secrets/
    );
    expect(() => parseOriaCoreSafetyConfigPayload({ checkpoints: { enabled: 1 } })).toThrow(
      /checkpoints\.enabled/
    );
  });
});

describe('applyOriaCoreSafetyConfigPatch', () => {
  it('merges a validated patch without touching undeclared keys', () => {
    const merged = applyOriaCoreSafetyConfigPatch(VALID_RECORD, {
      approvalsMode: 'smart',
      redactSecrets: true,
      commandAllowlist: [],
    });
    expect(merged).toMatchObject({
      approvals: {
        mode: 'smart',
        timeout: 120,
        mcp_reload_confirm: false,
        smart_policy: 'always escalate',
      },
      command_allowlist: [],
      security: { redact_secrets: true, allow_private_urls: true },
      openai: { api_key: 'sk-secret' },
    });
    // The input record is never mutated in place.
    expect((VALID_RECORD.approvals as { mode: string }).mode).toBe('manual');
  });

  it('creates missing intermediate objects', () => {
    const merged = applyOriaCoreSafetyConfigPatch({}, { checkpointsEnabled: true });
    expect(merged).toEqual({ checkpoints: { enabled: true } });
  });

  it('rejects unknown keys fail-closed', () => {
    expect(() => applyOriaCoreSafetyConfigPatch(VALID_RECORD, { bogusKey: true })).toThrow(
      /Invalid Oria Core safety config patch/
    );
  });

  it('rejects invalid values fail-closed', () => {
    expect(() => applyOriaCoreSafetyConfigPatch(VALID_RECORD, { approvalsTimeout: -5 })).toThrow(
      /Invalid Oria Core safety config patch/
    );
    expect(() => applyOriaCoreSafetyConfigPatch(VALID_RECORD, { approvalsTimeout: 3.5 })).toThrow(
      /Invalid Oria Core safety config patch/
    );
    expect(() => applyOriaCoreSafetyConfigPatch(VALID_RECORD, { approvalsMode: 'yolo' })).toThrow(
      /Invalid Oria Core safety config patch/
    );
    expect(() => applyOriaCoreSafetyConfigPatch(VALID_RECORD, { commandAllowlist: [42] })).toThrow(
      /Invalid Oria Core safety config patch/
    );
    expect(() => applyOriaCoreSafetyConfigPatch(VALID_RECORD, { redactSecrets: 'yes' })).toThrow(
      /Invalid Oria Core safety config patch/
    );
  });
});

describe('OriaCoreRuntimeService safety config slice', () => {
  it('fails closed without a REST backend', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port);
    await expect(service.getSafetyConfig(1, { profile: null })).rejects.toThrow(/not available/);
    await expect(
      service.saveSafetyConfig(1, { profile: null, patch: { approvalsMode: 'manual' } })
    ).rejects.toThrow(/not available/);
  });

  it('rejects from the invalid-runtime service', async () => {
    const service = createInvalidOriaCoreRuntimeService(new Error('missing runtime'));
    await expect(service.getSafetyConfig(1, { profile: null })).rejects.toThrow(/invalid/);
    await expect(service.saveSafetyConfig(1, { profile: null, patch: {} })).rejects.toThrow(
      /invalid/
    );
  });

  it('reads the typed slice through GET /api/config', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async () => jsonResponse(200, VALID_RECORD));
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const result = await service.getSafetyConfig(1, { profile: 'work' });
      expect(result.profile).toBe('work');
      expect(result.values).toMatchObject({ approvalsMode: 'manual', approvalsTimeout: 120 });
      // Undeclared keys never reach the typed slice.
      expect(result.values).not.toHaveProperty('openai');
      expect(result.values).not.toHaveProperty('smart_policy');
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
      const result = await service.saveSafetyConfig(1, {
        profile: null,
        patch: { checkpointsEnabled: true, approvalsTimeout: 600 },
      });
      expect(result.ok).toBe(true);
      expect(result.values.checkpointsEnabled).toBe(true);
      expect(result.values.approvalsTimeout).toBe(600);
      // Undeclared keys survive the merge round-trip.
      expect(result.values).not.toHaveProperty('openai');

      const [, putInit] = fetchImpl.mock.calls[1]!;
      expect(putInit).toMatchObject({ method: 'PUT' });
      const body = JSON.parse(putInit!.body as string) as {
        config: Record<string, unknown>;
      };
      expect(body.config).toMatchObject({
        approvals: { mode: 'manual', timeout: 600, smart_policy: 'always escalate' },
        checkpoints: { enabled: true },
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
        service.saveSafetyConfig(1, {
          profile: null,
          patch: { bogus: 1 } as never,
        })
      ).rejects.toThrow(/Invalid Oria Core safety config patch/);
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
