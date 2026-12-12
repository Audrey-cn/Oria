import { describe, expect, it, vi } from 'vitest';

const terminalViewLifecycle = vi.hoisted(() => {
  type Effect = {
    callback: () => void | (() => void);
    dependencies: readonly unknown[] | undefined;
  };

  let hookIndex = 0;
  let hookValues: Array<{ current: unknown }> = [];
  let effects: Effect[] = [];
  const createdTerminals: Array<{
    options: { theme?: Record<string, string> };
    buffer: {
      active: {
        length: number;
        baseY: number;
        cursorY: number;
        getLine(index: number): { translateToString(): string } | undefined;
      };
    };
  }> = [];

  return {
    beginRender() {
      hookIndex = 0;
      effects = [];
    },
    reset() {
      hookIndex = 0;
      hookValues = [];
      effects = [];
      createdTerminals.splice(0);
    },
    effects() {
      return effects;
    },
    createdTerminals,
    useRef(initial: unknown) {
      const index = hookIndex++;
      if (!hookValues[index]) {
        // Index 0 is TerminalView's container ref. The suite calls the component as a
        // plain function, so it must be a real element rather than the null initial.
        hookValues[index] = {
          current: index === 0 ? document.createElement('div') : initial,
        };
      }
      return hookValues[index];
    },
    useCallback<T>(callback: T) {
      hookIndex += 1;
      return callback;
    },
    useState(initial: unknown) {
      const index = hookIndex++;
      if (!hookValues[index]) {
        hookValues[index] = { current: initial };
      }
      return [
        hookValues[index].current,
        (next: unknown) => {
          hookValues[index].current =
            typeof next === 'function'
              ? (next as (previous: unknown) => unknown)(hookValues[index].current)
              : next;
        },
      ];
    },
    useEffect(callback: () => void | (() => void), dependencies?: readonly unknown[]) {
      effects.push({ callback, dependencies });
    },
  };
});

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useCallback: terminalViewLifecycle.useCallback,
    useEffect: terminalViewLifecycle.useEffect,
    useRef: terminalViewLifecycle.useRef,
    useState: terminalViewLifecycle.useState,
  };
});

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    rows = 24;
    cols = 80;
    options: { theme?: Record<string, string> } = {};
    buffer = {
      active: {
        length: 0,
        baseY: 0,
        cursorY: 0,
        getLine: () => undefined,
      },
    };

    constructor(options?: { theme?: Record<string, string> }) {
      this.options = { ...options };
      terminalViewLifecycle.createdTerminals.push(this);
    }

    loadAddon() {}
    open() {}
    dispose() {}
    reset() {}
    clear() {}
    write(_data: string, callback?: () => void) {
      callback?.();
    }
    onData() {
      return { dispose() {} };
    }
    parser = {
      registerOscHandler() {
        return { dispose() {} };
      },
    };
    registerLinkProvider() {
      return { dispose() {} };
    }
    attachCustomKeyEventHandler() {}
    hasSelection() {
      return false;
    }
    getSelection() {
      return '';
    }
    paste() {}
    selectAll() {}
  },
}));

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}));

import {
  TerminalDisplaySynchronizer,
  TerminalView,
  buildTerminalTheme,
  type TerminalViewProps,
  planTerminalDisplaySync,
  synchronizeTerminalSize,
} from '../../src/widgets/terminal/ui/TerminalView';
import { readActiveTerminal } from '../../src/widgets/terminal/model/terminal-buffer-reader';
import { applyAppTheme } from '../../src/shared/lib/appTheme';
import { hslTripletToHex } from '../../src/shared/lib/titlebarTheme';

function dependenciesChanged(
  before: readonly unknown[] | undefined,
  after: readonly unknown[] | undefined
) {
  return (
    before?.length !== after?.length ||
    before?.some((dependency, index) => !Object.is(dependency, after?.[index])) === true
  );
}

function renderTerminalView(props: TerminalViewProps) {
  terminalViewLifecycle.beginRender();
  TerminalView(props);
  return terminalViewLifecycle.effects();
}

