import * as Sentry from '@sentry/react';
import { SENTRY_DATA_COLLECTION } from '../../../electron/shared/sentry-data-collection';

const SENTRY_DSN = import.meta.env.VITE_SENTRY_DSN ?? '';
const SENTRY_ENABLED = Boolean(SENTRY_DSN);

export function initSentryRenderer(): void {
  if (!SENTRY_ENABLED) return;

  Sentry.init({
    dsn: SENTRY_DSN,
    environment: import.meta.env.MODE,
    dataCollection: SENTRY_DATA_COLLECTION,
    maxBreadcrumbs: 30,
    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.replayIntegration({
        maskAllText: true,
        blockAllMedia: true,
      }),
    ],
    tracesSampleRate: 0.1,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0.1,
  });
}

export function captureRendererException(error: unknown): void {
  if (!SENTRY_ENABLED) return;
  Sentry.captureException(error);
}

export function captureRendererMessage(
  message: string,
  level: Sentry.SeverityLevel = 'info'
): void {
  if (!SENTRY_ENABLED) return;
  Sentry.captureMessage(message, level);
}

export function setRendererUser(id: string, username?: string): void {
  if (!SENTRY_ENABLED) return;
  Sentry.setUser({ id, username });
}

export function clearRendererUser(): void {
  if (!SENTRY_ENABLED) return;
  Sentry.setUser(null);
}
