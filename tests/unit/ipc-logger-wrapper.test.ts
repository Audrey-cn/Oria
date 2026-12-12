import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mock logger module ───────────────────────────────────────────────────────
const mockError = vi.fn();
const mockModuleLogger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: mockError,
};

vi.mock('@electron/modules/logger', () => ({
  loggerService: {
    createModuleLogger: vi.fn(() => mockModuleLogger),
  },
}));

// ── Dynamic import after mocks ───────────────────────────────────────────────
const { wrapIpcHandler } = await import('@electron/ipc/ipc-logger');

const mockEvent = {} as import('electron').IpcMainInvokeEvent;

beforeEach(() => {
  vi.clearAllMocks();
});

// ── Tests ────────────────────────────────────────────────────────────────────

describe('wrapIpcHandler', () => {
  describe('successful calls', () => {
    it('passes through the return value of the handler', async () => {
      const handler = vi.fn(async () => 'pong');
      const wrapped = wrapIpcHandler('ping', handler);

      const result = await wrapped(mockEvent);
      expect(result).toBe('pong');
      expect(handler).toHaveBeenCalledWith(mockEvent);
    });

    it('does not log anything on success', async () => {
      const handler = vi.fn(async () => 42);
      const wrapped = wrapIpcHandler('test-channel', handler);

      await wrapped(mockEvent);

      expect(mockError).not.toHaveBeenCalled();
    });

    it('passes arguments through to the handler', async () => {
      const handler = vi.fn(async (_event: unknown, a: string, b: number) => `${a}-${b}`);
      const wrapped = wrapIpcHandler('args-test', handler);

      const result = await wrapped(mockEvent, 'hello', 42);
      expect(result).toBe('hello-42');
      expect(handler).toHaveBeenCalledWith(mockEvent, 'hello', 42);
    });

    it('works with synchronous handlers', async () => {
      const handler = vi.fn((_event: unknown) => 'sync-result');
      const wrapped = wrapIpcHandler('sync', handler);

      const result = await wrapped(mockEvent);
      expect(result).toBe('sync-result');
    });
  });

  describe('error handling', () => {
    it('logs the error and re-throws it', async () => {
      const error = new Error('something broke');
      const handler = vi.fn(async () => {
        throw error;
      });
      const wrapped = wrapIpcHandler('failing-channel', handler);

      await expect(wrapped(mockEvent)).rejects.toThrow('something broke');

      // Error should have been logged
      expect(mockError).toHaveBeenCalledTimes(1);
      expect(mockError).toHaveBeenCalledWith('[failing-channel] something broke', {
        stack: error.stack,
      });
    });

    it('logs the error message for non-Error thrown values', async () => {
      const handler = vi.fn(async () => {
        throw 'string error';
      });
      const wrapped = wrapIpcHandler('string-throw', handler);

      await expect(wrapped(mockEvent)).rejects.toBe('string error');

      expect(mockError).toHaveBeenCalledWith('[string-throw] string error', undefined);
    });

    it('always re-throws the original error (not a wrapped one)', async () => {
      const originalError = new TypeError('type mismatch');
      const handler = vi.fn(async () => {
        throw originalError;
      });
      const wrapped = wrapIpcHandler('type-channel', handler);

      await expect(wrapped(mockEvent)).rejects.toBe(originalError);
    });

    it('logs the channel name in the error message', async () => {
      const handler = vi.fn(async () => {
        throw new Error('fail');
      });
      const wrapped = wrapIpcHandler('my-special-channel', handler);

      await expect(wrapped(mockEvent)).rejects.toThrow();

      const loggedMessage = mockError.mock.calls[0][0] as string;
      expect(loggedMessage).toContain('my-special-channel');
    });
  });
});