describe('TerminalView sizing bridge', () => {
  it('reclaims the active reader after a session-driven terminal rebuild', () => {
    terminalViewLifecycle.reset();
    vi.stubGlobal('window', {});
    const readerScope = {
      scopeId: 'reader-scope-session-switch',
      terminalId: 'terminal-1',
      active: true,
    };
    const firstEffects = renderTerminalView({ sessionId: 'pty-old', readerScope });
    const firstCleanups = new Map<number, () => void>();
    for (const index of [0, 2, 3]) {
      const cleanup = firstEffects[index].callback();
      if (typeof cleanup === 'function') firstCleanups.set(index, cleanup);
    }
    expect(readActiveTerminal(readerScope.scopeId)).not.toBeNull();

    const secondEffects = renderTerminalView({ sessionId: 'pty-new', readerScope });
    const changedEffects = [0, 2, 3].filter((index) =>
      dependenciesChanged(firstEffects[index].dependencies, secondEffects[index].dependencies)
    );
    for (const index of changedEffects) firstCleanups.get(index)?.();
    for (const index of changedEffects) secondEffects[index].callback();

    expect(readActiveTerminal(readerScope.scopeId)).not.toBeNull();
  });

  it('accepts a session-scoped reader descriptor alongside the terminal display props', () => {
    const props: TerminalViewProps = {
      displayData: 'read-only terminal output',
      readerScope: { scopeId: 'oria-core-session-a', terminalId: 'agent-terminal-1', active: true },
    };

    expect(props.readerScope).toEqual({
      scopeId: 'oria-core-session-a',
      terminalId: 'agent-terminal-1',
      active: true,
    });
  });

  it('remounts from session A to B without registering A buffer under B reader scope', () => {
    terminalViewLifecycle.reset();
    vi.stubGlobal('window', {});
    const effectsA = renderTerminalView({
      sessionId: 'pty-a',
      readerScope: { scopeId: 'session-a', terminalId: 'terminal-a', active: true },
    });
    const cleanups: Array<() => void> = [];
    for (const index of [0, 2, 3]) {
      const cleanup = effectsA[index].callback();
      if (typeof cleanup === 'function') cleanups.unshift(cleanup);
    }
    const terminalA = terminalViewLifecycle.createdTerminals[0];
    terminalA.buffer.active.length = 1;
    terminalA.buffer.active.getLine = () => ({ translateToString: () => 'session A buffer' });
    expect(readActiveTerminal('session-a')).toMatchObject({ text: 'session A buffer' });

    for (const cleanup of cleanups) cleanup();
    terminalViewLifecycle.reset();
    const effectsB = renderTerminalView({
      sessionId: 'pty-b',
      readerScope: { scopeId: 'session-b', terminalId: 'terminal-b', active: true },
    });
    for (const index of [0, 2, 3]) effectsB[index].callback();
    const terminalB = terminalViewLifecycle.createdTerminals[0];
    terminalB.buffer.active.length = 1;
    terminalB.buffer.active.getLine = () => ({ translateToString: () => 'session B buffer' });

    expect(readActiveTerminal('session-a')).toBeNull();
    expect(readActiveTerminal('session-b')).toMatchObject({ text: 'session B buffer' });
  });

  it('fits xterm and reports the resulting PTY dimensions', () => {
    const calls: string[] = [];
    const resize = vi.fn();

    const result = synchronizeTerminalSize({
      fit: () => calls.push('fit'),
      readSize: () => ({ cols: 118, rows: 39 }),
      resize,
      sessionId: 'pty-session-1',
    });

    expect(result).toEqual({ cols: 118, rows: 39 });
    expect(calls).toEqual(['fit']);
    expect(resize).toHaveBeenCalledWith('pty-session-1', 118, 39);
  });
});

describe('TerminalView display synchronization', () => {
  it.each([
    ['abc', 'abcdef', 0, 0, { kind: 'append', data: 'def' }],
    ['abcdef', 'cdefg', 0, 0, { kind: 'append', data: 'g' }],
    ['abc', 'xyz', 0, 0, { kind: 'replace', data: 'xyz' }],
    ['same', 'same', 0, 1, { kind: 'replace', data: 'same' }],
    ['same', 'same', 0, 0, { kind: 'none' }],
  ] as const)(
    'plans %s -> %s without duplicate writes',
    (previous, next, before, after, expected) => {
      expect(planTerminalDisplaySync(previous, next, before, after)).toEqual(expected);
    }
  );

  it('serializes queued append, replace, and append operations in order', async () => {
    const operations: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const synchronizer = new TerminalDisplaySynchronizer({
      write: (data) => {
        operations.push(`write:${data}`);
        if (data === 'abc') return new Promise<void>((resolve) => (releaseFirst = resolve));
      },
      reset: () => operations.push('reset'),
    });

    const first = synchronizer.synchronize('abc', 1, 0);
    const second = synchronizer.synchronize('XYZ', 2, 0);
    const third = synchronizer.synchronize('XYZ!', 3, 0);
    await vi.waitFor(() => expect(releaseFirst).toBeTypeOf('function'));
    expect(operations).toEqual(['write:abc']);
    releaseFirst?.();
    await Promise.all([first, second, third]);

    expect(operations).toEqual(['write:abc', 'reset', 'write:XYZ', 'write:!']);
  });

  it('converges a mount snapshot followed before readiness to the latest prop state', async () => {
    const writes: string[] = [];
    const synchronizer = new TerminalDisplaySynchronizer({
      write: (data) => writes.push(data),
      reset: vi.fn(),
    });

    const mounted = synchronizer.synchronize('ABC', 1, 0);
    const updated = synchronizer.synchronize('ABCD', 2, 0);
    await Promise.all([mounted, updated]);

    expect(writes).toEqual(['ABC', 'D']);
    expect(synchronizer.snapshot()).toEqual({ data: 'ABCD', renderRevision: 2, resetRevision: 0 });
  });

  it('recovers the queue after one synchronization rejects', async () => {
    const writes: string[] = [];
    let attempts = 0;
    const synchronizer = new TerminalDisplaySynchronizer({
      write: async (data) => {
        attempts += 1;
        if (attempts === 1) throw new Error('write failed');
        writes.push(data);
      },
      reset: vi.fn(),
    });

    await expect(synchronizer.synchronize('A', 1, 0)).rejects.toThrow('write failed');
    await expect(synchronizer.synchronize('AB', 2, 0)).resolves.toBeUndefined();
    expect(writes).toEqual(['AB']);
  });

  it('does not replay after disposal while an async reset is pending', async () => {
    let releaseReset: (() => void) | undefined;
    const write = vi.fn();
    const synchronizer = new TerminalDisplaySynchronizer({
      write,
      reset: () => new Promise<void>((resolve) => (releaseReset = resolve)),
    });

    const pending = synchronizer.synchronize('replacement', 1, 1);
    await vi.waitFor(() => expect(releaseReset).toBeTypeOf('function'));
    synchronizer.dispose();
    releaseReset?.();
    await pending;
    expect(write).not.toHaveBeenCalled();
  });
});

