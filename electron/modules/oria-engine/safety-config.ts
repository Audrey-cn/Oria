/**
 * Typed Oria Core Safety config bridge.
 *
 * New CC exposes only a DECLARED registry of safety keys from the Oria Core
 * config surface (`GET/PUT /api/config`, served by `hermes serve`) — never an
 * arbitrary record passthrough. Key names and value types mirror the official
 * Desktop `safety` section
 * (`runtime/oria-engine/apps/desktop/src/app/settings/constants.ts`,
 * SECTIONS id 'safety'; `approvals.mode` options from ENUM_OPTIONS) and the
 * runtime defaults in `oria_core_cli/config_defaults.py`.
 *
 * The bridge is fail-closed: unknown keys are rejected, values that do not
 * match the declared schema are rejected, and undeclared keys from the
 * backend record are never transported to the renderer (this also keeps
 * credential-shaped config such as `*.api_key` out of this slice entirely).
 */

import { z } from 'zod';

// Command allowlist entries are user-controlled shell patterns, not
// credentials; they are still bounded in length and count (mirroring the
// workspace list bounds) so a hostile or buggy patch cannot smuggle an
// unbounded blob through the bridge.
const commandPatternSchema = z.string().max(4096);
const commandAllowlistSchema = z.array(commandPatternSchema).max(256);

/**
 * Declared safety config keys: camelCase identity → official snake_case
 * config path + strict value schema + the official runtime default (for UI
 * hints and documentation only; the backend serves defaults merged in).
 */
export const ORIA_CORE_SAFETY_CONFIG_KEYS = {
  executionPolicy: {
    path: 'approvals.execution_policy',
    schema: z.enum(['strict', 'balanced', 'trusted', 'full-auto']).nullable(),
    officialDefault: null,
  },
  approvalsMode: {
    path: 'approvals.mode',
    schema: z.enum(['manual', 'smart', 'off']),
    officialDefault: 'smart',
  },
  approvalsTimeout: {
    path: 'approvals.timeout',
    schema: z.number().int().min(1).max(86_400),
    officialDefault: 300,
  },
  mcpReloadConfirm: {
    path: 'approvals.mcp_reload_confirm',
    schema: z.boolean(),
    officialDefault: true,
  },
  commandAllowlist: {
    path: 'command_allowlist',
    schema: commandAllowlistSchema,
    officialDefault: [] as string[],
  },
  redactSecrets: {
    path: 'security.redact_secrets',
    schema: z.boolean(),
    officialDefault: true,
  },
  securityAllowPrivateUrls: {
    path: 'security.allow_private_urls',
    schema: z.boolean(),
    officialDefault: false,
  },
  browserAllowPrivateUrls: {
    path: 'browser.allow_private_urls',
    schema: z.boolean(),
    officialDefault: false,
  },
  browserAutoLocalForPrivateUrls: {
    path: 'browser.auto_local_for_private_urls',
    schema: z.boolean(),
    officialDefault: true,
  },
  checkpointsEnabled: {
    path: 'checkpoints.enabled',
    schema: z.boolean(),
    officialDefault: false,
  },
} as const;

export type OriaCoreSafetyConfigKey = keyof typeof ORIA_CORE_SAFETY_CONFIG_KEYS;

/** Typed slice exposed to the renderer; null means the key is unset. */
export type OriaCoreSafetyConfigValues = {
  [K in OriaCoreSafetyConfigKey]: z.infer<
    (typeof ORIA_CORE_SAFETY_CONFIG_KEYS)[K]['schema']
  > | null;
};

/** Partial patch accepted by the save path; unknown keys fail validation. */
export type OriaCoreSafetyConfigPatch = Partial<{
  [K in OriaCoreSafetyConfigKey]: z.infer<(typeof ORIA_CORE_SAFETY_CONFIG_KEYS)[K]['schema']>;
}>;

