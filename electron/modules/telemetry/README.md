# Telemetry

## Responsibility

- Initialize Sentry crash reporting on the main process when a DSN is configured in `<userData>/sentry-config.json`.
- Provide wrapper functions for capturing exceptions, messages, user identity, and breadcrumbs.
- Gracefully degrade to no-ops when Sentry SDK is not installed or no DSN is configured.

## Non-Goals

- Does not collect analytics, feature usage metrics, or performance traces; usage data lives in `usage-tracker`.
- Does not manage log files; `logger` owns file-based logging.
- Does not upload logs or diagnostics beyond what Sentry captures.
- Does not configure the Sentry DSN; the user or deployment must provide `sentry-config.json`.

## Public Entry

- `index.ts`: exports `initCrashReporter`, `captureException`, `captureMessage`, `setUser`, `addBreadcrumb`.
- `crashReporter.ts`: all implementation. Lazy-imports `@sentry/electron/main`.

## IPC / Events

None. This module is consumed internally by the main process.

## Safety Boundary

- Sentry initialization is skipped entirely when no DSN file exists or the file cannot be read.
- The `@sentry/electron/main` import is dynamic and wrapped in try/catch; a missing SDK does not crash the app.
- No data is sent without an explicit DSN configuration.

## Verification

- `npm run typecheck`
- `npm run lint`
- Remove `sentry-config.json` and confirm `initCrashReporter()` completes without error (no-op mode).
- With a valid DSN, call `captureException(new Error('test'))` and verify it appears in the Sentry dashboard.

## Known Gaps

- Only the main process is instrumented; renderer process errors are not automatically captured by this module.
- The DSN is read once at init time; changing it requires an app restart.
- No user consent or opt-out mechanism beyond removing the DSN file.
