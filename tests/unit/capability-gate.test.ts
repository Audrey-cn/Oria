import { describe, it, expect, vi } from 'vitest';
import {
  CapabilityGate,
  isCapabilityAvailable,
  gateApi,
  gateNamespace,
  gateNamespaceStrict,
} from '@electron/shared/capability-gate';
import * as featureFlags from '@electron/shared/featureFlags';

describe('isCapabilityAvailable', () => {
  it('returns true when gate has no conditions', () => {
    expect(isCapabilityAvailable({})).toBe(true);
  });

  it('returns true when gate.enabled is explicitly true', () => {
    expect(isCapabilityAvailable({ enabled: true })).toBe(true);
    // Even if a flag would fail
    expect(isCapabilityAvailable({ enabled: true, flag: 'nonexistentFlag' })).toBe(true);
  });

  it('returns false when gate.enabled is explicitly false', () => {
    expect(isCapabilityAvailable({ enabled: false })).toBe(false);
    // Even if a flag would pass
    featureFlags.setFlag('testFlagTrue', true);
    expect(isCapabilityAvailable({ enabled: false, flag: 'testFlagTrue' })).toBe(false);
  });

  it('returns true when the specified flag is enabled', () => {
    featureFlags.setFlag('myTestFlag', true);
    expect(isCapabilityAvailable({ flag: 'myTestFlag' })).toBe(true);
  });

  it('returns false when the specified flag is not set', () => {
    // Ensure the flag is not set
    expect(isCapabilityAvailable({ flag: 'absolutelyNotARealFlag123' })).toBe(false);
  });

  it('returns false when the specified flag is set to false', () => {
    featureFlags.setFlag('disabledFlag', false);
    expect(isCapabilityAvailable({ flag: 'disabledFlag' })).toBe(false);
  });

  it('returns false when the specified flag is a non-boolean truthy value', () => {
    featureFlags.setFlag('stringFlag', 'yes');
    expect(isCapabilityAvailable({ flag: 'stringFlag' })).toBe(false);
  });

  it('evaluates flags at call time — runtime changes are reflected', () => {
    const flagName = 'runtimeToggleFlag';
    featureFlags.setFlag(flagName, false);

    const gate: CapabilityGate = { flag: flagName };
    expect(isCapabilityAvailable(gate)).toBe(false);

    featureFlags.setFlag(flagName, true);
    expect(isCapabilityAvailable(gate)).toBe(true);

    featureFlags.setFlag(flagName, false);
    expect(isCapabilityAvailable(gate)).toBe(false);
  });
});

