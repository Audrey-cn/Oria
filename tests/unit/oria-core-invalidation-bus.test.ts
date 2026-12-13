import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createOriaCoreInvalidationBus,
  type OriaCoreInvalidationDomain,
} from '../../src/modules/oria-shell/model/oriaCoreInvalidationBus';

function setup() {
  let receive!: (event: { type: string; payload?: unknown }) => void;
  let profilesChanged!: () => void;
  const stopEvents = vi.fn();
  const stopProfiles = vi.fn();
  const focusTarget = new EventTarget();
  const onEvent = vi.fn((listener: typeof receive) => {
    receive = listener;
    return stopEvents;
  });
  const onProfilesChanged = vi.fn((listener: () => void) => {
    profilesChanged = listener;
    return stopProfiles;
  });
  const bus = createOriaCoreInvalidationBus(() => ({
    oriaCore: { onEvent, onProfilesChanged },
    focusTarget,
  }));
  return {
    bus,
    onEvent,
    onProfilesChanged,
    stopEvents,
    stopProfiles,
    focusTarget,
    event: (type: string, payload?: unknown) => receive({ type, payload }),
    profilesChanged: () => profilesChanged(),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Hermes renderer invalidations', () => {
  it('attaches once lazily, coalesces all seven domains, and filters subscriptions', () => {
    const host = setup();
    expect(host.onEvent).not.toHaveBeenCalled();
    const all = vi.fn();
    const skills = vi.fn();
    const domains: OriaCoreInvalidationDomain[] = [
      'skills',
      'mcp',
      'cron',
      'memory',
      'workspace',
      'profiles',
      'config',
    ];
    host.bus.subscribe(domains, all);
    host.bus.subscribe(['skills'], skills);
    expect(host.onEvent).toHaveBeenCalledTimes(1);
    expect(host.onProfilesChanged).toHaveBeenCalledTimes(1);
    host.event('tool.complete', { tool: 'skill_manage' });
    host.event('tool.complete', { tool_name: 'mcp__github__create_issue' });
    host.event('scheduled.started');
    host.event('tool.complete', { name: 'memory' });
    host.event('message.complete');
    host.profilesChanged();
    host.event('session.updated');
    vi.advanceTimersByTime(199);
    expect(all).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(all).toHaveBeenCalledTimes(1);
    expect(new Set(all.mock.calls[0][0])).toEqual(new Set(domains));
    expect(skills).toHaveBeenCalledExactlyOnceWith(['skills']);
    host.bus.resetForTests();
  });

  it.each([
    ['skill_patch', ['skills', 'config']],
    ['skills_list', ['skills', 'config']],
    ['mcp_reload', ['mcp', 'config']],
    ['plugin_manage', ['mcp', 'config']],
    ['cronjob', ['cron']],
    ['schedule_cronjob', ['cron']],
    ['memory', ['memory']],
    ['write_file', ['workspace']],
    ['patch', ['workspace']],
    ['terminal', ['workspace']],
    ['git', ['workspace']],
    ['process', ['workspace']],
    ['file_patch', ['workspace']],
    ['replace_text', ['workspace']],
    ['shell', ['workspace']],
  ] as const)('maps native tool completion %s', (tool, expected) => {
    const host = setup();
    const listener = vi.fn();
    host.bus.subscribe(
      ['skills', 'mcp', 'cron', 'memory', 'workspace', 'profiles', 'config'],
      listener
    );
    host.event('tool.complete', { name: tool });
    vi.advanceTimersByTime(200);
    expect(listener).toHaveBeenCalledExactlyOnceWith(expected);
    host.bus.resetForTests();
  });

  it.each([
    ['mcp.changed', ['mcp', 'config']],
    ['plugins.changed', ['mcp', 'config']],
    ['cron.fired', ['cron']],
    ['routine.complete', ['cron']],
    ['memory.changed', ['memory']],
    ['config.changed', ['config']],
  ] as const)('maps standalone %s events', (type, expected) => {
    const host = setup();
    const listener = vi.fn();
    host.bus.subscribe(
      ['skills', 'mcp', 'cron', 'memory', 'workspace', 'profiles', 'config'],
      listener
    );
    host.event(type);
    vi.advanceTimersByTime(200);
    expect(listener).toHaveBeenCalledExactlyOnceWith(expected);
    host.bus.resetForTests();
  });

  it('ignores read tools and progress frames, then shares direct UI invalidations', () => {
    const host = setup();
    const listener = vi.fn();
    host.bus.subscribe(['skills', 'memory', 'workspace'], listener);
    host.event('tool.start', { tool: 'write_file' });
    host.event('tool.complete', { tool: 'read_file' });
    vi.advanceTimersByTime(200);
    expect(listener).not.toHaveBeenCalled();
    host.bus.emit(['skills']);
    vi.advanceTimersByTime(100);
    host.bus.emit(['skills', 'memory']);
    vi.advanceTimersByTime(199);
    expect(listener).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(listener).toHaveBeenCalledExactlyOnceWith(['skills', 'memory']);
    host.bus.resetForTests();
  });

  it('removes each subscriber, cancels pending work on final unsubscribe, and can reattach', () => {
    const host = setup();
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = host.bus.subscribe(['workspace'], first);
    const stopSecond = host.bus.subscribe(['workspace'], second);
    stopFirst();
    host.event('message.complete');
    vi.advanceTimersByTime(200);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    host.event('message.complete');
    stopSecond();
    stopSecond();
    expect(host.stopEvents).toHaveBeenCalledTimes(1);
    expect(host.stopProfiles).toHaveBeenCalledTimes(1);
    host.focusTarget.dispatchEvent(new Event('focus'));
    vi.advanceTimersByTime(200);
    expect(second).toHaveBeenCalledTimes(1);
    host.bus.subscribe(['workspace'], first);
    expect(host.onEvent).toHaveBeenCalledTimes(2);
    host.bus.resetForTests();
    expect(host.stopEvents).toHaveBeenCalledTimes(2);
  });

  it('refreshes domains on focus and reset clears listeners, timers, and stale disposers', () => {
    const host = setup();
    const first = vi.fn();
    const staleStop = host.bus.subscribe(['profiles'], first);
    host.focusTarget.dispatchEvent(new Event('focus'));
    vi.advanceTimersByTime(200);
    expect(first).toHaveBeenCalledExactlyOnceWith(['profiles']);
    host.bus.emit(['profiles']);
    host.bus.resetForTests();
    const next = vi.fn();
    host.bus.subscribe(['profiles'], next);
    staleStop();
    vi.advanceTimersByTime(200);
    expect(next).not.toHaveBeenCalled();
    host.profilesChanged();
    vi.advanceTimersByTime(200);
    expect(next).toHaveBeenCalledExactlyOnceWith(['profiles']);
    host.bus.resetForTests();
  });

  it('refreshes once after recovery or resume and ignores inventory-only changes', () => {
    let status!: (status: { state: string }) => void;
    let inventory!: () => void;
    const stopStatus = vi.fn();
    const focusTarget = new EventTarget();
    const visibility = Object.assign(new EventTarget(), {
      visibilityState: 'hidden' as DocumentVisibilityState,
    });
    const bus = createOriaCoreInvalidationBus(() => ({
      document: visibility,
      focusTarget,
      oriaCore: {
        onStatus: (listener) => {
          status = listener;
          return stopStatus;
        },
        onProfilesChanged: (listener) => {
          inventory = listener;
          return () => undefined;
        },
      },
    }));
    const changed = vi.fn();
    const stop = bus.subscribe(['mcp', 'config'], changed);
    inventory();
    visibility.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(200);
    expect(changed).not.toHaveBeenCalled();
    status({ state: 'ready' });
    expect(bus.revision('mcp')).toBe(1);
    expect(bus.revision('config')).toBe(1);
    vi.advanceTimersByTime(200);
    expect(changed).toHaveBeenLastCalledWith(['mcp', 'config']);
    status({ state: 'ready' });
    vi.advanceTimersByTime(200);
    expect(changed).toHaveBeenCalledOnce();
    status({ state: 'restarting' });
    status({ state: 'ready' });
    vi.advanceTimersByTime(200);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenLastCalledWith(['mcp', 'config']);
    visibility.visibilityState = 'visible';
    visibility.dispatchEvent(new Event('visibilitychange'));
    focusTarget.dispatchEvent(new Event('focus'));
    vi.advanceTimersByTime(200);
    expect(changed).toHaveBeenCalledTimes(3);
    expect(bus.revision('mcp')).toBe(3);
    stop();
    expect(stopStatus).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(15_000);
    visibility.dispatchEvent(new Event('visibilitychange'));
    expect(bus.revision('mcp')).toBe(3);
  });

  it('supports direct emits without Electron or a browser window', () => {
    vi.stubGlobal('window', undefined);
    const bus = createOriaCoreInvalidationBus();
    const listener = vi.fn();
    bus.subscribe(['memory'], listener);
    bus.emit(['memory']);
    vi.advanceTimersByTime(200);
    expect(listener).toHaveBeenCalledExactlyOnceWith(['memory']);
    bus.resetForTests();
  });

  it('supports a plain test window without DOM event methods', () => {
    vi.stubGlobal('window', { electronAPI: { oriaCore: {} } });
    const bus = createOriaCoreInvalidationBus();
    const listener = vi.fn();
    const stop = bus.subscribe(['config'], listener);
    bus.emit(['config']);
    vi.advanceTimersByTime(200);
    expect(listener).toHaveBeenCalledExactlyOnceWith(['config']);
    stop();
    bus.resetForTests();
  });

  it('bridges valid UI requests to one debounced notification and removes the bridge on unsubscribe', () => {
    const host = setup();
    const notification = vi.fn();
    host.focusTarget.addEventListener('oria-core:invalidated', notification);
    const stop = host.bus.subscribe(['workspace'], vi.fn());
    host.focusTarget.dispatchEvent(
      new CustomEvent('oria-core:invalidate', { detail: ['skills', 'invalid'] })
    );
    host.focusTarget.dispatchEvent(new CustomEvent('oria-core:invalidate', { detail: ['memory'] }));
    host.focusTarget.dispatchEvent(new CustomEvent('oria-core:invalidate', { detail: 'config' }));
    vi.advanceTimersByTime(200);
    expect(notification).toHaveBeenCalledTimes(1);
    expect(notification.mock.calls[0][0].detail).toEqual(['skills', 'memory']);
    stop();
    host.focusTarget.dispatchEvent(new CustomEvent('oria-core:invalidate', { detail: ['skills'] }));
    vi.advanceTimersByTime(200);
    expect(notification).toHaveBeenCalledTimes(1);
  });
});
