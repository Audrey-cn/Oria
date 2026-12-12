/**
 * Env-var credential inventory contract for the Oria Core REST backend
 * (`/api/env`). Mirrors the official Desktop `EnvVarInfo` shape; parsed
 * defensively at the main-process boundary so a malformed backend row never
 * reaches the renderer. Secrets stay redacted: the list carries only
 * `is_set` + `redacted_value`, and reveal is an explicit one-shot POST.
 */

export interface OriaCoreEnvVarInfo {
  advanced: boolean;
  category: string;
  channelManaged: boolean;
  custom: boolean;
  description: string;
  isPassword: boolean;
  isSet: boolean;
  provider: string;
  providerLabel: string;
  redactedValue: string | null;
  tools: string[];
  url: string | null;
}

export interface OriaCoreEnvVarSetInput {
  profile: string | null;
  key: string;
  value: string;
}

export interface OriaCoreEnvVarKeyInput {
  profile: string | null;
  key: string;
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Oria Core returned an invalid ${field}`);
  }
  return value as Record<string, unknown>;
}

function optionalString(value: unknown, field: string): string {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new Error(`Oria Core returned an invalid ${field}`);
  return value;
}

function optionalBoolean(value: unknown, field: string, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') throw new Error(`Oria Core returned an invalid ${field}`);
  return value;
}

function stringList(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`Oria Core returned an invalid ${field}`);
  return value.map((item, index) => optionalString(item, `${field}[${index}]`));
}

export function parseOriaCoreEnvVarsPayload(payload: unknown): Record<string, OriaCoreEnvVarInfo> {
  const row = record(payload, 'env-var inventory');
  const result: Record<string, OriaCoreEnvVarInfo> = {};
  for (const [key, entry] of Object.entries(row)) {
    if (!key || key.length > 512) throw new Error(`Oria Core returned an invalid env-var key`);
    const item = record(entry, `env-var ${key}`);
    result[key] = {
      advanced: optionalBoolean(item.advanced, `${key}.advanced`, false),
      category: optionalString(item.category, `${key}.category`),
      channelManaged: optionalBoolean(item.channel_managed, `${key}.channel_managed`, false),
      custom: optionalBoolean(item.custom, `${key}.custom`, false),
      description: optionalString(item.description, `${key}.description`),
      isPassword: optionalBoolean(item.is_password, `${key}.is_password`, true),
      isSet: optionalBoolean(item.is_set, `${key}.is_set`, false),
      provider: optionalString(item.provider, `${key}.provider`),
      providerLabel: optionalString(item.provider_label, `${key}.provider_label`),
      redactedValue:
        item.redacted_value === null || item.redacted_value === undefined
          ? null
          : optionalString(item.redacted_value, `${key}.redacted_value`),
      tools: stringList(item.tools, `${key}.tools`),
      url:
        item.url === null || item.url === undefined ? null : optionalString(item.url, `${key}.url`),
    };
  }
  return result;
}

export function validateEnvVarKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed || trimmed.length > 512) {
    throw new Error('Invalid Oria Core env-var key');
  }
  for (const char of trimmed) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) throw new Error('Invalid Oria Core env-var key');
  }
  return trimmed;
}

export function validateEnvVarValue(value: string): string {
  if (value.length > 32_768) throw new Error('Oria Core env-var value is too long');
  return value;
}

/** Pin a write to the negotiated credential backend after any in-flight startup. */
export async function profileVaultWriteOptions(
  supervisor: Pick<import('./service-types').OriaCoreSupervisorPort, 'hasProfileVault'>
): Promise<{ vault_backed?: true }> {
  return (await supervisor.hasProfileVault?.()) ? { vault_backed: true } : {};
}
