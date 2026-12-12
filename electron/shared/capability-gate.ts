import { isEnabled } from './featureFlags';

/**
 * A gate describes the conditions under which a capability is available.
 * All conditions must be satisfied for the gate to pass.
 */
export interface CapabilityGate {
  /** Feature flag that must be enabled (true) for this capability to be available */
  flag?: string;
  /** Permissions that must all be present (reserved for future use) */
  permissions?: string[];
  /** Hard override: if true the gate always passes, if false it always fails */
  enabled?: boolean;
}

/**
 * Evaluates a capability gate against the current runtime feature flags.
 * Checks are performed at call-time so that flag toggles take effect immediately.
 */
export function isCapabilityAvailable(gate: CapabilityGate): boolean {
  // Hard override takes precedence
  if (gate.enabled === true) return true;
  if (gate.enabled === false) return false;

  // Feature flag check
  if (gate.flag !== undefined) {
    return isEnabled(gate.flag);
  }

  // No conditions means the gate is open
  return true;
}

/**
 * Wraps an API object so that individual methods are gated behind capability
 * conditions. Methods whose gate evaluates to false are replaced with a
 * function that throws a descriptive error. Methods without a gate pass
 * through untouched.
 *
 * Gates are evaluated at **call time**, not at wrapper creation time, so
 * runtime flag changes take effect immediately.
 */
export function gateApi<T extends Record<string, unknown>>(
  api: T,
  gates: Partial<Record<keyof T & string, CapabilityGate>>
): T {
  if (api == null) return {} as T;

  const result: Record<string, unknown> = {};

  for (const key of Object.keys(api) as (keyof T & string)[]) {
    const gate = gates[key];

    if (gate === undefined) {
      // No gate — pass through untouched
      result[key] = api[key];
      continue;
    }

    const original = api[key];

    if (typeof original === 'function') {
      // Bind the original method to `api` and wrap so gate is evaluated at call time
      const bound = (original as (...a: unknown[]) => unknown).bind(api);
      result[key] = (...args: unknown[]) => {
        if (isCapabilityAvailable(gate)) {
          return bound(...args);
        }

        const flagInfo = gate.flag ? ` (flag: ${gate.flag})` : '';
        throw new Error(
          `Capability "${key}" is not available${flagInfo}. ` +
            `The required feature flag is not enabled.`
        );
      };
    } else {
      // Non-function property — gate determines whether it's visible
      result[key] = isCapabilityAvailable(gate) ? original : undefined;
    }
  }

  return result as T;
}

/**
 * Conditionally removes entire API namespaces. If the gate evaluates to true
 * the original namespace is returned; if false, `null` is returned so the
 * consumer can substitute an empty object or omit the key.
 *
 * The gate is evaluated at call time when the proxy delegates to the original
 * methods, so runtime flag toggles take effect immediately.
 */
export function gateNamespace<T extends Record<string, unknown>>(
  api: T,
  gate: CapabilityGate
): T | null {
  if (isCapabilityAvailable(gate)) {
    // Wrap in a proxy so that each method call re-evaluates the gate at
    // call-time rather than at the moment gateNamespace was invoked.
    return new Proxy(api, {
      get(target: T, prop: string | symbol): unknown {
        const value = Reflect.get(target, prop);
        if (typeof value === 'function') {
          // Arrow function to avoid `this` ambiguity — we bind to `target`
          const bound = (value as (...a: unknown[]) => unknown).bind(target);
          return (...args: unknown[]) => {
            if (!isCapabilityAvailable(gate)) {
              const flagInfo = gate.flag ? ` (flag: ${gate.flag})` : '';
              throw new Error(
                `Namespace is not available${flagInfo}. ` +
                  `The required feature flag is not enabled.`
              );
            }
            return bound(...args);
          };
        }
        return value;
      },
    }) as T;
  }

  return null;
}

/**
 * Strict variant of `gateNamespace`: never falls back to the ungated API.
 * Always returns a call-time-gated proxy — when the gate is closed, every
 * method call throws instead of silently exposing the real implementation.
 *
 * This exists because `gateNamespace(...) ?? realApi` (the old pattern in
 * preload-api) silently re-exposed the ungated API whenever the gate was
 * closed at creation time, making the gate purely decorative.
 */
export function gateNamespaceStrict<T extends Record<string, unknown>>(
  api: T,
  gate: CapabilityGate
): T {
  const wrapped = {} as Record<string, unknown>;
  for (const key of Object.keys(api)) {
    const value = api[key];
    if (typeof value === 'function') {
      wrapped[key] = (...args: unknown[]) => {
        if (!isCapabilityAvailable(gate)) {
          const flagInfo = gate.flag ? ` (flag: ${gate.flag})` : '';
          throw new Error(
            `Namespace is not available${flagInfo}. ` + `The required feature flag is not enabled.`
          );
        }
        return (value as (...a: unknown[]) => unknown).call(api, ...args);
      };
    } else {
      wrapped[key] = value;
    }
  }
  return wrapped as T;
}
