import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('featureFlags', () => {
  let setFlag: (name: string, value: boolean | string | number) => void;
  let getFlag: (name: string) => boolean | string | number | undefined;
  let isEnabled: (name: string) => boolean;
  let registerDefaultFlags: (defaults: Record<string, boolean | string | number>) => void;

  beforeEach(async () => {
    vi.resetModules();
    const mod = await import('@electron/shared/featureFlags');
    setFlag = mod.setFlag;
    getFlag = mod.getFlag;
    isEnabled = mod.isEnabled;
    registerDefaultFlags = mod.registerDefaultFlags;
  });

  describe('getFlag', () => {
    it('returns undefined for unknown flag', () => {
      expect(getFlag('nonexistent_flag_xyz')).toBeUndefined();
    });
  });

  describe('setFlag + getFlag roundtrip', () => {
    it('stores and retrieves boolean true', () => {
      setFlag('testBool', true);
      expect(getFlag('testBool')).toBe(true);
    });

    it('stores and retrieves boolean false', () => {
      setFlag('testBoolFalse', false);
      expect(getFlag('testBoolFalse')).toBe(false);
    });

    it('stores and retrieves string values', () => {
      setFlag('testStr', 'hello');
      expect(getFlag('testStr')).toBe('hello');
    });

    it('stores and retrieves number values', () => {
      setFlag('testNum', 42);
      expect(getFlag('testNum')).toBe(42);
    });
  });

  describe('isEnabled', () => {
    it('returns true for boolean true', () => {
      setFlag('enabledFlag', true);
      expect(isEnabled('enabledFlag')).toBe(true);
    });

    it('returns false for boolean false', () => {
      setFlag('disabledFlag', false);
      expect(isEnabled('disabledFlag')).toBe(false);
    });

    it('returns false for string value', () => {
      setFlag('strFlag', 'true'); // string "true", not boolean true
      expect(isEnabled('strFlag')).toBe(false);
    });

    it('returns false for number value', () => {
      setFlag('numFlag', 1);
      expect(isEnabled('numFlag')).toBe(false);
    });

    it('returns false for undefined flag', () => {
      expect(isEnabled('noSuchFlag')).toBe(false);
    });
  });

  describe('registerDefaultFlags', () => {
    it('sets defaults when not already present', () => {
      const uniqueKey = `unique_${Date.now()}`;
      registerDefaultFlags({ [uniqueKey]: 'defaultValue' });
      expect(getFlag(uniqueKey)).toBe('defaultValue');
    });

    it('does NOT override existing flags', () => {
      setFlag('existingFlag', 'original');
      registerDefaultFlags({ existingFlag: 'overwritten' });
      expect(getFlag('existingFlag')).toBe('original');
    });
  });

  describe('case insensitivity', () => {
    it('setFlag with uppercase → getFlag with lowercase returns the value', () => {
      setFlag('CaseTest', true);
      expect(getFlag('casetest')).toBe(true);
    });

    it('setFlag with lowercase → getFlag with uppercase returns the value', () => {
      setFlag('lowerkey', 99);
      expect(getFlag('LOWERKEY')).toBe(99);
    });

    it('isEnabled is case-insensitive', () => {
      setFlag('MyFlag', true);
      expect(isEnabled('myflag')).toBe(true);
      expect(isEnabled('MYFLAG')).toBe(true);
    });
  });

  describe('default flags registered on module load', () => {
    // Capability gate flags consumed by preload-api via gateNamespaceStrict.
    it('enableComputerUse defaults to true', () => {
      expect(getFlag('enableComputerUse')).toBe(true);
      expect(isEnabled('enableComputerUse')).toBe(true);
    });

    it('enableBrowser defaults to true', () => {
      expect(getFlag('enableBrowser')).toBe(true);
      expect(isEnabled('enableBrowser')).toBe(true);
    });

    it('enableSSH defaults to true', () => {
      expect(getFlag('enableSSH')).toBe(true);
      expect(isEnabled('enableSSH')).toBe(true);
    });

    it('enableSSH is turned on by the NEW_CC_FLAG_ env override', async () => {
      process.env.NEW_CC_FLAG_ENABLESSH = 'true';
      try {
        vi.resetModules();
        const fresh = await import('@electron/shared/featureFlags');
        expect(fresh.getFlag('enableSSH')).toBe(true);
        expect(fresh.isEnabled('enableSSH')).toBe(true);
      } finally {
        delete process.env.NEW_CC_FLAG_ENABLESSH;
      }
    });
  });
});

describe('featureFlags env var override', () => {
  const ENV_KEY = 'NEW_CC_FLAG_TESTENVFLAG';

  afterEach(() => {
    delete process.env[ENV_KEY];
  });

  it('hasEnvFlagOverride reports env-sourced flags', async () => {
    process.env[ENV_KEY] = 'true';
    vi.resetModules();
    const fresh = await import('@electron/shared/featureFlags');
    expect(fresh.hasEnvFlagOverride('TESTENVFLAG')).toBe(true);
    expect(fresh.hasEnvFlagOverride('enableSSH')).toBe(false);
  });

  it('loads boolean true from process.env', async () => {
    process.env[ENV_KEY] = 'true';
    vi.resetModules();
    const { getFlag } = await import('@electron/shared/featureFlags');
    expect(getFlag('testenvflag')).toBe(true);
  });

  it('loads boolean false from process.env', async () => {
    process.env[ENV_KEY] = 'false';
    vi.resetModules();
    const { getFlag } = await import('@electron/shared/featureFlags');
    expect(getFlag('testenvflag')).toBe(false);
  });

  it('loads "1" as true from process.env', async () => {
    process.env[ENV_KEY] = '1';
    vi.resetModules();
    const { getFlag } = await import('@electron/shared/featureFlags');
    expect(getFlag('testenvflag')).toBe(true);
  });

  it('loads "0" as false from process.env', async () => {
    process.env[ENV_KEY] = '0';
    vi.resetModules();
    const { getFlag } = await import('@electron/shared/featureFlags');
    expect(getFlag('testenvflag')).toBe(false);
  });

  it('loads numeric string as number from process.env', async () => {
    process.env[ENV_KEY] = '42';
    vi.resetModules();
    const { getFlag } = await import('@electron/shared/featureFlags');
    expect(getFlag('testenvflag')).toBe(42);
  });

  it('loads plain string from process.env', async () => {
    process.env[ENV_KEY] = 'hello';
    vi.resetModules();
    const { getFlag } = await import('@electron/shared/featureFlags');
    expect(getFlag('testenvflag')).toBe('hello');
  });

  it('env var flag name is case-insensitive', async () => {
    process.env[ENV_KEY] = 'true';
    vi.resetModules();
    const { isEnabled } = await import('@electron/shared/featureFlags');
    expect(isEnabled('TESTENVFLAG')).toBe(true);
  });
});
