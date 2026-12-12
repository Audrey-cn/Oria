import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  grantBotFullAccessLease,
  removeBotPermissionPolicy,
  setBotBasePermissionPosture,
} from '../../src/modules/bot-shell/model/botPermissionPolicy';
import {
  bindBotPermissionSession,
  forgetBotPermissionSession,
} from '../../src/modules/bot-shell/model/botPermissionRuntime';

const botKey = 'profile:wave-l11';
const sessionId = 'wave-l11-session';
const submissionId = 'wave-l11-submission';

function createBridge() {
  return {
    setPermissionMode: vi
      .fn<ElectronAPI['oriaCoreRuntime']['setPermissionMode']>()
      .mockImplementation(async ({ modeId }) => ({ currentModeId: modeId, availableModes: [] })),
  };
}

afterEach(() => {
  forgetBotPermissionSession(sessionId);
  removeBotPermissionPolicy(botKey);
  vi.useRealTimers();
});

describe('Bot session execution policy', () => {
  it.each([
    ['autonomous', 'dont_ask', 'trusted'],
    ['supervised', 'default', 'strict'],
  ] as const)('binds the %s posture with %s and %s', async (posture, modeId, executionPolicy) => {
    const bridge = createBridge();
    setBotBasePermissionPosture(botKey, posture);

    await bindBotPermissionSession(botKey, sessionId, bridge, submissionId);

    expect(bridge.setPermissionMode).toHaveBeenCalledExactlyOnceWith({
      sessionId,
      modeId,
      executionPolicy,
    });
  });

  it('re-syncs a bound autonomous session as soon as a TTL lease is granted', async () => {
    vi.useFakeTimers();
    const bridge = createBridge();
    await bindBotPermissionSession(botKey, sessionId, bridge, submissionId);
    const expiresAt = Date.now() + 4 * 60 * 60 * 1000;

    grantBotFullAccessLease(botKey, '4h');
    await vi.advanceTimersByTimeAsync(0);

    expect(bridge.setPermissionMode).toHaveBeenCalledTimes(2);
    expect(bridge.setPermissionMode).toHaveBeenLastCalledWith({
      sessionId,
      modeId: 'dont_ask',
      executionPolicy: 'trusted',
      botLease: { mode: 'ttl', expiresAt },
      botSubmissionId: submissionId,
    });
  });
});
