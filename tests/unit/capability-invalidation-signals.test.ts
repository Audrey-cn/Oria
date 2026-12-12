import { describe, expect, it, vi } from 'vitest';
import { setAppServerCapabilityRunning } from '@electron/modules/app-protocol/capabilities';
import { subscribeAppProtocolInvalidations } from '@electron/shared/app-protocol-signals';

describe('capability invalidation signals', () => {
  it('drains outstanding snapshot reads and rejects new notifications during quit', async () => {
    vi.resetModules();
    const signals = await import('@electron/shared/app-protocol-signals');
    const read = Promise.withResolvers<void>();
    const refresh = vi.fn(() => read.promise);
    signals.subscribeAppProtocolInvalidations(refresh);
    signals.emitCapabilityStateInvalidation('automations');
    const closed = vi.fn();
    const shutdown = signals.stopAppProtocolInvalidations().then(closed);
    signals.emitCapabilityStateInvalidation('app-server');
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(closed).not.toHaveBeenCalled();
    read.resolve();
    await shutdown;
    expect(closed).toHaveBeenCalledOnce();
  });

  it('invalidates the published snapshot when app-server availability mutates', () => {
    const received: unknown[] = [];
    const dispose = subscribeAppProtocolInvalidations((event) => received.push(event));

    setAppServerCapabilityRunning(true);
    setAppServerCapabilityRunning(false);
    dispose();

    expect(received).toEqual([
      { kind: 'capability-state', source: 'app-server' },
      { kind: 'capability-state', source: 'app-server' },
    ]);
  });
});