describe('gateApi', () => {
  // Simple mock API for testing
  function createMockApi() {
    return {
      publicMethod: vi.fn(() => 'public result'),
      gatedMethod: vi.fn(() => 'gated result'),
      anotherGatedMethod: vi.fn(() => 'another gated result'),
      propertyValue: 'some property',
    };
  }

  it('passes through non-gated methods untouched', () => {
    const api = createMockApi();
    const gated = gateApi(api, {});

    expect(gated.publicMethod()).toBe('public result');
    expect(api.publicMethod).toHaveBeenCalled();
  });

  it('passes through non-gated properties untouched', () => {
    const api = createMockApi();
    const gated = gateApi(api, {});

    expect(gated.propertyValue).toBe('some property');
  });

  it('throws a descriptive error for gated methods when flag is not enabled', () => {
    const api = createMockApi();
    const gated = gateApi(api, {
      gatedMethod: { flag: 'enableGatedFeature' },
    });

    // Flag is not set, so this should throw
    expect(() => gated.gatedMethod()).toThrow(/Capability "gatedMethod" is not available/);
    expect(() => gated.gatedMethod()).toThrow(/enableGatedFeature/);
  });

  it('allows gated methods through when flag is enabled', () => {
    featureFlags.setFlag('enableGatedFeature', true);
    const api = createMockApi();
    const gated = gateApi(api, {
      gatedMethod: { flag: 'enableGatedFeature' },
    });

    expect(gated.gatedMethod()).toBe('gated result');
    expect(api.gatedMethod).toHaveBeenCalled();
  });

  it('evaluates gates at call time — runtime flag toggles take effect immediately', () => {
    const flagName = 'runtimeGateFlag';
    featureFlags.setFlag(flagName, true);

    const api = createMockApi();
    const gated = gateApi(api, {
      gatedMethod: { flag: flagName },
    });

    // Initially enabled
    expect(gated.gatedMethod()).toBe('gated result');

    // Disable at runtime
    featureFlags.setFlag(flagName, false);
    expect(() => gated.gatedMethod()).toThrow(/not available/);

    // Re-enable at runtime
    featureFlags.setFlag(flagName, true);
    expect(gated.gatedMethod()).toBe('gated result');
  });

  it('passes non-function properties through when gate is available', () => {
    featureFlags.setFlag('propFlag', true);
    const api = createMockApi();
    const gated = gateApi(api, {
      propertyValue: { flag: 'propFlag' },
    });

    expect(gated.propertyValue).toBe('some property');
  });

  it('sets non-function properties to undefined when gate is not available', () => {
    // Flag is not set
    const api = createMockApi();
    const gated = gateApi(api, {
      propertyValue: { flag: 'missingPropFlag' },
    });

    expect(gated.propertyValue).toBeUndefined();
  });

  it('respects enabled: true override on a gate', () => {
    const api = createMockApi();
    const gated = gateApi(api, {
      gatedMethod: { enabled: true, flag: 'nonexistentFlag' },
    });

    expect(gated.gatedMethod()).toBe('gated result');
  });

  it('respects enabled: false override on a gate', () => {
    featureFlags.setFlag('shouldNotMatterFlag', true);
    const api = createMockApi();
    const gated = gateApi(api, {
      gatedMethod: { enabled: false, flag: 'shouldNotMatterFlag' },
    });

    expect(() => gated.gatedMethod()).toThrow(/not available/);
  });

  it('passes arguments through to the original method', () => {
    featureFlags.setFlag('argsFlag', true);
    const api = {
      add: vi.fn((a: number, b: number) => a + b),
    };
    const gated = gateApi(api, {
      add: { flag: 'argsFlag' },
    });

    expect(gated.add(3, 7)).toBe(10);
    expect(api.add).toHaveBeenCalledWith(3, 7);
  });

  it('handles empty API object', () => {
    const gated = gateApi({} as Record<string, unknown>, {});
    expect(Object.keys(gated)).toHaveLength(0);
  });

  it('handles null API gracefully by returning empty object', () => {
    const gated = gateApi(null as unknown as Record<string, unknown>, {});
    expect(gated).toBeTruthy();
  });

  it('does not modify the original API object', () => {
    const api = createMockApi();
    const originalGatedMethod = api.gatedMethod;
    gateApi(api, {
      gatedMethod: { flag: 'someFlag' },
    });

    // Original should not be replaced
    expect(api.gatedMethod).toBe(originalGatedMethod);
    expect(api.gatedMethod()).toBe('gated result');
  });
});

