import { act, create, type RenderedTree } from '../helpers/render-tree';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CodexSessionIcon } from '../../src/shared/ui/CodexSessionIcon';
import { MermaidDiagram } from '../../src/shared/ui/MermaidDiagram';
import { useTheme } from '../../src/shared/hooks/useTheme';
import { applyAppTheme } from '../../src/shared/lib/appTheme';
import {
  bootstrapQuickTheme,
  listenForExternalThemeChanges,
  syncRendererThemeFromMainSnapshot,
} from '../../src/shared/lib/themeRendererSync';
import { useAppStore } from '../../src/stores/useAppStore';

// Mermaid is loaded lazily inside an effect — stub it so mounting is cheap.
vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async () => ({ svg: '<svg data-mermaid-stub></svg>' })),
  },
}));

interface FakeMedia {
  setSystemDark(value: boolean): void;
  dispatch(): void;
  listenerCount(): number;
}

function stubMatchMedia(initialDark: boolean): FakeMedia {
  const listeners = new Set<() => void>();
  let dark = initialDark;
  const mql = {
    get matches() {
      return dark;
    },
    media: '(prefers-color-scheme: dark)',
    addEventListener: (type: string, cb: () => void) => {
      if (type === 'change') listeners.add(cb);
    },
    removeEventListener: (_type: string, cb: () => void) => {
      listeners.delete(cb);
    },
    addListener: (cb: () => void) => listeners.add(cb),
    removeListener: (cb: () => void) => listeners.delete(cb),
  };
  window.matchMedia = vi.fn(() => mql) as unknown as typeof window.matchMedia;
  return {
    setSystemDark(value: boolean) {
      dark = value;
    },
    dispatch() {
      for (const cb of [...listeners]) cb();
    },
    listenerCount: () => listeners.size,
  };
}

function root() {
  return document.documentElement;
}

describe('appTheme — the single DOM writer', () => {
  let media: FakeMedia;
  let setNativeTheme: ReturnType<typeof vi.fn>;
  let setTitleBarTheme: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    media = stubMatchMedia(false);
    setNativeTheme = vi.fn();
    setTitleBarTheme = vi.fn();
    (window as unknown as { electronAPI?: unknown }).electronAPI = {
      setNativeTheme,
      setTitleBarTheme,
    };
    window.localStorage.removeItem('newcc-theme');
    // Reset the writer's module state through the writer itself (also tears
    // down any media subscription left by a previous test).
    applyAppTheme('light');
    setNativeTheme.mockClear();
    setTitleBarTheme.mockClear();
  });

  it.each([
    ['light', 'light', 'light'],
    ['dark', 'dark', 'dark'],
    ['auto', 'system', 'light'],
  ] as const)(
    'AppSettings %s → data-mode verbatim, color-scheme resolved, native %s',
    (mode, expectedNative, expectedScheme) => {
      applyAppTheme(mode);
      expect(root().getAttribute('data-mode')).toBe(mode);
      expect(root().style.getPropertyValue('color-scheme')).toBe(expectedScheme);
      expect(root().style.getPropertyValue('color-scheme')).not.toBe('');
      expect(setNativeTheme).toHaveBeenCalledTimes(1);
      expect(setNativeTheme).toHaveBeenCalledWith(expectedNative);
      expect(setNativeTheme).not.toHaveBeenCalledWith('auto');
    }
  );

  it('explicit light wins over a dark system preference', () => {
    media.setSystemDark(true);
    applyAppTheme('light');
    expect(root().getAttribute('data-mode')).toBe('light');
    expect(root().style.getPropertyValue('color-scheme')).toBe('light');
    expect(setNativeTheme).toHaveBeenCalledWith('light');
  });

  it('explicit dark wins over a light system preference', () => {
    media.setSystemDark(false);
    applyAppTheme('dark');
    expect(root().getAttribute('data-mode')).toBe('dark');
    expect(root().style.getPropertyValue('color-scheme')).toBe('dark');
    expect(setNativeTheme).toHaveBeenCalledWith('dark');
  });

  it('auto: a media flip updates color-scheme + titlebar but never moves the native source off system', () => {
    media.setSystemDark(false);
    applyAppTheme('auto');
    expect(root().style.getPropertyValue('color-scheme')).toBe('light');
    expect(setNativeTheme).toHaveBeenCalledTimes(1);
    expect(setNativeTheme).toHaveBeenCalledWith('system');
    const titlebarCallsAfterApply = setTitleBarTheme.mock.calls.length;
    expect(titlebarCallsAfterApply).toBeGreaterThanOrEqual(1);

    media.setSystemDark(true);
    media.dispatch();
    expect(root().getAttribute('data-mode')).toBe('auto');
    expect(root().style.getPropertyValue('color-scheme')).toBe('dark');
    expect(setNativeTheme).toHaveBeenCalledTimes(1); // still 'system' only
    expect(setTitleBarTheme.mock.calls.length).toBeGreaterThan(titlebarCallsAfterApply);

    // A redundant dispatch with an unchanged scheme must not churn the chrome.
    const titlebarCallsAfterFlip = setTitleBarTheme.mock.calls.length;
    media.dispatch();
    expect(setTitleBarTheme.mock.calls.length).toBe(titlebarCallsAfterFlip);
    expect(setNativeTheme).toHaveBeenCalledTimes(1);
  });

  it('leaving auto tears down the media subscription', () => {
    applyAppTheme('auto');
    expect(media.listenerCount()).toBe(1);
    applyAppTheme('dark');
    expect(media.listenerCount()).toBe(0);
  });

  it('a missing or throwing native bridge never crashes and still writes the DOM', () => {
    (window as unknown as { electronAPI?: unknown }).electronAPI = undefined;
    expect(() => applyAppTheme('dark')).not.toThrow();
    expect(root().getAttribute('data-mode')).toBe('dark');
    expect(root().style.getPropertyValue('color-scheme')).toBe('dark');

    (window as unknown as { electronAPI?: unknown }).electronAPI = {
      setNativeTheme: () => {
        throw new Error('bridge exploded');
      },
      setTitleBarTheme: () => {
        throw new Error('bridge exploded');
      },
    };
    expect(() => applyAppTheme('light')).not.toThrow();
    expect(root().getAttribute('data-mode')).toBe('light');
    expect(root().style.getPropertyValue('color-scheme')).toBe('light');
  });

  it('quick entry (syncNative: false) writes the DOM but never touches the native source', () => {
    applyAppTheme('dark', { syncNative: false });
    expect(root().getAttribute('data-mode')).toBe('dark');
    expect(root().style.getPropertyValue('color-scheme')).toBe('dark');
    expect(setNativeTheme).not.toHaveBeenCalled();
    expect(setTitleBarTheme).toHaveBeenCalled(); // titlebar still follows
  });
});

