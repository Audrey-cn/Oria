import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Client } from '@modelcontextprotocol/client';
import { rm } from 'node:fs/promises';
import { closeRpeClient, removeRpeWorkspace } from './helpers/rpe-mcp-cleanup';

vi.mock('node:fs/promises', () => ({ rm: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('RPE MCP test teardown', () => {
  it('waits for the transport to detach after close requests termination', async () => {
    vi.useFakeTimers();
    const client = { transport: {}, close: vi.fn(async () => {}) };
    let closed = false;
    const pending = closeRpeClient(client as unknown as Client).then(() => {
      closed = true;
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(closed).toBe(false);
    Object.assign(client, { transport: undefined });
    await vi.advanceTimersByTimeAsync(25);
    await pending;
    expect(closed).toBe(true);
    expect(client.close).toHaveBeenCalledTimes(1);
  });

  it('fails instead of silently abandoning an attached child', async () => {
    vi.useFakeTimers();
    const client = { transport: {}, close: vi.fn(async () => {}) };
    const check = expect(closeRpeClient(client as unknown as Client)).rejects.toThrow(
      'RPE MCP process did not close'
    );
    await vi.advanceTimersByTimeAsync(2100);
    await check;
  });

  it.each([
    ['win32', 'EBUSY', 5],
    ['win32', 'EACCES', 1],
    ['linux', 'EBUSY', 1],
  ] as const)('retains persistent %s %s failures', async (platform, code, calls) => {
    vi.useFakeTimers();
    const failure = Object.assign(new Error('locked'), { code });
    vi.mocked(rm).mockRejectedValue(failure);
    const check = expect(removeRpeWorkspace('synthetic', platform)).rejects.toBe(failure);
    await vi.advanceTimersByTimeAsync(1100);
    await check;
    expect(rm).toHaveBeenCalledTimes(calls);
  });
});
