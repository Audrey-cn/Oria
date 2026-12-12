import { describe, expect, it, vi } from 'vitest';

import {
  parseOriaCoreEnvVarsPayload,
  validateEnvVarKey,
  validateEnvVarValue,
} from '../../electron/modules/oria-engine/env-config';
import type {
  OriaCoreGatewayEvent,
  OriaCoreRestBackendPort,
  OriaCoreRuntimeStatus,
} from '../../electron/modules/oria-engine';
import { createOriaCoreRuntimeService } from '../../electron/modules/oria-engine/service';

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

describe('Hermes env-var bridge', () => {
  it('parses the env-var inventory defensively', () => {
    const parsed = parseOriaCoreEnvVarsPayload({
      OPENAI_API_KEY: {
        is_set: true,
        redacted_value: 'sk-…1234',
        description: 'OpenAI API key',
        url: 'https://platform.openai.com',
        category: 'AI',
        is_password: true,
        tools: ['web'],
        advanced: false,
        channel_managed: false,
        provider: 'openai',
        provider_label: 'OpenAI',
        custom: false,
      },
      MY_CUSTOM_KEY: {
        is_set: true,
        redacted_value: 'abc',
        description: '',
        url: null,
        category: 'custom',
        is_password: true,
        tools: [],
        advanced: false,
        channel_managed: false,
        provider: '',
        provider_label: '',
        custom: true,
      },
    });
    expect(parsed.OPENAI_API_KEY).toMatchObject({
      isSet: true,
      redactedValue: 'sk-…1234',
      provider: 'openai',
      providerLabel: 'OpenAI',
    });
    expect(parsed.MY_CUSTOM_KEY.custom).toBe(true);
  });

  it('rejects malformed inventory rows fail-closed', () => {
    expect(() => parseOriaCoreEnvVarsPayload({ BAD: { is_set: 'yes' } })).toThrow(/invalid BAD/);
    expect(() => parseOriaCoreEnvVarsPayload([])).toThrow(/invalid env-var inventory/);
  });

  it('lists, sets, deletes, and reveals through the REST backend', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async (url: URL, init?: RequestInit) => {
      if (url.pathname === '/api/env' && (!init?.method || init.method === 'GET')) {
        return jsonResponse(200, {
          OPENAI_API_KEY: {
            is_set: false,
            redacted_value: null,
            description: 'OpenAI API key',
            url: null,
            category: 'AI',
            is_password: true,
            tools: [],
            advanced: false,
            channel_managed: false,
            provider: 'openai',
            provider_label: 'OpenAI',
            custom: false,
          },
        });
      }
      if (url.pathname === '/api/env' && init?.method === 'PUT') {
        return jsonResponse(200, { ok: true });
      }
      if (url.pathname === '/api/env' && init?.method === 'DELETE') {
        return jsonResponse(200, { ok: true });
      }
      if (url.pathname === '/api/env/reveal') {
        return jsonResponse(200, { key: 'OPENAI_API_KEY', value: 'sk-live' });
      }
      throw new Error(`unexpected ${url.pathname}`);
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const list = await service.listEnvVars(1, { profile: null });
      expect(list.OPENAI_API_KEY.isSet).toBe(false);

      await service.setEnvVar(1, { profile: null, key: 'OPENAI_API_KEY', value: 'sk-live' });
      expect(fetchImpl).toHaveBeenCalledWith(
        expect.any(URL),
        expect.objectContaining({ method: 'PUT' })
      );

      await service.deleteEnvVar(1, { profile: null, key: 'OPENAI_API_KEY' });
      expect(fetchImpl).toHaveBeenCalledWith(
        expect.any(URL),
        expect.objectContaining({ method: 'DELETE' })
      );

      const revealed = await service.revealEnvVar(1, { profile: null, key: 'OPENAI_API_KEY' });
      expect(revealed).toEqual({ key: 'OPENAI_API_KEY', value: 'sk-live' });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('validates keys and values before any request', async () => {
    expect(() => validateEnvVarKey('  ')).toThrow(/Invalid Oria Core env-var key/);
    expect(() => validateEnvVarKey('a\u0000b')).toThrow(/Invalid Oria Core env-var key/);
    expect(() => validateEnvVarValue('x'.repeat(40_000))).toThrow(/too long/);
  });
});
