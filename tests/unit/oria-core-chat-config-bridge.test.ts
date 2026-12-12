import { describe, expect, it, vi } from 'vitest';

import {
  applyOriaCoreChatConfigPatch,
  ORIA_CORE_CHAT_CONFIG_KEYS,
  parseOriaCoreChatConfigPayload,
} from '../../electron/modules/oria-engine/chat-config';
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
  display: {
    personality: 'concise and friendly',
    show_reasoning: false,
    // Undeclared sibling keys in a shared namespace must survive the merge.
    compact: true,
  },
  timezone: 'Asia/Shanghai',
  agent: { image_input_mode: 'native' },
  // Undeclared keys (including credential-shaped ones) must never surface.
  openai: { api_key: 'sk-secret' },
};

describe('Hermes chat config registry', () => {
  it('declares the official chat key paths', () => {
    expect(
      Object.values(ORIA_CORE_CHAT_CONFIG_KEYS)
        .map((entry) => entry.path)
        .sort()
    ).toEqual(
      ['agent.image_input_mode', 'display.personality', 'display.show_reasoning', 'timezone'].sort()
    );
  });

  it('parses a valid payload into the camelCase slice without undeclared keys', () => {
    expect(parseOriaCoreChatConfigPayload(VALID_RECORD)).toEqual({
      personality: 'concise and friendly',
      timezone: 'Asia/Shanghai',
      showReasoning: false,
      imageInputMode: 'native',
    });
  });

  it('maps missing or null keys to null', () => {
    expect(parseOriaCoreChatConfigPayload({ display: { personality: null } })).toEqual({
      personality: null,
      timezone: null,
      showReasoning: null,
      imageInputMode: null,
    });
  });

  it('rejects malformed payloads fail-closed', () => {
    expect(() => parseOriaCoreChatConfigPayload(null)).toThrow(/invalid chat config/);
    expect(() => parseOriaCoreChatConfigPayload([])).toThrow(/invalid chat config/);
    expect(() => parseOriaCoreChatConfigPayload({ display: { personality: 42 } })).toThrow(
      /display\.personality/
    );
    expect(() => parseOriaCoreChatConfigPayload({ timezone: ['UTC'] })).toThrow(/timezone/);
    expect(() => parseOriaCoreChatConfigPayload({ display: { show_reasoning: 'yes' } })).toThrow(
      /display\.show_reasoning/
    );
    expect(() => parseOriaCoreChatConfigPayload({ agent: { image_input_mode: 'yolo' } })).toThrow(
      /agent\.image_input_mode/
    );
  });
});

describe('applyOriaCoreChatConfigPatch', () => {
  it('merges a validated patch without touching undeclared keys', () => {
    const merged = applyOriaCoreChatConfigPatch(VALID_RECORD, {
      personality: 'terse',
      showReasoning: true,
    });
    expect(merged).toMatchObject({
      display: { personality: 'terse', show_reasoning: true, compact: true },
      timezone: 'Asia/Shanghai',
      agent: { image_input_mode: 'native' },
      openai: { api_key: 'sk-secret' },
    });
    // The input record is never mutated in place.
    expect((VALID_RECORD.display as { personality: string }).personality).toBe(
      'concise and friendly'
    );
  });

  it('creates missing intermediate objects', () => {
    const merged = applyOriaCoreChatConfigPatch({}, { showReasoning: false });
    expect(merged).toEqual({ display: { show_reasoning: false } });
  });

  it('rejects unknown keys fail-closed', () => {
    expect(() => applyOriaCoreChatConfigPatch(VALID_RECORD, { bogusKey: true })).toThrow(
      /Invalid Oria Core chat config patch/
    );
  });

  it('rejects invalid values fail-closed', () => {
    expect(() => applyOriaCoreChatConfigPatch(VALID_RECORD, { imageInputMode: 'yolo' })).toThrow(
      /Invalid Oria Core chat config patch/
    );
    expect(() => applyOriaCoreChatConfigPatch(VALID_RECORD, { showReasoning: 'on' })).toThrow(
      /Invalid Oria Core chat config patch/
    );
  });

  it('rejects invalid base records fail-closed', () => {
    expect(() => applyOriaCoreChatConfigPatch(null, { timezone: 'UTC' })).toThrow(
      /chat config base record is invalid/
    );
    expect(() => applyOriaCoreChatConfigPatch([], { timezone: 'UTC' })).toThrow(
      /chat config base record is invalid/
    );
  });
});

describe('Hermes chat config service', () => {
  it('fails closed without a REST backend', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port);
    await expect(service.getChatConfig(1, { profile: null })).rejects.toThrow(/not available/);
    await expect(
      service.saveChatConfig(1, { profile: null, patch: { timezone: 'UTC' } })
    ).rejects.toThrow(/not available/);
  });

  it('rejects from the invalid-runtime service', async () => {
    const service = createInvalidOriaCoreRuntimeService(new Error('missing runtime'));
    await expect(service.getChatConfig(1, { profile: null })).rejects.toThrow(/invalid/);
    await expect(service.saveChatConfig(1, { profile: null, patch: {} })).rejects.toThrow(
      /invalid/
    );
  });

  it('reads the typed slice through GET /api/config', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    const fetchImpl = vi.fn(async () => jsonResponse(200, VALID_RECORD));
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const result = await service.getChatConfig(1, { profile: 'work' });
      expect(result.profile).toBe('work');
      expect(result.values).toMatchObject({
        personality: 'concise and friendly',
        showReasoning: false,
        imageInputMode: 'native',
      });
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
      const result = await service.saveChatConfig(1, {
        profile: null,
        patch: { showReasoning: true, imageInputMode: 'auto' },
      });
      expect(result.ok).toBe(true);
      expect(result.values.showReasoning).toBe(true);
      expect(result.values.imageInputMode).toBe('auto');
      // Undeclared keys survive the merge round-trip.
      expect(result.values).not.toHaveProperty('openai');

      const [, putInit] = fetchImpl.mock.calls[1]!;
      expect(putInit).toMatchObject({ method: 'PUT' });
      const body = JSON.parse(putInit!.body as string) as {
        config: Record<string, unknown>;
      };
      expect(body.config).toMatchObject({
        display: {
          show_reasoning: true,
          personality: 'concise and friendly',
          compact: true,
        },
        agent: { image_input_mode: 'auto' },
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
        service.saveChatConfig(1, {
          profile: null,
          patch: { bogus: 1 } as never,
        })
      ).rejects.toThrow(/Invalid Oria Core chat config patch/);
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
