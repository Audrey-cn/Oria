import { describe, expect, it, vi } from 'vitest';

import type {
  OriaCoreGatewayEvent,
  OriaCoreOpsRunnerPort,
  OriaCoreOpsStatus,
  OriaCoreRestBackendPort,
  OriaCoreRuntimeStatus,
} from '../../electron/modules/oria-engine';
import { createOriaCoreRuntimeService } from '../../electron/modules/oria-engine/service';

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
      onGatewayEvent(listener: (event: OriaCoreGatewayEvent) => void) {
        void listener;
        return () => undefined;
      },
      onStatus(listener: (status: OriaCoreRuntimeStatus) => void) {
        void listener;
        return () => undefined;
      },
    },
  };
}

function restBackend(): OriaCoreRestBackendPort {
  return {
    resolveEndpoint: async () => ({ baseUrl: 'http://127.0.0.1:41999', token: 'rest-token' }),
    stop: vi.fn(async () => undefined),
  };
}

function opsStatus(action: 'doctor' | 'security-audit' | 'backup'): OriaCoreOpsStatus {
  return {
    action,
    running: true,
    pid: 777,
    startedAt: '2026-08-18T00:00:00.000Z',
    exitCode: null,
    error: null,
    archive: null,
    lines: ['=== doctor started ==='],
  };
}

function stubOpsRunner(): OriaCoreOpsRunnerPort & { start: ReturnType<typeof vi.fn> } {
  return {
    start: vi.fn((action: 'doctor' | 'security-audit' | 'backup') => opsStatus(action)),
    status: vi.fn((action: 'doctor' | 'security-audit' | 'backup') => opsStatus(action)),
    stop: vi.fn(async () => undefined),
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('OriaCoreRuntimeService ops actions', () => {
  it('fails closed when no ops runner is available', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
    await expect(service.startHubOp(1, { action: 'doctor' })).rejects.toThrow(/not available/);
    await expect(service.getHubOpStatus(1, { action: 'doctor' })).rejects.toThrow(/not available/);
  });

  it('delegates start and status to the ops runner', async () => {
    const runner = stubOpsRunner();
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend(), runner);

    const started = await service.startHubOp(1, { action: 'security-audit' });
    expect(started.running).toBe(true);
    expect(runner.start).toHaveBeenCalledWith('security-audit');

    const status = await service.getHubOpStatus(1, { action: 'backup', lines: 100 });
    expect(status.action).toBe('backup');
    expect(runner.status).toHaveBeenCalledWith('backup', 100);
  });

  it('stops the ops runner on shutdown', async () => {
    const runner = stubOpsRunner();
    const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend(), runner);
    await service.shutdown();
    expect(runner.stop).toHaveBeenCalled();
  });
});

describe('OriaCoreRuntimeService usage analytics', () => {
  it('reads and parses the analytics endpoint through the REST backend', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, {
        period_days: 7,
        totals: {
          total_sessions: 3,
          total_input: 100,
          total_output: 200,
          total_cache_read: null,
          total_reasoning: null,
          total_api_calls: 9,
          total_estimated_cost: 1.5,
          total_actual_cost: 1.2,
        },
        daily: [
          {
            day: '2026-08-18',
            sessions: 2,
            input_tokens: 60,
            output_tokens: 120,
            cache_read_tokens: 0,
            reasoning_tokens: 0,
            api_calls: 5,
            estimated_cost: 0.9,
            actual_cost: 0.7,
          },
        ],
        by_model: [
          {
            model: 'hermes-pro',
            sessions: 3,
            input_tokens: 100,
            output_tokens: 200,
            api_calls: 9,
            estimated_cost: 1.5,
          },
        ],
      })
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
      const analytics = await service.getHubUsageAnalytics(1, { profile: 'work', days: 7 });
      expect(analytics.periodDays).toBe(7);
      expect(analytics.totals).toMatchObject({
        totalSessions: 3,
        totalInput: 100,
        totalCacheRead: null,
        totalEstimatedCost: 1.5,
      });
      expect(analytics.daily[0]).toMatchObject({ day: '2026-08-18', inputTokens: 60 });
      expect(analytics.byModel[0]).toMatchObject({ model: 'hermes-pro', sessions: 3 });
      const [url] = fetchImpl.mock.calls[0]!;
      expect((url as URL).pathname).toBe('/api/analytics/usage');
      expect((url as URL).searchParams.get('days')).toBe('7');
      expect((url as URL).searchParams.get('profile')).toBe('work');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('clamps the lookback window and tolerates missing series', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, {
        period_days: 365,
        totals: { total_sessions: 0, total_estimated_cost: 0, total_actual_cost: 0 },
      })
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as never;
    try {
      const service = createOriaCoreRuntimeService(stubSupervisor().port, restBackend());
      const analytics = await service.getHubUsageAnalytics(1, { profile: null, days: 9999 });
      expect(analytics.daily).toEqual([]);
      expect(analytics.byModel).toEqual([]);
      const [url] = fetchImpl.mock.calls[0]!;
      expect((url as URL).searchParams.get('days')).toBe('365');
      expect((url as URL).searchParams.get('profile')).toBeNull();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('fails closed when no REST backend is available', async () => {
    const service = createOriaCoreRuntimeService(stubSupervisor().port);
    await expect(service.getHubUsageAnalytics(1, { profile: null, days: 30 })).rejects.toThrow(
      /not available/
    );
  });
});