describe('Terminal theme palette (Line N)', () => {
  it('materializes concrete hex colors for the canvas — never hsl(var(...))', () => {
    for (const resolved of ['dark', 'light'] as const) {
      const theme = buildTerminalTheme(resolved);
      for (const value of Object.values(theme)) {
        expect(typeof value, String(value)).toBe('string');
        expect(value, String(value)).not.toContain('var(');
        expect(value, String(value)).toMatch(/^#[0-9a-f]{3,8}$/i);
      }
    }
  });

  it('keeps the Codex dark ANSI block verbatim and un-inverts the light achromatic ramp', () => {
    const dark = buildTerminalTheme('dark');
    expect(dark.black).toBe('#fff');
    expect(dark.red).toBe('#f67576');
    expect(dark.brightWhite).toBe('#828282');
    expect(dark.selectionBackground).toBe('#ffffff1a');

    const light = buildTerminalTheme('light');
    expect(light.black).toBe('#242424');
    expect(light.red).toBe('#f67576');
    expect(light.brightWhite).toBe('#242424');
    expect(light.selectionBackground).toBe('#0000001a');
  });

  it('parses computed HSL tokens to rgb hex and falls back to the documented values', () => {
    document.documentElement.style.setProperty('--terminal-bg', '120 50% 50%');
    const parsed = buildTerminalTheme('dark');
    expect(parsed.background).toBe(hslTripletToHex('120 50% 50%'));
    expect(parsed.background).not.toBe('#181818');

    document.documentElement.style.removeProperty('--terminal-bg');
    document.documentElement.style.setProperty('--terminal-bg', 'not-a-color');
    expect(buildTerminalTheme('dark').background).toBe('#181818');
    expect(buildTerminalTheme('light').background).toBe('#ffffff');
    document.documentElement.style.removeProperty('--terminal-bg');

    expect(buildTerminalTheme('dark').foreground).toBe('#dfdfdf');
    expect(buildTerminalTheme('light').foreground).toBe('#1a1c1f');
  });

  it('updates the existing terminal palette on theme change without rebuilding the terminal', () => {
    terminalViewLifecycle.reset();
    vi.stubGlobal('window', {});
    applyAppTheme('dark');
    document.documentElement.style.setProperty('--terminal-bg', '0 0% 9.4%');
    document.documentElement.style.setProperty('--terminal-fg', '0 0% 87.5%');
    const effects = renderTerminalView({ sessionId: 'pty-theme-live' });
    const cleanup = effects[0].callback() as () => void;
    const created = terminalViewLifecycle.createdTerminals[0];
    expect(created.options.theme?.background).toBe('#181818');
    expect(created.options.theme?.black).toBe('#fff');

    // Settings switch to light: the SAME terminal instance gets the new palette.
    document.documentElement.style.setProperty('--terminal-bg', '0 0% 100%');
    document.documentElement.style.setProperty('--terminal-fg', '216 8.8% 11.2%');
    applyAppTheme('light');
    expect(terminalViewLifecycle.createdTerminals).toHaveLength(1);
    expect(created.options.theme?.background).toBe('#ffffff');
    expect(created.options.theme?.black).toBe('#242424');
    expect(created.options.theme?.selectionBackground).toBe('#0000001a');

    // After unmount the subscription is gone — the dead terminal is untouched.
    cleanup();
    const frozen = { ...created.options.theme };
    document.documentElement.style.setProperty('--terminal-bg', '0 0% 9.4%');
    applyAppTheme('dark');
    expect(created.options.theme).toEqual(frozen);

    document.documentElement.style.removeProperty('--terminal-bg');
    document.documentElement.style.removeProperty('--terminal-fg');
    vi.unstubAllGlobals();
  });
});
