# Logger

## Responsibility

- Provide structured logging with four severity levels: `debug`, `info`, `warn`, `error`.
- Write log entries to date-stamped files (`newcc-YYYY-MM-DD.log`) under Electron's `logs` directory.
- Maintain an in-memory ring buffer (default 1000 entries) for runtime queries.
- Offer `createModuleLogger(moduleName)` factory so each module gets a scoped logger with its name embedded in every line.
- Expose renderer-side logging through `logger:write-renderer-log` so the frontend can write into the same log stream.

## Non-Goals

- Does not ship logs to a remote service; remote telemetry lives in `telemetry`.
- Does not rotate or compress old log files; Electron's `logs` directory accumulates daily files.
- Does not capture unhandled errors or stack traces automatically; callers must log explicitly.

## Public Entry

- `index.ts`: exports `loggerService`, `registerLoggerIpc`, `LogLevel`, `LogEntry`, `LoggerConfig`.
- `service.ts`: `loggerService` singleton and `createLoggerService()` factory.
- `types.ts`: `LogLevel`, `LogEntry`, `LoggerConfig` interfaces.
- `ipc.ts`: `registerLoggerIpc()` — registers all IPC handlers.

## IPC / Events

- `logger:get-entries` — return in-memory log entries, optionally filtered by level and limited by count.
- `logger:clear` — clear the in-memory buffer.
- `logger:get-config` / `logger:set-config` — read or update the minimum log level and buffer size.
- `logger:get-recent-logs` — return the last N entries as a formatted multi-line string.
- `logger:get-log-dir` — return the absolute path to the logs directory.
- `logger:open-log-file` — open the logs directory in the system file manager.
- `logger:write-renderer-log` — write a log entry from the renderer process.

## Safety Boundary

- Log level filtering prevents verbose entries from being written when the configured level is higher.
- File writes are wrapped in try/catch to prevent logging failures from crashing the app.
- No secret or token scrubbing is performed; callers must avoid logging sensitive data.

## Verification

- `npm run typecheck`
- `npm run lint`
- Call `loggerService.log('info', 'test', 'module')` and confirm the entry appears in both `getEntries()` and the date-stamped log file.

## Known Gaps

- No log rotation or max-size enforcement for on-disk files; old files accumulate indefinitely.
- The in-memory buffer truncates silently when `maxEntries` is exceeded; no notification to callers.
