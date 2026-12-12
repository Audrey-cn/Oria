import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppErrorBoundary, RendererFailure } from '../../src/AppErrorBoundary';
import {
  installRendererDiagnostics,
  reportRendererFailure,
} from '../../src/shared/lib/rendererDiagnostics';
import { startRenderer } from '../../src/shared/lib/rendererStartup';

const secret = 'https://private.test/Users/example?key=secret';
const moduleFailure = new TypeError('Failed to fetch dynamically imported module: ' + secret);
const cssFailure = new Error('Unable to preload CSS for ' + secret);
const writeLog = vi.fn(async (..._args: unknown[]) => {});
let now = 0;

beforeEach(() => {
  now += 60_000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { logger: { writeLog } },
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  writeLog.mockClear();
  sessionStorage.clear();
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: undefined });
});

describe('renderer entry', () => {
  it.each([moduleFailure, cssFailure])(
    'allows one guarded reload for %s until a successful import',
    async (reason) => {
      const load = vi.fn().mockRejectedValue(reason);
      const show = vi.fn();
      const reload = vi.fn();
      await startRenderer(load, show, reload);
      await startRenderer(load, show, reload);
      expect(reload).toHaveBeenCalledOnce();
      expect(show).toHaveBeenCalled();
      expect(JSON.stringify(writeLog.mock.calls)).not.toContain('private');
      const mount = vi.fn();
      await startRenderer(async () => mount, show, reload);
      expect(mount).toHaveBeenCalledOnce();
      await startRenderer(load, show, reload);
      expect(reload).toHaveBeenCalledTimes(2);
    }
  );

  it('keeps the fallback available when navigation itself fails and never loops', async () => {
    const reload = vi.fn(() => {
      throw new Error(secret);
    });
    const show = vi.fn();
    const load = vi.fn().mockRejectedValue(moduleFailure);
    await startRenderer(load, show, reload);
    await startRenderer(load, show, reload);
    expect(reload).toHaveBeenCalledOnce();
    expect(show).toHaveBeenCalledTimes(2);
  });

  it('keeps a manual fallback if storage is blocked and still boots on success', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error(secret);
    });
    const show = vi.fn();
    const reload = vi.fn();
    await startRenderer(
      async () => {
        throw moduleFailure;
      },
      show,
      reload
    );
    expect(show).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
    const mount = vi.fn();
    await startRenderer(async () => mount, show, reload);
    expect(mount).toHaveBeenCalledOnce();
  });

  it('does not reload after mounting starts or for arbitrary exceptions during import', async () => {
    const show = vi.fn();
    const reload = vi.fn();
    await startRenderer(
      async () => async () => {
        throw moduleFailure;
      },
      show,
      reload
    );
    await startRenderer(
      async () => {
        throw new Error(secret);
      },
      show,
      reload
    );
    expect(show).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(expect.any(String), moduleFailure);
    render(<RendererFailure startup language="zh" />);
    expect(screen.getByRole('alert').textContent).toContain('重新启动');
    expect(screen.getByRole('button', { name: '重新加载' })).toBeTruthy();
    expect(screen.getByRole('main').style.display).toBe('grid');
  });

  it('recovers a failed tree on explicit retry and keeps the original exception out of UI and IPC', () => {
    let broken = true;
    function Child() {
      if (broken) throw moduleFailure;
      return <p>Ready</p>;
    }
    render(
      <AppErrorBoundary getLanguage={() => 'en'}>
        <Child />
      </AppErrorBoundary>
    );
    expect(screen.getByRole('alert').textContent).toContain('unsaved changes');
    expect(document.body.innerHTML).not.toContain('private');
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('AppErrorBoundary'),
      moduleFailure,
      expect.any(String)
    );
    expect(writeLog).toHaveBeenCalledWith('error', 'renderer', 'Renderer failure', {
      context: 'render',
      code: 'module',
    });
    expect(JSON.stringify(writeLog.mock.calls)).not.toContain('private');
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('Ready')).toBeTruthy();
  });
});

describe('renderer diagnostics', () => {
  it('observes exceptions, rejections and bundle failures without canceling events or logging user data', () => {
    const stop = installRendererDiagnostics();
    const other = installRendererDiagnostics();
    other();
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    const image = document.createElement('img');
    document.head.append(link, image);
    try {
      const events = [
        new ErrorEvent('error', {
          cancelable: true,
          error: new ReferenceError(secret),
          filename: secret,
        }),
        Object.assign(new Event('unhandledrejection', { cancelable: true }), {
          reason: { message: secret, code: secret },
        }),
        Object.assign(new Event('vite:preloadError', { cancelable: true }), {
          payload: moduleFailure,
        }),
      ];
      for (const event of events) expect(window.dispatchEvent(event)).toBe(true);
      link.dispatchEvent(new Event('error'));
      image.dispatchEvent(new Event('error'));
    } finally {
      link.remove();
      image.remove();
      stop();
    }
    window.dispatchEvent(
      Object.assign(new Event('unhandledrejection'), { reason: new SyntaxError(secret) })
    );
    expect(writeLog.mock.calls.map((args) => args[3])).toEqual([
      { context: 'window', code: 'reference' },
      { context: 'promise', code: 'unknown' },
      { context: 'bundle', code: 'module' },
      { context: 'bundle', code: 'stylesheet' },
    ]);
    expect(JSON.stringify(writeLog.mock.calls)).not.toContain('private');
  });

  it('bounds repeated and distinct reports, including failures in the logger and throwing rejection objects', async () => {
    writeLog
      .mockImplementationOnce(() => {
        throw new Error(secret);
      })
      .mockRejectedValueOnce(new Error(secret));
    const proxy = Proxy.revocable({}, {});
    proxy.revoke();
    for (let i = 0; i < 100; i++) reportRendererFailure('window', proxy.proxy);
    expect(writeLog).toHaveBeenCalledOnce();
    for (const reason of [
      { code: 'SQLITE_BUSY' },
      new TypeError(),
      new SyntaxError(),
      moduleFailure,
      cssFailure,
      new RangeError(),
      new ReferenceError(),
      { code: 'ENOSPC' },
    ]) {
      reportRendererFailure('promise', reason);
    }
    expect(writeLog).toHaveBeenCalledTimes(8);
    expect(writeLog.mock.calls[1][3]).toEqual({ context: 'promise', code: 'SQLITE_BUSY' });
    now += 30_001;
    reportRendererFailure('window', proxy.proxy);
    expect(writeLog).toHaveBeenCalledTimes(9);
    await Promise.resolve();
  });
});