describe('useAppStore theme sync', () => {
  let setNativeTheme: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    stubMatchMedia(false);
    setNativeTheme = vi.fn();
    (window as unknown as { electronAPI?: unknown }).electronAPI = {
      setNativeTheme,
      setTitleBarTheme: vi.fn(),
      modelSettings: {
        get: vi.fn(async () => ({})),
        set: vi.fn(async () => ({ ok: true })),
      },
    };
    applyAppTheme('light');
    setNativeTheme.mockClear();
  });

  it('setTheme drives the DOM writer and the bridge (auto → system, never auto)', () => {
    useAppStore.getState().setTheme('dark');
    expect(root().getAttribute('data-mode')).toBe('dark');
    expect(setNativeTheme).toHaveBeenCalledWith('dark');

    useAppStore.getState().setTheme('auto');
    expect(root().getAttribute('data-mode')).toBe('auto');
    expect(root().style.getPropertyValue('color-scheme')).toBe('light');
    expect(setNativeTheme).toHaveBeenLastCalledWith('system');
    for (const call of setNativeTheme.mock.calls) {
      expect(call[0]).not.toBe('auto');
    }
  });
});

function ThemeProbe() {
  const { mode, resolved } = useTheme();
  return <span data-mode={mode} data-resolved={resolved} />;
}

