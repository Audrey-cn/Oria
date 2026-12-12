/**
 * Electron Sandbox Mode management.
 *
 * Provides a user-toggleable sandbox configuration for BrowserWindow webPreferences.
 *
 * ## Modes
 *
 * - **strict** — Maximum security. Enables Chromium's OS-level sandbox, which prevents
 *   the renderer process from accessing Node.js APIs or native modules. This is the
 *   recommended mode for production when no native modules are needed.
 *
 *   ⚠️ **Security trade-off**: In strict mode, `better-sqlite3` and any other native
 *   Node.js modules will **not** work in the renderer process because the sandbox
 *   prohibits `require()` of native `.node` addons. All native module access must go
 *   through IPC to the main process.
 *
 * - **compat** — Backward compatible. Disables the Chromium sandbox so native modules
 *   like `better-sqlite3` can be loaded in the preload script. Opt-in only; production
 *   default is **strict** (`getSandboxMode()` falls back to `'strict'`).
 *
 *   ⚠️ **Security trade-off**: With `sandbox: false`, a compromised renderer process
 *   can call `require()` and access Node.js APIs directly via the preload bridge.
 *   `contextIsolation: true` still provides a boundary, but the overall attack surface
 *   is larger than strict mode.
 *
 * ## Restart requirement
 *
 * Changing the sandbox mode requires restarting the application because
 * `webPreferences.sandbox` is set at `BrowserWindow` creation time and cannot be
 * changed on an existing window. The `RESTART_REQUIRED` flag signals this to the UI.
 */

import type { WebPreferences } from 'electron';

/** Sandbox mode: 'strict' enables the Chromium sandbox; 'compat' disables it for native modules. */
export type SandboxMode = 'strict' | 'compat';

/** Whether changing sandbox mode requires an application restart. */
export const RESTART_REQUIRED = true as const;

/**
 * In-memory cache of the current sandbox mode.
 * On first access, this is populated from the settings store;
 * until then it falls back to the default ('strict').
 */
let cachedMode: SandboxMode | null = null;

/**
 * Settings reader – injected at startup so this module stays decoupled
 * from the filesystem / Electron app APIs and remains unit-testable.
 */
let settingsReader: (() => SandboxMode | undefined) | null = null;

/**
 * Settings writer – injected at startup for persistence.
 */
let settingsWriter: ((mode: SandboxMode) => void) | null = null;

/**
 * Configure the settings backend. Called once during app initialization.
 *
 * @param reader – function that reads the persisted sandbox mode (may return undefined)
 * @param writer – function that persists the sandbox mode
 */
export function configureSandboxModeBackend(
  reader: () => SandboxMode | undefined,
  writer: (mode: SandboxMode) => void
): void {
  settingsReader = reader;
  settingsWriter = writer;
}

/** Validate that a value is a legitimate SandboxMode. */
function isValidMode(value: unknown): value is SandboxMode {
  return value === 'strict' || value === 'compat';
}

/**
 * Get the current sandbox mode.
 *
 * Resolution order:
 * 1. In-memory cache (set by a previous `setSandboxMode` call in this process).
 * 2. Persisted setting via the injected `settingsReader`.
 * 3. Default value `'strict'`.
 */
export function getSandboxMode(): SandboxMode {
  if (cachedMode !== null) {
    return cachedMode;
  }
  if (settingsReader) {
    const stored = settingsReader();
    if (isValidMode(stored)) {
      cachedMode = stored;
      return stored;
    }
  }
  cachedMode = 'strict';
  return 'strict';
}

/**
 * Persist a new sandbox mode.
 *
 * **Important**: Changing the sandbox mode takes effect only after an application
 * restart because `webPreferences.sandbox` is immutable on an existing BrowserWindow.
 *
 * @returns `true` if the mode was changed (restart required), `false` if it was already set.
 */
export function setSandboxMode(mode: SandboxMode): boolean {
  if (!isValidMode(mode)) {
    throw new Error(`Invalid sandbox mode: "${String(mode)}". Expected 'strict' or 'compat'.`);
  }
  const current = getSandboxMode();
  if (current === mode) {
    return false; // no change
  }
  cachedMode = mode;
  if (settingsWriter) {
    settingsWriter(mode);
  }
  return RESTART_REQUIRED;
}

/**
 * Return the `webPreferences` fragment for a BrowserWindow based on the given sandbox mode.
 *
 * | Preference          | strict | compat |
 * |--------------------|--------|--------|
 * | sandbox            | true   | false  |
 * | contextIsolation   | true   | true   |
 * | nodeIntegration    | false  | false  |
 * | webviewTag         | false  | true   |
 */
export function getWebPreferences(sandboxMode: SandboxMode): Partial<WebPreferences> {
  if (sandboxMode === 'strict') {
    return {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    };
  }

  // compat mode – preserves current behavior
  return {
    sandbox: false,
    contextIsolation: true,
    nodeIntegration: false,
    webviewTag: true,
  };
}

/**
 * Reset the in-memory cache. Useful for testing.
 */
export function resetSandboxModeCache(): void {
  cachedMode = null;
}
