import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SteeringQueue } from '@oria/agent-core';

const harness = vi.hoisted(() => ({
  createNativeCore: vi.fn(),
  runTurn: vi.fn(),
}));

vi.mock('@electron/core/composition/create-native-core', () => ({
  createNativeCore: (options: unknown) => {
    harness.createNativeCore(options);
    return {
      loop: { runTurn: harness.runTurn },
      eventBus: { subscribe: () => () => undefined },
      threadStore: { ensure: vi.fn(async () => undefined) },
      goalStore: { get: vi.fn(async () => null) },
      steeringQueue: new SteeringQueue(),
    };
  },
}));

import {
  issueTrustedSubagentBoundary,
  readTrustedSubagentBoundary,
  subagentPermissionBoundaryAuthority,
} from '@electron/modules/execution-policy';
import { NativeKernelAdapter } from '@electron/modules/agent-bridge/kernel/native-kernel-adapter';

describe('native sub-agent permission boundary', () => {
  beforeEach(() => {
    harness.createNativeCore.mockReset();
    harness.runTurn.mockReset().mockResolvedValue({
      turnId: 'child-run',
      status: 'completed',
      text: 'done',
      stopReason: 'stop',
    });
    subagentPermissionBoundaryAuthority.activateRoot('root-session', 'root-run');
  });

  afterEach(() => {
    subagentPermissionBoundaryAuthority.revokeRoot('root-session', 'root-run');
  });

  it('accepts only a host-issued boundary and retains root owner plus child identity', async () => {
    const boundary = issueTrustedSubagentBoundary({
      rootSessionId: 'root-session',
      rootRunId: 'root-run',
      childSessionId: 'child-session',
      childRunId: 'child-run',
      active: true,
      allowedSurfaces: ['file', 'network'],
    });
    const adapter = new NativeKernelAdapter();
    const handle = await adapter.start({
      runId: 'child-run',
      sessionId: 'child-session',
      message: 'summarize the provided files',
      metadata: { permissionBoundary: boundary },
    });
    for await (const _event of handle.events) {
      // Drain terminal events.
    }
    await handle.result;

    expect(harness.createNativeCore).toHaveBeenCalledWith(
      expect.objectContaining({
        permissionOwner: expect.objectContaining({
          source: 'subagent',
          runId: 'root-run',
          presentationSessionId: 'root-session',
          cancellationOwner: {
            kind: 'subagent',
            sessionId: 'child-session',
            runId: 'child-run',
          },
          surfaceFacts: {
            subagent: expect.objectContaining({
              childSessionId: 'child-session',
              childRunId: 'child-run',
              allowedSurfaces: ['file', 'network'],
            }),
          },
        }),
      })
    );
  });

  it('does not trust structurally identical model metadata', () => {
    expect(
      readTrustedSubagentBoundary({
        rootSessionId: 'root-session',
        rootRunId: 'root-run',
        childSessionId: 'child-session',
        childRunId: 'child-run',
        active: true,
        allowedSurfaces: ['file'],
      })
    ).toBeUndefined();
  });
});
