import { afterEach, expect, it, vi } from 'vitest';

const sentry = vi.hoisted(() => ({ init: vi.fn(), captureException: vi.fn() }));
const config = vi.hoisted(() => ({ exists: vi.fn(), read: vi.fn() }));
vi.mock('@sentry/electron/main', () => sentry);
vi.mock('electron', () => ({ app: { getPath: () => '/fixture' } }));
vi.mock('fs', () => ({ existsSync: config.exists, readFileSync: config.read }));

afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

it('skips crash initialization until a DSN is configured', async () => {
  config.exists.mockReturnValue(false);
  const reporter = await import('../../electron/modules/telemetry/crashReporter');
  await reporter.initCrashReporter();
  expect(sentry.init).not.toHaveBeenCalled();
});

it('sends opted-in exceptions with automated content collection disabled', async () => {
  const dsn = 'https://public@example.invalid/1';
  config.exists.mockReturnValue(true);
  config.read.mockReturnValue(JSON.stringify({ dsn }));
  const reporter = await import('../../electron/modules/telemetry/crashReporter');
  await reporter.initCrashReporter();
  expect(sentry.init).toHaveBeenCalledWith({
    dsn,
    beforeSend: expect.any(Function),
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      frameContextLines: 0,
    },
  });
  const scrubbed = sentry.init.mock.lastCall![0].beforeSend({ extra: { password: 'private' } });
  expect(scrubbed.extra.password).toBe('[REDACTED]');
  const error = new Error('fixture crash');
  await reporter.captureException(error);
  expect(sentry.captureException).toHaveBeenCalledWith(error);
});
