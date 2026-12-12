import { app } from 'electron';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { SENTRY_DATA_COLLECTION } from '../../shared/sentry-data-collection';
import { beforeSendScrubber } from '../../shared/sentry-pii-scrubber';

let initialized = false;

async function getSentry() {
  try {
    return await import('@sentry/electron/main');
  } catch {
    return null;
  }
}

export async function initCrashReporter(): Promise<void> {
  if (initialized) return;

  const configPath = join(app.getPath('userData'), 'sentry-config.json');
  let dsn: string | undefined;

  try {
    if (existsSync(configPath)) {
      const config = JSON.parse(readFileSync(configPath, 'utf-8')) as { dsn?: string };
      dsn = config.dsn;
    }
  } catch {
    // config read failed, skip Sentry
  }

  if (!dsn) {
    initialized = true;
    return;
  }

  const Sentry = await getSentry();
  if (Sentry) {
    Sentry.init({
      dsn,
      dataCollection: SENTRY_DATA_COLLECTION,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Sentry expects ErrorEvent but our scrubber is generic
      beforeSend: beforeSendScrubber as any,
    });
    initialized = true;
  }
}

export async function captureException(error: Error): Promise<void> {
  const Sentry = await getSentry();
  Sentry?.captureException(error);
}

export async function captureMessage(message: string): Promise<void> {
  const Sentry = await getSentry();
  Sentry?.captureMessage(message);
}

export async function setUser(
  user: { id: string; email?: string; username?: string } | null
): Promise<void> {
  const Sentry = await getSentry();
  Sentry?.setUser(user);
}

export async function addBreadcrumb(breadcrumb: {
  category?: string;
  message?: string;
  level?: 'fatal' | 'error' | 'warning' | 'info' | 'debug';
  data?: Record<string, unknown>;
}): Promise<void> {
  const Sentry = await getSentry();
  Sentry?.addBreadcrumb(breadcrumb);
}