describe('gateNamespace', () => {
  function createMockNamespace() {
    return {
      doSomething: vi.fn(() => 'did something'),
      doOther: vi.fn(() => 'did other'),
      value: 42,
    };
  }

  it('returns a proxy to the namespace when gate is available', () => {
    featureFlags.setFlag('enableNamespace', true);
    const ns = createMockNamespace();
    const result = gateNamespace(ns, { flag: 'enableNamespace' });

    expect(result).not.toBeNull();
    expect(result!.doSomething()).toBe('did something');
    expect(result!.doOther()).toBe('did other');
    expect(result!.value).toBe(42);
  });

  it('returns null when gate is not available', () => {
    // Flag is not set
    const ns = createMockNamespace();
    const result = gateNamespace(ns, { flag: 'enableMissingNamespace' });

    expect(result).toBeNull();
  });

  it('returns null when gate flag is set to false', () => {
    featureFlags.setFlag('disabledNamespace', false);
    const ns = createMockNamespace();
    const result = gateNamespace(ns, { flag: 'disabledNamespace' });

    expect(result).toBeNull();
  });

  it('returns namespace when enabled: true override is set', () => {
    const ns = createMockNamespace();
    const result = gateNamespace(ns, { enabled: true, flag: 'nonexistent' });

    expect(result).not.toBeNull();
    expect(result!.doSomething()).toBe('did something');
  });

  it('returns null when enabled: false override is set', () => {
    featureFlags.setFlag('shouldNotMatter', true);
    const ns = createMockNamespace();
    const result = gateNamespace(ns, { enabled: false, flag: 'shouldNotMatter' });

    expect(result).toBeNull();
  });

  it('returns namespace when gate has no conditions', () => {
    const ns = createMockNamespace();
    const result = gateNamespace(ns, {});

    expect(result).not.toBeNull();
    expect(result!.doSomething()).toBe('did something');
  });

  it('re-evaluates gate at call time — runtime flag changes take effect', () => {
    const flagName = 'runtimeNsToggle';
    featureFlags.setFlag(flagName, true);

    const ns = createMockNamespace();
    const result = gateNamespace(ns, { flag: flagName });

    expect(result).not.toBeNull();

    // Initially enabled — calls work
    expect(result!.doSomething()).toBe('did something');

    // Disable at runtime
    featureFlags.setFlag(flagName, false);
    expect(() => result!.doSomething()).toThrow(/Namespace is not available/);
    expect(() => result!.doSomething()).toThrow(/runtimeNsToggle/);

    // Re-enable at runtime
    featureFlags.setFlag(flagName, true);
    expect(result!.doSomething()).toBe('did something');
  });

  it('throws descriptive error when namespace is disabled at call time', () => {
    const flagName = 'nsGatingFlag';
    featureFlags.setFlag(flagName, false);

    const ns = createMockNamespace();
    const result = gateNamespace(ns, { flag: flagName });

    // Since gate is false, result is null
    expect(result).toBeNull();
  });

  it('handles namespace with no methods (empty object)', () => {
    featureFlags.setFlag('emptyNsFlag', true);
    const result = gateNamespace({} as Record<string, unknown>, { flag: 'emptyNsFlag' });

    expect(result).not.toBeNull();
  });
});

describe('gateNamespaceStrict', () => {
  const createMockNamespace = () => ({
    doSomething: () => 'did something',
    value: 42,
  });

  it('never returns null even when gate is closed at creation time', () => {
    const flagName = 'strictClosedAtCreation';
    featureFlags.setFlag(flagName, false);

    const result = gateNamespaceStrict(createMockNamespace(), { flag: flagName });

    expect(result).not.toBeNull();
    // Calls must throw instead of silently exposing the real implementation
    expect(() => result.doSomething()).toThrow(/Namespace is not available/);
    expect(() => result.doSomething()).toThrow(new RegExp(flagName));
  });

  it('allows calls when flag is enabled and blocks after runtime disable', () => {
    const flagName = 'strictRuntimeToggle';
    featureFlags.setFlag(flagName, true);

    const result = gateNamespaceStrict(createMockNamespace(), { flag: flagName });
    expect(result.doSomething()).toBe('did something');

    featureFlags.setFlag(flagName, false);
    expect(() => result.doSomething()).toThrow(/Namespace is not available/);

    featureFlags.setFlag(flagName, true);
    expect(result.doSomething()).toBe('did something');
  });

  it('blocks calls for unregistered flags (fail-closed, unlike the old ?? fallback)', () => {
    const result = gateNamespaceStrict(createMockNamespace(), {
      flag: 'neverRegisteredStrictFlag123',
    });
    expect(() => result.doSomething()).toThrow(/Namespace is not available/);
  });

  it('passes through non-function properties', () => {
    featureFlags.setFlag('strictPropsFlag', true);
    const result = gateNamespaceStrict(createMockNamespace(), { flag: 'strictPropsFlag' });
    expect(result.value).toBe(42);
  });
});
