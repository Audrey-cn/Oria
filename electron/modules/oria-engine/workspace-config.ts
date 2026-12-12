/**
 * Typed Oria Core Workspace config bridge.
 *
 * New CC exposes only a DECLARED registry of workspace keys from the Oria Core
 * config surface (`GET/PUT /api/config`, served by `hermes serve`) — never an
 * arbitrary record passthrough. Key names and value types mirror the official
 * Desktop `workspace` section
 * (`runtime/oria-engine/apps/desktop/src/app/settings/constants.ts`) and the
 * runtime defaults in `oria_core_cli/config_defaults.py`.
 *
 * The bridge is fail-closed: unknown keys are rejected, values that do not
 * match the declared schema are rejected, and undeclared keys from the
 * backend record are never transported to the renderer (this also keeps
 * credential-shaped config such as `*.api_key` out of this slice entirely).
 */

import { z } from 'zod';
import { SHARED_DESKTOP_IMAGE } from '../../shared/shared-desktop';
import { isSshIdentityPath } from '../../shared/ssh-identity-path';

const workspacePathSchema = z.string().max(4096);
const sshIdentityPathSchema = workspacePathSchema.refine(
  isSshIdentityPath,
  'ssh_key must be a local identity-file path'
);
const workspacePathListSchema = z.array(workspacePathSchema).max(256);
const workspaceEnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,255}$/, 'env var names must be bare identifiers');
const workspaceEnvListSchema = z.array(workspaceEnvNameSchema).max(256);

/**
 * Declared workspace config keys: camelCase identity → official snake_case
 * config path + strict value schema + the official runtime default (for UI
 * hints and documentation only; the backend serves defaults merged in).
 */
export const ORIA_CORE_WORKSPACE_CONFIG_KEYS = {
  terminalCwd: {
    path: 'terminal.cwd',
    schema: workspacePathSchema,
    officialDefault: '.',
  },
  dockerImage: {
    path: 'terminal.docker_image',
    schema: z.string().max(512),
    officialDefault: SHARED_DESKTOP_IMAGE,
  },
  sshHost: {
    path: 'terminal.ssh_host',
    schema: z.string().max(255),
    officialDefault: '',
  },
  sshUser: {
    path: 'terminal.ssh_user',
    schema: z.string().max(128),
    officialDefault: '',
  },
  sshPort: {
    path: 'terminal.ssh_port',
    schema: z.number().int().min(1).max(65535),
    officialDefault: 22,
  },
  deviceAlias: {
    path: 'desktop.device_alias',
    schema: z.string().trim().max(128),
    officialDefault: '',
  },
  remoteVncPort: {
    path: 'desktop.remote_vnc_port',
    schema: z.number().int().min(1).max(65535),
    officialDefault: 5900,
  },
  sshKey: {
    path: 'terminal.ssh_key',
    schema: workspacePathSchema,
    officialDefault: '',
  },
  repoScanEnabled: {
    path: 'desktop.repo_scan_enabled',
    schema: z.boolean(),
    officialDefault: true,
  },
  repoScanRoots: {
    path: 'desktop.repo_scan_roots',
    schema: workspacePathListSchema,
    officialDefault: [] as string[],
  },
  repoScanExcludePaths: {
    path: 'desktop.repo_scan_exclude_paths',
    schema: workspacePathListSchema,
    officialDefault: [] as string[],
  },
  codeExecutionMode: {
    path: 'code_execution.mode',
    schema: z.enum(['project', 'strict']),
    officialDefault: 'project',
  },
  persistentShell: {
    path: 'terminal.persistent_shell',
    schema: z.boolean(),
    officialDefault: true,
  },
  envPassthrough: {
    path: 'terminal.env_passthrough',
    schema: workspaceEnvListSchema,
    officialDefault: [] as string[],
  },
  fileReadMaxChars: {
    path: 'file_read_max_chars',
    schema: z.number().int().min(1).max(10_000_000),
    officialDefault: 100_000,
  },
} as const;

export type OriaCoreWorkspaceConfigKey = keyof typeof ORIA_CORE_WORKSPACE_CONFIG_KEYS;

/** Typed slice exposed to the renderer; null means the key is unset. */
export type OriaCoreWorkspaceConfigValues = {
  [K in OriaCoreWorkspaceConfigKey]: z.infer<
    (typeof ORIA_CORE_WORKSPACE_CONFIG_KEYS)[K]['schema']
  > | null;
};