describe('useTheme is a read-only view — consumers cannot overwrite the theme', () => {
  let setNativeTheme: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    stubMatchMedia(false);
    setNativeTheme = vi.fn();
    (window as unknown as { electronAPI?: unknown }).electronAPI = {
      setNativeTheme,
      setTitleBarTheme: vi.fn(),
    };
    window.localStorage.removeItem('newcc-theme');
    // The probe reads the mode from AppSettings, so drive the store — it
    // delegates to the single DOM writer just like the app does.
    useAppStore.getState().setTheme('dark');
    setNativeTheme.mockClear();
  });

  it('useTheme.ts performs no DOM/localStorage/native writes (source contract)', () => {
    const source = readFileSync(
      resolve(import.meta.dirname, '../../src/shared/hooks/useTheme.ts'),
      'utf8'
    );
    // Prose in the header may mention the legacy keys; the code must not use them.
    expect(source).not.toMatch(/localStorage\.(getItem|setItem|removeItem)/);
    expect(source).not.toMatch(/['"]newcc-theme['"]/);
    expect(source).not.toMatch(/setAttribute\(/);
    expect(source).not.toMatch(/setNativeTheme\(/);
    expect(source).not.toMatch(/setProperty\(/);
  });

  it('mounting useTheme / CodexSessionIcon / MermaidDiagram never changes the applied theme', () => {
    // A stale legacy key that the old useTheme used to honor — AppSettings wins.
    window.localStorage.setItem('newcc-theme', 'light');

    let probe: RenderedTree | undefined;
    let icon: RenderedTree | undefined;
    let diagram: RenderedTree | undefined;
    act(() => {
      probe = create(<ThemeProbe />);
      icon = create(<CodexSessionIcon seed="agent-42" />);
      diagram = create(<MermaidDiagram chart="graph TD; A-->B" />);
    });

    expect(root().getAttribute('data-mode')).toBe('dark');
    expect(root().style.getPropertyValue('color-scheme')).toBe('dark');
    expect(setNativeTheme).not.toHaveBeenCalled();

    // The probe is a pure view of the contract, not a writer.
    const probeNode = probe!.root.findByType('span');
    expect(probeNode.props['data-mode']).toBe('dark');
    expect(probeNode.props['data-resolved']).toBe('dark');
    expect(icon).toBeTruthy();
    expect(diagram).toBeTruthy();

    act(() => {
      probe!.unmount();
      icon!.unmount();
      diagram!.unmount();
    });
    expect(root().getAttribute('data-mode')).toBe('dark');
    expect(setNativeTheme).not.toHaveBeenCalled();
  });

  it('resolves the auto mode through the media signal without pinning it', () => {
    useAppStore.getState().setTheme('auto');
    setNativeTheme.mockClear();
    let probe: RenderedTree | undefined;
    act(() => {
      probe = create(<ThemeProbe />);
    });
    expect(probe!.root.findByType('span').props['data-mode']).toBe('auto');
    expect(probe!.root.findByType('span').props['data-resolved']).toBe('light');
    expect(setNativeTheme).not.toHaveBeenCalled();
    act(() => {
      probe!.unmount();
    });
  });
});

describe('cross-window theme broadcast and first-frame authority', () => {
  let setNativeTheme: ReturnType<typeof vi.fn>;
  let setTitleBarTheme: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    stubMatchMedia(false);
    setNativeTheme = vi.fn();
    setTitleBarTheme = vi.fn();
    window.localStorage.removeItem('newcc-theme');
    applyAppTheme('dark', { syncNative: false });
    (window as unknown as { electronAPI?: unknown }).electronAPI = {
      setNativeTheme,
      setTitleBarTheme,
    };
    setNativeTheme.mockClear();
    setTitleBarTheme.mockClear();
  });

  it('a theme broadcast updates settings and DOM on every subscriber without re-pinning native', () => {
    const listeners = new Set<(payload: { mode: 'light' | 'dark' | 'auto' }) => void>();
    (window as unknown as { electronAPI?: unknown }).electronAPI = {
      setNativeTheme,
      setTitleBarTheme,
      onThemeChanged: (callback: (payload: { mode: 'light' | 'dark' | 'auto' }) => void) => {
        listeners.add(callback);
        return () => {
          listeners.delete(callback);
        };
      },
    };

    useAppStore.getState().setTheme('dark');
    setNativeTheme.mockClear();

    const unsubA = listenForExternalThemeChanges((mode) => {
      useAppStore.getState().adoptExternalTheme(mode);
    });
    let windowB = '';
    const unsubB = listenForExternalThemeChanges((mode) => {
      windowB = mode;
    });

    expect(listeners.size).toBe(2);
    act(() => {
      for (const listener of [...listeners]) listener({ mode: 'light' });
    });

    expect(useAppStore.getState().settings.theme).toBe('light');
    expect(root().getAttribute('data-mode')).toBe('light');
    expect(root().style.getPropertyValue('color-scheme')).toBe('light');
    expect(windowB).toBe('light');
    expect(setNativeTheme).not.toHaveBeenCalled();

    unsubA();
    unsubB();
  });

  it('chrome snapshot applies theme authority; desktop hydrate does not override or re-pin native', async () => {
    applyAppTheme('light', { syncNative: false });
    expect(setNativeTheme).not.toHaveBeenCalled();
    expect(root().getAttribute('data-mode')).toBe('light');

    (window as unknown as { electronAPI?: unknown }).electronAPI = {
      setNativeTheme,
      setTitleBarTheme,
      getNativeThemeMode: vi.fn().mockResolvedValue({ mode: 'dark' }),
      modelSettings: {
        get: vi.fn().mockResolvedValue({ theme: 'light' }),
      },
    };

    await syncRendererThemeFromMainSnapshot((mode) => {
      useAppStore.getState().adoptExternalTheme(mode);
    });
    expect(useAppStore.getState().settings.theme).toBe('dark');
    expect(root().getAttribute('data-mode')).toBe('dark');
    expect(setNativeTheme).not.toHaveBeenCalled();

    await useAppStore.getState().hydrateSettings({ syncRunMode: false });
    expect(useAppStore.getState().settings.theme).toBe('dark');
    expect(root().getAttribute('data-mode')).toBe('dark');
    expect(setNativeTheme).not.toHaveBeenCalled();
  });

  it('Quick Entry ignores a stale snapshot that resolves after a newer broadcast', async () => {
    let resolveSnapshot: (value: { mode: 'light' | 'dark' | 'auto' }) => void = () => {};
    const pending = new Promise<{ mode: 'light' | 'dark' | 'auto' }>((resolve) => {
      resolveSnapshot = resolve;
    });
    const listeners = new Set<(payload: { mode: 'light' | 'dark' | 'auto' }) => void>();
    const themeApi = {
      get: () => pending,
      onChanged: (callback: (payload: { mode: 'light' | 'dark' | 'auto' }) => void) => {
        listeners.add(callback);
        return () => {
          listeners.delete(callback);
        };
      },
    };

    const boot = bootstrapQuickTheme(themeApi);
    expect(listeners.size).toBe(1);
    act(() => {
      for (const listener of [...listeners]) listener({ mode: 'dark' });
    });
    expect(root().getAttribute('data-mode')).toBe('dark');

    resolveSnapshot({ mode: 'light' });
    await boot;

    expect(root().getAttribute('data-mode')).toBe('dark');
    expect(setNativeTheme).not.toHaveBeenCalled();
  });
  it('a stale desktop hydrate cannot overwrite a newer broadcast or re-pin native', async () => {
    let resolveDesktop: (value: { theme: 'light' | 'dark' | 'auto' }) => void = () => {};
    const pending = new Promise<{ theme: 'light' | 'dark' | 'auto' }>((resolve) => {
      resolveDesktop = resolve;
    });
    (window as unknown as { electronAPI?: unknown }).electronAPI = {
      setNativeTheme,
      setTitleBarTheme,
      modelSettings: { get: vi.fn(() => pending) },
    };

    const hydrate = useAppStore.getState().hydrateSettings({ syncRunMode: false });
    act(() => {
      useAppStore.getState().adoptExternalTheme('dark');
    });
    expect(useAppStore.getState().settings.theme).toBe('dark');
    expect(root().getAttribute('data-mode')).toBe('dark');
    setNativeTheme.mockClear();

    resolveDesktop({ theme: 'light' });
    await hydrate;

    expect(useAppStore.getState().settings.theme).toBe('dark');
    expect(root().getAttribute('data-mode')).toBe('dark');
    expect(setNativeTheme).not.toHaveBeenCalled();
  });
  it('adopt dark then a later desktop hydrate returns light without overriding theme or re-pinning native', async () => {
    act(() => {
      useAppStore.getState().adoptExternalTheme('dark');
    });
    expect(useAppStore.getState().settings.theme).toBe('dark');
    setNativeTheme.mockClear();

    (window as unknown as { electronAPI?: unknown }).electronAPI = {
      setNativeTheme,
      setTitleBarTheme,
      modelSettings: { get: vi.fn().mockResolvedValue({ theme: 'light' }) },
    };

    await useAppStore.getState().hydrateSettings({ syncRunMode: false });

    expect(useAppStore.getState().settings.theme).toBe('dark');
    expect(root().getAttribute('data-mode')).toBe('dark');
    expect(setNativeTheme).not.toHaveBeenCalled();
  });
});
