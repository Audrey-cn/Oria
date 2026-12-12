import { z } from 'zod';

const envVar = z.string().regex(/^[A-Z][A-Z0-9_]{0,127}$/);
const profileName = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value === value.trim() && value !== '*' && !value.includes('\0'));
const projectPath = z
  .string()
  .max(16_384)
  .refine((value) => value.trim().length > 0 && !value.includes('\0'))
  .nullish();
const scope = z.enum(['session', 'project', 'global']);
const autoTrustAllBots = z.boolean().optional();
export const contextSchema = z.strictObject({ profile: profileName.nullish(), projectPath });
export const lookupSchema = contextSchema.extend({ envVar });
export const targetSchema = z.strictObject({
  envVar,
  scope: scope.optional(),
  projectPath,
  expectedUpdatedAt: z.iso.datetime().optional(),
});
export const authorizeSchema = targetSchema.extend({
  profile: profileName.nullable(),
  autoTrustAllBots,
});
export const storeSchema = lookupSchema.extend({
  value: z
    .string()
    .min(1)
    .max(65_536)
    .refine((value) => !value.includes('\0')),
  scope,
  autoTrustAllBots,
});

const storedEntry = z
  .strictObject({
    summary: z.strictObject({
      envVar,
      scope: z.enum(['project', 'global']),
      projectPath,
      maskedHint: z.string().regex(/^••••[\s\S]{4}$/u),
      trustedBots: z.array(z.union([profileName, z.literal('*')])),
      autoTrustAllBots: z.boolean(),
      updatedAt: z.iso.datetime(),
    }),
    encryptedValue: z.base64().min(1),
  })
  .refine(
    ({ summary }) =>
      (summary.scope === 'project') === Boolean(summary.projectPath) &&
      (!summary.autoTrustAllBots || summary.scope === 'global') &&
      summary.autoTrustAllBots === summary.trustedBots.includes('*')
  );
export const diskSchema = z.strictObject({ version: z.literal(1), entries: z.array(storedEntry) });

export function validate<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new Error('Invalid vault request.');
  return result.data;
}
