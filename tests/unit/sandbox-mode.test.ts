import { describe, expect, it, beforeEach } from 'vitest';
import {
  SandboxMode,
  RESTART_REQUIRED,
  getSandboxMode,
  setSandboxMode,
  getWebPreferences,
  configureSandboxModeBackend,
  resetSandboxModeCache,
} from '@electron/shared/sandbox-mode';

describe('sandbox-mode', () => {
  beforeEach(() => {
    // Reset cache and backend before each test
    resetSandboxModeCache();
    configureSandboxModeBackend(
      () => undefined, // default: no stored setting
      () => {} // no-op writer
    );
  });

  describe('getSandboxMode', () => {
    it('defaults to strict mode for security', () => {
      expect(getSandboxMode()).toBe('strict');
    });

    it('returns strict mode when stored setting is strict', () => {
      configureSandboxModeBackend(
        () => 'strict' as SandboxMode,
        () => {}
      );
      resetSandboxModeCache();
      expect(getSandboxMode()).toBe('strict');
    });

    it('returns compat mode when stored setting is compat', () => {
      configureSandboxModeBackend(
        () => 'compat' as SandboxMode,
        () => {}
      );
      resetSandboxModeCache();
      expect(getSandboxMode()).toBe('compat');
    });

    it('falls back to strict when stored value is invalid', () => {
      configureSandboxModeBackend(
        () => 'unknown' as SandboxMode,
        () => {}
      );
      resetSandboxModeCache();
      expect(getSandboxMode()).toBe('strict');
    });

    it('falls back to strict when stored value is undefined', () => {
      configureSandboxModeBackend(
        () => undefined,
        () => {}
      );
      resetSandboxModeCache();
      expect(getSandboxMode()).toBe('strict');
    });

    it('uses in-memory cache after setSandboxMode', () => {
      setSandboxMode('strict');
      expect(getSandboxMode()).toBe('strict');
    });
  });

  describe('setSandboxMode', () => {
    it('returns true (restart required) when mode changes from strict to compat', () => {
      expect(getSandboxMode()).toBe('strict');
      const result = setSandboxMode('compat');
      expect(result).toBe(true);
    });

    it('returns true (restart required) when mode changes from compat to strict', () => {
      setSandboxMode('compat');
      const result = setSandboxMode('strict');
      expect(result).toBe(true);
    });

    it('returns false (no change) when setting the same mode', () => {
      expect(getSandboxMode()).toBe('strict');
      const result = setSandboxMode('strict');
      expect(result).toBe(false);
    });

    it('throws on invalid mode', () => {
      expect(() => setSandboxMode('invalid' as SandboxMode)).toThrow(/Invalid sandbox mode/);
    });

    it('persists via the settings writer', () => {
      let written: SandboxMode | undefined;
      configureSandboxModeBackend(
        () => undefined,
        (mode) => {
          written = mode;
        }
      );
      resetSandboxModeCache();

      setSandboxMode('compat');
      expect(written).toBe('compat');
    });
  });

  describe('getWebPreferences', () => {
    it('returns correct strict mode preferences', () => {
      const prefs = getWebPreferences('strict');
      expect(prefs.sandbox).toBe(true);
      expect(prefs.contextIsolation).toBe(true);
      expect(prefs.nodeIntegration).toBe(false);
      expect(prefs.webviewTag).toBe(false);
    });

    it('returns correct compat mode preferences (preserving current behavior)', () => {
      const prefs = getWebPreferences('compat');
      expect(prefs.sandbox).toBe(false);
      expect(prefs.contextIsolation).toBe(true);
      expect(prefs.nodeIntegration).toBe(false);
      expect(prefs.webviewTag).toBe(true);
    });

    it('strict mode enables sandbox and disables webviewTag', () => {
      const prefs = getWebPreferences('strict');
      expect(prefs.sandbox).toBe(true);
      expect(prefs.webviewTag).toBe(false);
    });

    it('compat mode preserves current behavior: sandbox=false, webviewTag=true', () => {
      const prefs = getWebPreferences('compat');
      expect(prefs.sandbox).toBe(false);
      expect(prefs.webviewTag).toBe(true);
    });

    it('both modes have contextIsolation=true and nodeIntegration=false', () => {
      const strictPrefs = getWebPreferences('strict');
      const compatPrefs = getWebPreferences('compat');

      expect(strictPrefs.contextIsolation).toBe(true);
      expect(strictPrefs.nodeIntegration).toBe(false);
      expect(compatPrefs.contextIsolation).toBe(true);
      expect(compatPrefs.nodeIntegration).toBe(false);
    });
  });

  describe('RESTART_REQUIRED', () => {
    it('is true because sandbox requires BrowserWindow recreation', () => {
      expect(RESTART_REQUIRED).toBe(true);
    });
  });

  describe('configureSandboxModeBackend', () => {
    it('allows injecting a custom settings reader', () => {
      configureSandboxModeBackend(
        () => 'strict' as SandboxMode,
        () => {}
      );
      resetSandboxModeCache();
      expect(getSandboxMode()).toBe('strict');
    });

    it('allows injecting a custom settings writer', () => {
      let writtenValue: SandboxMode | undefined;
      configureSandboxModeBackend(
        () => undefined,
        (mode) => {
          writtenValue = mode;
        }
      );
      resetSandboxModeCache();
      setSandboxMode('compat');
      expect(writtenValue).toBe('compat');
    });
  });

  describe('resetSandboxModeCache', () => {
    it('clears cached mode so next getSandboxMode reads from backend', () => {
      setSandboxMode('strict');
      expect(getSandboxMode()).toBe('strict');

      // Switch backend to return compat
      configureSandboxModeBackend(
        () => 'compat' as SandboxMode,
        () => {}
      );

      // Without reset, cache still returns 'strict'
      expect(getSandboxMode()).toBe('strict');

      // After reset, reads from backend
      resetSandboxModeCache();
      expect(getSandboxMode()).toBe('compat');
    });
  });
});
