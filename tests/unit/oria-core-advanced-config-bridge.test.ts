import { describe, expect, it, vi } from 'vitest';

import {
  applyOriaCoreAdvancedConfigPatch,
  ORIA_CORE_ADVANCED_CONFIG_KEYS,
  parseOriaCoreAdvancedConfigPayload,
} from '../../electron/modules/oria-engine/advanced-config';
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
  tool_output: {
    max_bytes: 120_000,
    max_lines: 500,
    max_line_length: 800,
    // Undeclared sibling keys must never surface to the renderer.
    truncation_marker: '…',
  },
  agent: {
    max_turns: 300,
    api_max_retries: 5,
    service_tier: '',
  },
  delegation: {
    model: 'google/gemini-3-flash-preview',
    provider: 'openrouter',
    max_iterations: 25,
    max_concurrent_children: 2,
    child_timeout_seconds: 0,
    reasoning_effort: 'high',
  },
  // Undeclared keys (including credential-shaped ones) must never surface.
  openai: { api_key: 'sk-secret' },
};

describe('Hermes advanced config registry', () => {
  it('declares the official advanced key paths', () => {
    expect(
      Object.values(ORIA_CORE_ADVANCED_CONFIG_KEYS)
        .map((entry) => entry.path)
        .sort()
    ).toEqual(
      [
        'agent.api_max_retries',
        'agent.max_turns',
        'delegation.child_timeout_seconds',
        'delegation.max_concurrent_children',
        'delegation.max_iterations',
        'delegation.model',
        'delegation.provider',
        'delegation.reasoning_effort',
        'tool_output.max_bytes',
        'tool_output.max_line_length',
        'tool_output.max_lines',
      ].sort()
    );
  });

  it('parses a valid payload into the camelCase slice without undeclared keys', () => {
    expect(parseOriaCoreAdvancedConfigPayload(VALID_RECORD)).toEqual({
      toolOutputMaxBytes: 120_000,
      toolOutputMaxLines: 500,
      toolOutputMaxLineLength: 800,
      agentMaxTurns: 300,
      agentApiMaxRetries: 5,
      delegationModel: 'google/gemini-3-flash-preview',
      delegationProvider: 'openrouter',
      delegationMaxIterations: 25,
      delegationMaxConcurrentChildren: 2,
      delegationChildTimeoutSeconds: 0,
      delegationReasoningEffort: 'high',
    });
  });

  it('maps missing or null keys to null', () => {
    expect(parseOriaCoreAdvancedConfigPayload({})).toEqual({
      toolOutputMaxBytes: null,
      toolOutputMaxLines: null,
      toolOutputMaxLineLength: null,
      agentMaxTurns: null,
      agentApiMaxRetries: null,
      delegationModel: null,
      delegationProvider: null,
      delegationMaxIterations: null,
      delegationMaxConcurrentChildren: null,
      delegationChildTimeoutSeconds: null,
      delegationReasoningEffort: null,
    });
  });

  it('rejects malformed payloads fail-closed', () => {
    expect(() => parseOriaCoreAdvancedConfigPayload(null)).toThrow(/invalid advanced config/);
    expect(() =>
      parseOriaCoreAdvancedConfigPayload({ tool_output: { max_bytes: 'huge' } })
    ).toThrow(/invalid value for advanced config key/);
    expect(() =>
      parseOriaCoreAdvancedConfigPayload({ delegation: { reasoning_effort: 'turbo' } })
    ).toThrow(/invalid value for advanced config key/);
  });

  it('applies a declared patch and preserves undeclared keys', () => {
    const merged = applyOriaCoreAdvancedConfigPatch(VALID_RECORD, {
      toolOutputMaxBytes: 20_000,
      delegationReasoningEffort: 'low',
    });
    expect(merged).toMatchObject({
      tool_output: {
        max_bytes: 20_000,
        max_lines: 500,
        max_line_length: 800,
        truncation_marker: '…',
      },
      delegation: { reasoning_effort: 'low', model: 'google/gemini-3-flash-preview' },
      openai: { api_key: 'sk-secret' },
    });
  });

  it('creates missing intermediate objects', () => {
    expect(applyOriaCoreAdvancedConfigPatch({}, { agentMaxTurns: 10 })).toEqual({
      agent: { max_turns: 10 },
    });
  });

  it('rejects unknown keys and invalid values fail-closed', () => {
    expect(() => applyOriaCoreAdvancedConfigPatch(VALID_RECORD, { bogusKey: true })).toThrow(
      /Invalid Oria advanced config patch/
    );
    expect(() =>
      applyOriaCoreAdvancedConfigPatch(VALID_RECORD, { agentApiMaxRetries: -1 })
    ).toThrow(/Invalid Oria advanced config patch/);
    expect(() => applyOriaCoreAdvancedConfigPatch(null, { agentMaxTurns: 10 })).toThrow(
      /advanced config base record is invalid/
    );
  });
});

describe('Hermes advanced config service', () => {
  it('fails closed without a REST backend', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port);
    await expect(service.getAdvancedConfig(1, { profile: null })).rejects.toThrow(/not available/);
    await expect(
      service.saveAdvancedConfig(1, { profile: null, patch: { agentMaxTurns: 100 } })
    ).rejects.toThrow(/not available/);
  });

  it('rejects from the invalid-runtime service', async () => {
    const service = createInvalidOriaCoreRuntimeService(new Error('missing runtime'));
    await expect(service.getAdvancedConfig(1, { profile: null })).rejects.toThrow(/invalid/);
    await expect(service.saveAdvancedConfig(1, { profile: null, patch: {} })).rejects.toThrow(
      /invalid/
    );
  });

  it('reads and saves the typed slice through GET/PUT /api/config', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL, init?: RequestInit) => {
      if (init?.method === 'PUT') return jsonResponse(200, { ok: true });
      return jsonResponse(200, VALID_RECORD);
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const read = await service.getAdvancedConfig(1, { profile: 'work' });
      expect(read.profile).toBe('work');
      expect(read.values.toolOutputMaxBytes).toBe(120_000);
      expect(read.values.delegationReasoningEffort).toBe('high');

      const saved = await service.saveAdvancedConfig(1, {
        profile: null,
        patch: { delegationMaxConcurrentChildren: 4 },
      });
      expect(saved.ok).toBe(true);
      expect(saved.values.delegationMaxConcurrentChildren).toBe(4);
      expect(saved.values.toolOutputMaxBytes).toBe(120_000);
      const [, putInit] = fetchImpl.mock.calls[2]!;
      expect(putInit).toMatchObject({ method: 'PUT' });
      const body = JSON.parse(putInit!.body as string) as {
        config: Record<string, unknown>;
      };
      expect(body.config).toMatchObject({
        delegation: { max_concurrent_children: 4, model: 'google/gemini-3-flash-preview' },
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
        service.saveAdvancedConfig(1, {
          profile: null,
          patch: { bogus: 1 } as never,
        })
      ).rejects.toThrow(/Invalid Oria advanced config patch/);
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
