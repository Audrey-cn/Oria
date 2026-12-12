/**
 * Typed Oria Core Memory & Context config bridge.
 *
 * New CC exposes only a DECLARED registry of memory/context keys from the
 * Oria Core config surface (`GET/PUT /api/config`, served by `hermes serve`) —
 * never an arbitrary record passthrough. Key names and value types mirror the
 * official Desktop `memory` section
 * (`runtime/oria-engine/apps/desktop/src/app/settings/constants.ts`,
 * SECTIONS id 'memory') and the runtime defaults in
 * `oria_core_cli/config_defaults.py`.
 *
 * The bridge is fail-closed: unknown keys are rejected, values that do not
 * match the declared schema are rejected, and undeclared keys from the
 * backend record are never transported to the renderer.
 */

import { z } from 'zod';

const contextEngineSchema = z.enum(['compressor', 'default', 'custom']);

/**
 * Declared memory/context config keys: camelCase identity → official
 * snake_case config path + strict value schema + the official runtime default
 * (for UI hints and documentation only; the backend serves defaults merged
 * in).
 */
export const ORIA_CORE_MEMORY_CONFIG_KEYS = {
  memoryEnabled: {
    path: 'memory.memory_enabled',
    schema: z.boolean(),
    officialDefault: true,
  },
  userProfileEnabled: {
    path: 'memory.user_profile_enabled',
    schema: z.boolean(),
    officialDefault: true,
  },
  memoryCharLimit: {
    path: 'memory.memory_char_limit',
    schema: z.number().int().min(100).max(1_000_000),
    officialDefault: 2200,
  },
  contextEngine: {
    path: 'context.engine',
    schema: contextEngineSchema,
    officialDefault: 'compressor',
  },
  compressionEnabled: {
    path: 'compression.enabled',
    schema: z.boolean(),
    officialDefault: true,
  },
  compressionThreshold: {
    path: 'compression.threshold',
    schema: z.number().min(0).max(1),
    officialDefault: 0.5,
  },
  compressionTargetRatio: {
    path: 'compression.target_ratio',
    schema: z.number().min(0).max(1),
    officialDefault: 0.2,
  },
  compressionProtectLastN: {
    path: 'compression.protect_last_n',
    schema: z.number().int().min(0).max(10_000),
    officialDefault: 20,
  },
} as const;

export type OriaCoreMemoryConfigKey = keyof typeof ORIA_CORE_MEMORY_CONFIG_KEYS;

/** Typed slice exposed to the renderer; null means the key is unset. */
export type OriaCoreMemoryConfigValues = {
  [K in OriaCoreMemoryConfigKey]: z.infer<
    (typeof ORIA_CORE_MEMORY_CONFIG_KEYS)[K]['schema']
  > | null;
};

/** Partial patch accepted by the save path; unknown keys fail validation. */
export type OriaCoreMemoryConfigPatch = Partial<{
  [K in OriaCoreMemoryConfigKey]: z.infer<(typeof ORIA_CORE_MEMORY_CONFIG_KEYS)[K]['schema']>;
}>;

export const oriaCoreMemoryConfigPatchSchema = z
  .object(
    Object.fromEntries(
      (Object.keys(ORIA_CORE_MEMORY_CONFIG_KEYS) as OriaCoreMemoryConfigKey[]).map((key) => [
        key,
        ORIA_CORE_MEMORY_CONFIG_KEYS[key].schema,
      ])
    ) as {
      [K in OriaCoreMemoryConfigKey]: (typeof ORIA_CORE_MEMORY_CONFIG_KEYS)[K]['schema'];
    }
  )
  .partial()
  .strict();

const UNSAFE_PATH_PARTS = new Set(['__proto__', 'constructor', 'prototype']);

function configPathParts(path: string): string[] {
  const parts = path.split('.');
  if (parts.some((part) => part.length === 0 || UNSAFE_PATH_PARTS.has(part))) {
    throw new Error(`Unsafe Oria Core memory config path: ${path}`);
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
 * Parse the backend `GET /api/config` record into the declared
 * memory/context slice. Missing (or explicit-null) keys map to null; a
 * present value that violates the declared schema rejects the whole payload
 * (fail-closed).
 */
export function parseOriaCoreMemoryConfigPayload(payload: unknown): OriaCoreMemoryConfigValues {
  if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Oria Core returned an invalid memory config record');
  }
  const record = payload as Record<string, unknown>;
  const values = {} as Record<OriaCoreMemoryConfigKey, unknown>;
  for (const key of Object.keys(ORIA_CORE_MEMORY_CONFIG_KEYS) as OriaCoreMemoryConfigKey[]) {
    const entry = ORIA_CORE_MEMORY_CONFIG_KEYS[key];
    const raw = getDeclaredValue(record, entry.path);
    if (raw === undefined || raw === null) {
      values[key] = null;
      continue;
    }
    const result = entry.schema.safeParse(raw);
    if (!result.success) {
      throw new Error(`Oria Core returned an invalid value for memory config key ${entry.path}`);
    }
    values[key] = result.data;
  }
  return values as OriaCoreMemoryConfigValues;
}

/**
 * Validate a renderer patch against the declared registry. Unknown keys and
 * invalid values throw (fail-closed); call before issuing any backend I/O.
 */
export function parseOriaCoreMemoryConfigPatch(patch: unknown): OriaCoreMemoryConfigPatch {
  const result = oriaCoreMemoryConfigPatchSchema.safeParse(patch);
  if (!result.success) {
    throw new Error('Invalid Oria Core memory config patch');
  }
  return result.data;
}

/**
 * Validate a renderer patch against the declared registry and merge it into a
 * clone of the current backend record. Unknown keys and invalid values throw
 * before anything is written; undeclared keys in the record pass through
 * untouched so the subsequent PUT cannot clobber them.
 */
export function applyOriaCoreMemoryConfigPatch(
  record: unknown,
  patch: unknown
): Record<string, unknown> {
  if (record == null || typeof record !== 'object' || Array.isArray(record)) {
    throw new Error('Oria Core memory config base record is invalid');
  }
  const parsedPatch = parseOriaCoreMemoryConfigPatch(patch);
  const merged = structuredClone(record) as Record<string, unknown>;
  for (const [key, value] of Object.entries(parsedPatch)) {
    if (value === undefined) continue;
    const entry = ORIA_CORE_MEMORY_CONFIG_KEYS[key as OriaCoreMemoryConfigKey];
    setDeclaredValue(merged, entry.path, value);
  }
  return merged;
}