export const oriaCoreSafetyConfigPatchSchema = z
  .object(
    Object.fromEntries(
      (Object.keys(ORIA_CORE_SAFETY_CONFIG_KEYS) as OriaCoreSafetyConfigKey[]).map((key) => [
        key,
        ORIA_CORE_SAFETY_CONFIG_KEYS[key].schema,
      ])
    ) as {
      [K in OriaCoreSafetyConfigKey]: (typeof ORIA_CORE_SAFETY_CONFIG_KEYS)[K]['schema'];
    }
  )
  .partial()
  .strict();

const UNSAFE_PATH_PARTS = new Set(['__proto__', 'constructor', 'prototype']);

function configPathParts(path: string): string[] {
  const parts = path.split('.');
  if (parts.some((part) => part.length === 0 || UNSAFE_PATH_PARTS.has(part))) {
    throw new Error(`Unsafe Oria Core safety config path: ${path}`);
  }
  return parts;
}

function getDeclaredValue(record: Record<string, unknown>, path: string): unknown {
  let current: unknown = record;
  for (const part of configPathParts(path)) {
    if (current == null || typeof current !== 'object' || Array.isArray(current)) {
      return undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(current, part)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function setDeclaredValue(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = configPathParts(path);
  let current = target;
  for (const part of parts.slice(0, -1)) {
    const existing = Object.prototype.hasOwnProperty.call(current, part)
      ? current[part]
      : undefined;
    if (existing == null || typeof existing !== 'object' || Array.isArray(existing)) {
      const next: Record<string, unknown> = {};
      Object.defineProperty(current, part, {
        value: next,
        writable: true,
        enumerable: true,
        configurable: true,
      });
      current = next;
    } else {
      current = existing as Record<string, unknown>;
    }
  }
  Object.defineProperty(current, parts[parts.length - 1], {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/**
 * Parse the backend `GET /api/config` record into the declared safety slice.
 * Missing (or explicit-null) keys map to null; a present value that violates
 * the declared schema rejects the whole payload (fail-closed).
 */
export function parseOriaCoreSafetyConfigPayload(payload: unknown): OriaCoreSafetyConfigValues {
  if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Oria Core returned an invalid safety config record');
  }
  const record = payload as Record<string, unknown>;
  const values = {} as Record<OriaCoreSafetyConfigKey, unknown>;
  for (const key of Object.keys(ORIA_CORE_SAFETY_CONFIG_KEYS) as OriaCoreSafetyConfigKey[]) {
    const entry = ORIA_CORE_SAFETY_CONFIG_KEYS[key];
    const raw = getDeclaredValue(record, entry.path);
    if (raw === undefined || raw === null) {
      values[key] = null;
      continue;
    }
    const result = entry.schema.safeParse(raw);
    if (!result.success) {
      throw new Error(`Oria Core returned an invalid value for safety config key ${entry.path}`);
    }
    values[key] = result.data;
  }
  return values as OriaCoreSafetyConfigValues;
}

/**
 * Validate a renderer patch against the declared registry. Unknown keys and
 * invalid values throw (fail-closed); call before issuing any backend I/O.
 */
export function parseOriaCoreSafetyConfigPatch(patch: unknown): OriaCoreSafetyConfigPatch {
  const result = oriaCoreSafetyConfigPatchSchema.safeParse(patch);
  if (!result.success) {
    throw new Error('Invalid Oria Core safety config patch');
  }
  return result.data;
}

/**
 * Validate a renderer patch against the declared registry and merge it into a
 * clone of the current backend record. Unknown keys and invalid values throw
 * before anything is written; undeclared keys in the record pass through
 * untouched so the subsequent PUT cannot clobber them.
 */
export function applyOriaCoreSafetyConfigPatch(
  record: unknown,
  patch: unknown
): Record<string, unknown> {
  if (record == null || typeof record !== 'object' || Array.isArray(record)) {
    throw new Error('Oria Core safety config base record is invalid');
  }
  const parsedPatch = parseOriaCoreSafetyConfigPatch(patch);
  const merged = structuredClone(record) as Record<string, unknown>;
  for (const [key, value] of Object.entries(parsedPatch)) {
    if (value === undefined) continue;
    const entry = ORIA_CORE_SAFETY_CONFIG_KEYS[key as OriaCoreSafetyConfigKey];
    setDeclaredValue(merged, entry.path, value);
  }
  return merged;
}
