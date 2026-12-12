import { z } from 'zod';

export const ORIA_CORE_AUXILIARY_MODEL_TASKS = [
  'vision',
  'web_extract',
  'compression',
  'skills_hub',
  'approval',
  'mcp',
  'title_generation',
  'triage_specifier',
  'kanban_decomposer',
  'profile_describer',
  'curator',
] as const;

const identity = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => value.trim() === value && !/\p{Cc}/u.test(value));

export const setAuxiliaryModelSchema = z
  .object({
    profile: z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
      .nullable(),
    task: z.enum(ORIA_CORE_AUXILIARY_MODEL_TASKS),
    provider: identity
      .max(256)
      .refine((value) => value.toLowerCase() !== 'auto')
      .nullable(),
    model: identity.nullable(),
  })
  .strict()
  .refine((value) => (value.provider === null) === (value.model === null));

export interface OriaCoreSetAuxiliaryModelInput {
  profile: string | null;
  task: string;
  provider: string | null;
  model: string | null;
}

export function parseOriaCoreSetAuxiliaryModelInput(input: unknown) {
  const result = setAuxiliaryModelSchema.safeParse(input);
  if (!result.success) throw new Error('Invalid Oria Core auxiliary model input');
  return result.data;
}

function configRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Merge only the allowlisted route, retaining task policy and unrelated config. */
export function applyOriaCoreAuxiliaryModelSelection(record: unknown, input: unknown) {
  const selection = parseOriaCoreSetAuxiliaryModelInput(input);
  if (!configRecord(record)) throw new Error('Oria Core auxiliary config base record is invalid');
  const merged = structuredClone(record);
  const auxiliary = merged.auxiliary ?? {};
  if (!configRecord(auxiliary)) throw new Error('Oria Core auxiliary config section is invalid');
  const task = auxiliary[selection.task] ?? {};
  if (!configRecord(task)) throw new Error('Oria Core auxiliary model task config is invalid');
  // PUT /api/config deep-merges. Explicit empty values clear stale endpoints,
  // credentials and wire modes; omitting those keys would retain the old route.
  auxiliary[selection.task] = {
    ...task,
    provider: selection.provider ?? 'auto',
    model: selection.model ?? '',
    base_url: '',
    api_key: '',
    api_mode: '',
    key_env: '',
    api_key_env: '',
  };
  merged.auxiliary = auxiliary;
  return merged;
}