/** Partial patch accepted by the save path; unknown keys fail validation. */
export type OriaCoreWorkspaceConfigPatch = Partial<{
  [K in OriaCoreWorkspaceConfigKey]: z.infer<(typeof ORIA_CORE_WORKSPACE_CONFIG_KEYS)[K]['schema']>;
}>;

function schemaForTransport(key: OriaCoreWorkspaceConfigKey) {
  return key === 'sshKey' ? sshIdentityPathSchema : ORIA_CORE_WORKSPACE_CONFIG_KEYS[key].schema;
}

export const oriaCoreWorkspaceConfigPatchSchema = z
  .object(
    Object.fromEntries(
      (Object.keys(ORIA_CORE_WORKSPACE_CONFIG_KEYS) as OriaCoreWorkspaceConfigKey[]).map((key) => [
        key,
        schemaForTransport(key),
      ])
    ) as {
      [K in OriaCoreWorkspaceConfigKey]: (typeof ORIA_CORE_WORKSPACE_CONFIG_KEYS)[K]['schema'];
    }
  )
  .partial()
  .strict();

const UNSAFE_PATH_PARTS = new Set(['__proto__', 'constructor', 'prototype']);

function configPathParts(path: string): string[] {
  const parts = path.split('.');
  if (parts.some((part) => part.length === 0 || UNSAFE_PATH_PARTS.has(part))) {
    throw new Error(`Unsafe Oria Core workspace config path: ${path}`);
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
 * Parse the backend `GET /api/config` record into the declared workspace
 * slice. Missing (or explicit-null) keys map to null; a present value that
 * violates the declared schema rejects the whole payload (fail-closed).
 */
export function parseOriaCoreWorkspaceConfigPayload(
  payload: unknown
): OriaCoreWorkspaceConfigValues {
  if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Oria Core returned an invalid workspace config record');
  }
  const record = payload as Record<string, unknown>;
  const values = {} as Record<OriaCoreWorkspaceConfigKey, unknown>;
  for (const key of Object.keys(ORIA_CORE_WORKSPACE_CONFIG_KEYS) as OriaCoreWorkspaceConfigKey[]) {
    const entry = ORIA_CORE_WORKSPACE_CONFIG_KEYS[key];
    const raw = getDeclaredValue(record, entry.path);
    if (raw === undefined || raw === null) {
      values[key] = null;
      continue;
    }
    const result = schemaForTransport(key).safeParse(raw);
    if (!result.success) {
      throw new Error(`Oria Core returned an invalid value for workspace config key ${entry.path}`);
    }
    values[key] = result.data;
  }
  return values as OriaCoreWorkspaceConfigValues;
}

/**
 * Validate a renderer patch against the declared registry. Unknown keys and
 * invalid values throw (fail-closed); call before issuing any backend I/O.
 */
export function parseOriaCoreWorkspaceConfigPatch(patch: unknown): OriaCoreWorkspaceConfigPatch {
  const result = oriaCoreWorkspaceConfigPatchSchema.safeParse(patch);
  if (!result.success) {
    throw new Error('Invalid Oria Core workspace config patch');
  }
  return result.data;
}

/**
 * Validate a renderer patch against the declared registry and merge it into a
 * clone of the current backend record. Unknown keys and invalid values throw
 * before anything is written; undeclared keys in the record pass through
 * untouched so the subsequent PUT cannot clobber them.
 */
export function applyOriaCoreWorkspaceConfigPatch(
  record: unknown,
  patch: unknown
): Record<string, unknown> {
  if (record == null || typeof record !== 'object' || Array.isArray(record)) {
    throw new Error('Oria Core workspace config base record is invalid');
  }
  const parsedPatch = parseOriaCoreWorkspaceConfigPatch(patch);
  const merged = structuredClone(record) as Record<string, unknown>;
  for (const [key, value] of Object.entries(parsedPatch)) {
    if (value === undefined) continue;
    const entry = ORIA_CORE_WORKSPACE_CONFIG_KEYS[key as OriaCoreWorkspaceConfigKey];
    setDeclaredValue(merged, entry.path, value);
  }
  return merged;
}
