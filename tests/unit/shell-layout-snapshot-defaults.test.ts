import { afterEach, describe, expect, it, vi } from 'vitest';
import { readShellLayoutSnapshot } from '../../src/modules/chat-shell/components/ChatShell.utils';

afterEach(() => vi.unstubAllGlobals());

describe('shell layout first-launch defaults', () => {
  it('allows Hermes to open the sidebar when no preference exists', () => {
    vi.stubGlobal('window', {
      localStorage: { getItem: vi.fn().mockReturnValue(null) },
    });
    expect(readShellLayoutSnapshot({ defaultSidebarOpen: true }).sidebarOpen).toBe(true);
  });

  it('does not override a stored collapsed preference', () => {
    vi.stubGlobal('window', {
      localStorage: {
        getItem: vi
          .fn()
          .mockReturnValue(JSON.stringify({ sidebarOpen: false, sidebarWidthRatio: 0.3 })),
      },
    });
    expect(readShellLayoutSnapshot({ defaultSidebarOpen: true }).sidebarOpen).toBe(false);
  });
});
