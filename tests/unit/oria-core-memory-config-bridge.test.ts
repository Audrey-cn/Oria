import { describe, expect, it, vi } from 'vitest';

import {
  applyOriaCoreMemoryConfigPatch,
  ORIA_CORE_MEMORY_CONFIG_KEYS,
  parseOriaCoreMemoryConfigPayload,
} from '../../electron/modules/oria-engine/memory-config';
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
  memory: {
    memory_enabled: true,
    memory_char_limit: 4400,
    user_profile_enabled: true,
    // Undeclared sibling keys must never surface to the renderer.
    write_approval: true,
  },
  context: {
    engine: 'compressor',
  },
  compression: {
    enabled: false,
    threshold: 0.6,
    target_ratio: 0.25,
    protect_last_n: 10,
  },
  // Undeclared keys (including credential-shaped ones) must never surface.
  openai: { api_key: 'sk-secret' },
};

describe('Hermes memory config registry', () => {
  it('declares the official memory/context key paths', () => {
    expect(
      Object.values(ORIA_CORE_MEMORY_CONFIG_KEYS)
        .map((entry) => entry.path)
        .sort()
    ).toEqual(
      [
        'compression.enabled',
        'compression.protect_last_n',
        'compression.target_ratio',
        'compression.threshold',
        'context.engine',
        'memory.memory_char_limit',
        'memory.memory_enabled',
        'memory.user_profile_enabled',
      ].sort()
    );
  });

  it('parses a valid payload into the camelCase slice without undeclared keys', () => {
    expect(parseOriaCoreMemoryConfigPayload(VALID_RECORD)).toEqual({
      memoryEnabled: true,
      userProfileEnabled: true,
      memoryCharLimit: 4400,
      contextEngine: 'compressor',
      compressionEnabled: false,
      compressionThreshold: 0.6,
      compressionTargetRatio: 0.25,
      compressionProtectLastN: 10,
    });
  });

  it('maps missing or null keys to null', () => {
    expect(parseOriaCoreMemoryConfigPayload({})).toEqual({
      memoryEnabled: null,
      userProfileEnabled: null,
      memoryCharLimit: null,
      contextEngine: null,
      compressionEnabled: null,
      compressionThreshold: null,
      compressionTargetRatio: null,
      compressionProtectLastN: null,
    });
  });

  it('rejects malformed payloads fail-closed', () => {
    expect(() => parseOriaCoreMemoryConfigPayload(null)).toThrow(/invalid memory config/);
    expect(() => parseOriaCoreMemoryConfigPayload([{ memory_enabled: true }])).toThrow(
      /invalid memory config/
    );
    expect(() => parseOriaCoreMemoryConfigPayload({ memory: { memory_enabled: 'on' } })).toThrow(
      /invalid value for memory config key/
    );
    expect(() =>
      parseOriaCoreMemoryConfigPayload({ memory: { user_profile_enabled: 'on' } })
    ).toThrow(/invalid value for memory config key memory\.user_profile_enabled/);
    expect(() => parseOriaCoreMemoryConfigPayload({ context: { engine: 'mystery' } })).toThrow(
      /invalid value for memory config key/
    );
  });

  it('applies a declared patch and preserves undeclared keys', () => {
    const merged = applyOriaCoreMemoryConfigPatch(VALID_RECORD, {
      memoryEnabled: false,
      compressionThreshold: 0.7,
    });
    expect(merged).toMatchObject({
      memory: { memory_enabled: false, memory_char_limit: 4400, write_approval: true },
      compression: { enabled: false, threshold: 0.7, target_ratio: 0.25, protect_last_n: 10 },
      openai: { api_key: 'sk-secret' },
    });
  });

  it('creates missing intermediate objects', () => {
    expect(applyOriaCoreMemoryConfigPatch({}, { compressionEnabled: true })).toEqual({
      compression: { enabled: true },
    });
  });

  it('rejects unknown keys and invalid values fail-closed', () => {
    expect(() => applyOriaCoreMemoryConfigPatch(VALID_RECORD, { bogusKey: true })).toThrow(
      /Invalid Oria Core memory config patch/
    );
    expect(() => applyOriaCoreMemoryConfigPatch(VALID_RECORD, { memoryCharLimit: -5 })).toThrow(
      /Invalid Oria Core memory config patch/
    );
    expect(() => applyOriaCoreMemoryConfigPatch(null, { memoryEnabled: true })).toThrow(
      /memory config base record is invalid/
    );
  });
});

describe('Hermes memory config service', () => {
  it('fails closed without a REST backend', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port);
    await expect(service.getMemoryConfig(1, { profile: null })).rejects.toThrow(/not available/);
    await expect(
      service.saveMemoryConfig(1, { profile: null, patch: { memoryEnabled: true } })
    ).rejects.toThrow(/not available/);
  });

  it('rejects from the invalid-runtime service', async () => {
    const service = createInvalidOriaCoreRuntimeService(new Error('missing runtime'));
    await expect(service.getMemoryConfig(1, { profile: null })).rejects.toThrow(/invalid/);
    await expect(service.saveMemoryConfig(1, { profile: null, patch: {} })).rejects.toThrow(
      /invalid/
    );
  });

  it('writes both persistent memory flags in a single PUT /api/config', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL, init?: RequestInit) => {
      if (init?.method === 'PUT') return jsonResponse(200, { ok: true });
      return jsonResponse(200, VALID_RECORD);
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const read = await service.getMemoryConfig(1, { profile: 'work' });
      expect(read.profile).toBe('work');
      expect(read.values.memoryCharLimit).toBe(4400);
      expect(read.values.compressionEnabled).toBe(false);
      const readUrl = fetchImpl.mock.calls[0]![0] as URL;
      expect(readUrl.pathname).toBe('/api/config');
      expect(readUrl.searchParams.get('profile')).toBe('work');

      const saved = await service.saveMemoryConfig(1, {
        profile: null,
        patch: { memoryEnabled: false, userProfileEnabled: false },
      });
      expect(saved.ok).toBe(true);
      expect(saved.values.memoryEnabled).toBe(false);
      expect(saved.values.userProfileEnabled).toBe(false);
      expect(saved.values.memoryCharLimit).toBe(4400);
      expect(fetchImpl.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
      const [, putInit] = fetchImpl.mock.calls[2]!;
      expect(putInit).toMatchObject({ method: 'PUT' });
      const body = JSON.parse(putInit!.body as string) as {
        config: Record<string, unknown>;
      };
      expect(body.config).toMatchObject({
        memory: { memory_enabled: false, user_profile_enabled: false, write_approval: true },
        compression: { enabled: false, threshold: 0.6, target_ratio: 0.25, protect_last_n: 10 },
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
        service.saveMemoryConfig(1, {
          profile: null,
          patch: { bogus: 1 } as never,
        })
      ).rejects.toThrow(/Invalid Oria Core memory config patch/);
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
