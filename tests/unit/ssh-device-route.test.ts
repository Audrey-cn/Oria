import { describe, expect, it } from 'vitest';
import { verifiedCommandRoute } from '../../src/modules/bot-shell/hooks/useBotEnvironment';
import { getDesktopMode, publishDesktopMode } from '../../src/modules/bot-shell/model/desktopMode';
import { parseOriaCoreTerminalBackendStatePayload } from '../../electron/modules/oria-engine/capability-hub-tools';

describe('independent screen and command readiness', () => {
  it('requires a verified SSH endpoint matching host, account and port', () => {
    const device = { sshHost: 'build', sshUser: 'alice', sshPort: 2222 };
    const endpoint = { host: 'build', user: 'alice', port: 2222 };
    function route(sshTarget: unknown, status = 'ready', active = 'ssh') {
      const state = parseOriaCoreTerminalBackendStatePayload({
        active,
        backends: [
          { name: active, active: true, status, sshTarget, detail: 'build · Linux Ubuntu · /tmp' },
        ],
      });
      return verifiedCommandRoute(state, device);
    }
    expect(route(endpoint).terminalRoutedToSsh).toBe(true);
    expect(route(endpoint, 'ready', 'local')).toMatchObject({
      terminalRoutedToSsh: false,
      commandTarget: 'local',
    });
    for (const target of [
      undefined,
      { ...endpoint, host: 'other' },
      { ...endpoint, user: 'bob' },
      { ...endpoint, port: 22 },
    ]) {
      expect(route(target).terminalRoutedToSsh).toBe(false);
    }
    expect(route(endpoint, 'unavailable').terminalRoutedToSsh).toBe(false);
  });
  it('a tunnel alone never announces control and disconnect revokes it per viewer', () => {
    const viewer = {},
      control = {};
    expect(getDesktopMode('bridge')).toBeUndefined();
    publishDesktopMode('bridge', viewer, true);
    publishDesktopMode('bridge', control, false);
    expect(getDesktopMode('bridge')).toBe('human control');
    expect(getDesktopMode('other')).toBeUndefined();
    publishDesktopMode('bridge', control);
    expect(getDesktopMode('bridge')).toBe('view only');
    publishDesktopMode('bridge', viewer);
    expect(getDesktopMode('bridge')).toBeUndefined();
  });
});
