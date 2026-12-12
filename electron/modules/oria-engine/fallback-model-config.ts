import { z } from 'zod';

import { parseOriaCoreOkReceipt } from './capability-hubs';
import type { OriaCoreHubRestRequest } from './service-rest';
import type { OriaCoreRestRequestOptions } from './rest-client';

const profile = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
  .nullable();
const identity = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => value.trim() === value && !/\p{Cc}/u.test(value));
const route = z.object({
  provider: identity.max(256).refine((value) => value.toLowerCase() !== 'auto'),
  model: identity,
});

export const getFallbackModelsSchema = z.object({ profile }).strict();
export const setFallbackModelsSchema = z
  .object({ profile, models: z.array(route.strict()).max(3) })
  .strict();

export interface OriaCoreFallbackModel {
  provider: string;
  model: string;
}

export interface OriaCoreGetFallbackModelsInput {
  profile: string | null;
}

export interface OriaCoreSetFallbackModelsInput extends OriaCoreGetFallbackModelsInput {
  models: OriaCoreFallbackModel[];
}

export function parseOriaCoreGetFallbackModelsInput(
  input: unknown
): OriaCoreGetFallbackModelsInput {
  const result = getFallbackModelsSchema.safeParse(input);
  if (!result.success) throw new Error('Invalid Oria Core fallback model input');
  return result.data;
}

export function parseOriaCoreSetFallbackModelsInput(
  input: unknown
): OriaCoreSetFallbackModelsInput {
  const result = setFallbackModelsSchema.safeParse(input);
  if (!result.success) throw new Error('Invalid Oria Core fallback model input');
  return result.data;
}

function configRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalidConfig(): never {
  // Never include raw config values or validation issues: records can contain credentials.
  throw new Error('Oria Core returned an invalid fallback model config');
}

/** Return fresh public identities only; transport and credential fields stay in the main process. */
export function parseOriaCoreFallbackModelsPayload(payload: unknown): OriaCoreFallbackModel[] {
  if (!configRecord(payload)) invalidConfig();
  const primary = payload.fallback_providers ?? [];
  const legacy = payload.fallback_model ?? [];
  if (!Array.isArray(primary) || primary.length > 3) invalidConfig();
  const legacyRoutes = configRecord(legacy) ? [legacy] : legacy;
  if (!Array.isArray(legacyRoutes) || legacyRoutes.length > 3) invalidConfig();

  const models: OriaCoreFallbackModel[] = [];
  const seen = new Set<string>();
  for (const entry of [...primary, ...legacyRoutes]) {
    const result = route.safeParse(entry);
    if (!result.success) invalidConfig();
    const baseUrl =
      typeof entry.base_url === 'string' ? entry.base_url.trim().replace(/\/+$/, '') : '';
    const key = JSON.stringify([
      result.data.provider.toLowerCase(),
      result.data.model.toLowerCase(),
      baseUrl.toLowerCase(),
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    models.push(result.data);
  }
  if (models.length > 3) invalidConfig();
  return models;
}

/** Replace only fallback routes, preserving unrelated config on a deep clone. */
export function applyOriaCoreFallbackModelSelection(
  record: unknown,
  input: unknown
): Record<string, unknown> {
  const selection = parseOriaCoreSetFallbackModelsInput(input);
  parseOriaCoreFallbackModelsPayload(record);
  let merged: Record<string, unknown>;
  try {
    merged = structuredClone(record) as Record<string, unknown>;
  } catch {
    return invalidConfig();
  }
  merged.fallback_providers = selection.models;
  // PUT deep-merges; omitting/deleting this key would retain the native legacy chain.
  // A list replaces either the legacy dict or list, so explicit [] really disables it.
  if (Object.prototype.hasOwnProperty.call(merged, 'fallback_model')) merged.fallback_model = [];
  return merged;
}

export function createOriaCoreFallbackModelService({
  hubRest,
}: {
  hubRest: OriaCoreHubRestRequest;
}): {
  getFallbackModels(input: OriaCoreGetFallbackModelsInput): Promise<OriaCoreFallbackModel[]>;
  setFallbackModels(input: OriaCoreSetFallbackModelsInput): Promise<void>;
} {
  const pendingWrites = new Map<string | null, Promise<void>>();
  const request = async (
    path: string,
    options: OriaCoreRestRequestOptions,
    operation: 'read' | 'save'
  ): Promise<unknown> => {
    try {
      return await hubRest<unknown>(path, options);
    } catch {
      throw new Error(`Oria Core fallback model ${operation} failed`);
    }
  };

  return {
    async getFallbackModels(input) {
      const selection = parseOriaCoreGetFallbackModelsInput(input);
      // A remounted Profile must observe the save initiated by its previous control.
      await pendingWrites.get(selection.profile);
      const current = await request(
        '/api/config?include_defaults=false',
        { profile: selection.profile ?? undefined },
        'read'
      );
      return parseOriaCoreFallbackModelsPayload(current);
    },
    async setFallbackModels(input) {
      const selection = parseOriaCoreSetFallbackModelsInput(input);
      const save = async () => {
        const scope = { profile: selection.profile ?? undefined };
        const current = await request('/api/config?include_defaults=false', scope, 'read');
        const merged = applyOriaCoreFallbackModelSelection(current, selection);
        const receipt = await request(
          '/api/config',
          {
            method: 'PUT',
            // Oria Core deep-merges PUT into the live config. Sending only our keys
            // preserves main-model/thinking/auxiliary changes made after this GET.
            body: {
              config: { fallback_providers: merged.fallback_providers, fallback_model: [] },
            },
            ...scope,
          },
          'save'
        );
        if (!parseOriaCoreOkReceipt(receipt, 'fallback model save').ok) {
          throw new Error('Oria Core rejected the fallback model save');
        }
      };
      const pending = (pendingWrites.get(selection.profile) ?? Promise.resolve()).then(save);
      // The settled tail prevents a rejected save from blocking later writes.
      const tail = pending.then(
        () => undefined,
        () => undefined
      );
      pendingWrites.set(selection.profile, tail);
      void tail.then(() => {
        if (pendingWrites.get(selection.profile) === tail) pendingWrites.delete(selection.profile);
      });
      await pending;
    },
  };
}
