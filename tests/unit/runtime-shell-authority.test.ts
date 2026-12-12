import { describe, expect, it } from 'vitest';

import {
  resolveBrowserMockAuthority,
  resolveBrowserSidebarProjectMode,
} from '../../src/dev/mock-data/state';
import { resolveRuntimeShellAuthority } from '../../src/modules/chat-shell/model/resolveRuntimeShellAuthority';

describe('runtime shell authority', () => {
  it('retires legacy-dev and fails closed only without the preload', () => {
    expect(resolveRuntimeShellAuthority(false, null)).toBe('unavailable');
    expect(resolveRuntimeShellAuthority(true, 'legacy-dev')).toBe('unavailable');
    expect(resolveRuntimeShellAuthority(true, 'oriaCore')).toBe('oriaCore');
    // getAuthority() rejection resolves to null — keep the alert, not the legacy shell.
    expect(resolveRuntimeShellAuthority(true, null)).toBe('unavailable');
  });

  it('always routes the browser mock to Hermes', () => {
    expect(resolveBrowserMockAuthority('')).toBe('oriaCore');
    expect(resolveBrowserMockAuthority('?mockOriaCore=0')).toBe('oriaCore');
    expect(resolveBrowserMockAuthority('?mockOriaCore=1')).toBe('oriaCore');
  });

  it('keeps sidebar project visual states behind an explicit Hermes fixture query', () => {
    expect(resolveBrowserSidebarProjectMode('')).toBe('ready');
    expect(resolveBrowserSidebarProjectMode('?mockOriaCore=1')).toBe('ready');
    expect(resolveBrowserSidebarProjectMode('?mockOriaCore=1&sidebarProjects=loading')).toBe(
      'loading'
    );
    expect(resolveBrowserSidebarProjectMode('?mockOriaCore=1&sidebarProjects=error')).toBe('error');
    expect(resolveBrowserSidebarProjectMode('?mockOriaCore=0&sidebarProjects=error')).toBe('ready');
    expect(resolveBrowserSidebarProjectMode('?mockOriaCore=1&sidebarProjects=unknown')).toBe(
      'ready'
    );
  });
});
