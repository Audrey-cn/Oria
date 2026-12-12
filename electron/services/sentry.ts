import { app } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { initCrashReporter } from '../modules/telemetry/crashReporter';

export function initSentryMain(): void {
  const disabled = process.env.NEWCC_DISABLE_TELEMETRY?.toLowerCase();
  if (disabled === '1' || disabled === 'true') return;
  try {
    // Same synchronous AppSettings file used by model-settings/window-chrome.
    const settings: unknown = JSON.parse(
      readFileSync(join(app.getPath('userData'), 'model-settings.json'), 'utf8')
    );
    if (
      settings &&
      typeof settings === 'object' &&
      (settings as { telemetryEnabled?: unknown }).telemetryEnabled === false
    )
      return;
  } catch {
    // Missing or unreadable settings retain the existing DSN-based behavior.
  }
  // Delegate to the real crashReporter which handles DSN lookup and Sentry.init().
  // Fire-and-forget: the async init runs in the background; lifecycle.ts does not
  // need to await it since Sentry breadcrumbs/capture calls are themselves async.
  void initCrashReporter();
}

export function initSentryRenderer(): void {}
