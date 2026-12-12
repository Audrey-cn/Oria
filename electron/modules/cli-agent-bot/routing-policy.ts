import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type {
  CliAgentEngine,
  CliEngineConfig,
  CliRoutingPolicy,
  CliRoutingSlot,
  CliRoutingSlotConfig,
  CliRoutingTarget,
} from '../../../src/types/electron-api-features';
import { expandBinaryPath } from './discovery';

import {
  localCliEngines,
  parseApiRoutingTarget,
  routingSlots,
  selectionFromRoutingTarget,
  selectionToRoutingTarget,
} from '../../shared/cli-routing';

export { isModelCompatibleWithCliEngine } from '../../shared/cli-routing';
export const engineSchema = z.enum(localCliEngines);
const slotSchema = z.enum(routingSlots);
export type CliTaskRoute = CliRoutingSlotConfig;
const hasControlChar = (value: string) => /\p{Cc}/u.test(value);
export const routingModelSchema = z.union([
  z.literal('default'),
  z.custom<Extract<CliRoutingTarget, `api:${string}`>>(
    (value) => typeof value === 'string' && !!parseApiRoutingTarget(value)
  ),
]);
const selectionSchema = z.object({
  engine: z.enum(['oria-core', ...localCliEngines]),
  model: routingModelSchema,
});
const targetSchema = z.custom<CliRoutingTarget>((value) => {
  if (typeof value !== 'string') return false;
  return selectionToRoutingTarget(selectionFromRoutingTarget(value as CliRoutingTarget)) === value;
});
const fallbackSchema = z.union([
  selectionSchema,
  targetSchema.transform(selectionFromRoutingTarget),
]);
const authMode = z.enum(['local-native', 'oria-inject']);
const id = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine((value) => !hasControlChar(value) && !/\s/.test(value));
export const binaryPathSchema = z
  .string()
  .trim()
  .max(4096)
  .refine((value) => !value || expandBinaryPath(value) !== undefined);

const envSchema = z.record(
  z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  z
    .string()
    .max(32768)
    .refine((value) => !value.includes('\0'))
);
const engineConfigSchema = z.object({
  authMode,
  customBinaryPath: binaryPathSchema.optional(),
  injectedProviderId: id.optional(),
  injectedModelId: id.optional(),
  extraEnv: envSchema.optional(),
});
const routeSchema = z.union([
  selectionSchema.extend({ fallback: fallbackSchema.optional() }),
  z
    .object({ target: targetSchema, fallback: fallbackSchema.optional() })
    .transform(({ target, fallback }) => ({
      ...selectionFromRoutingTarget(target),
      ...(fallback ? { fallback } : {}),
    })),
]);
const policySchema = z.object({
  routingEnabled: z.boolean().optional(),
  engines: z.partialRecord(engineSchema, engineConfigSchema),
  slots: z.partialRecord(slotSchema, routeSchema),
});

const REDACTED = '[redacted]';
function isSecret(key: string, value: string): boolean {
  return (
    /key|token|secret|pass(?:word|wd|phrase)?|auth|credential|cookie|private/i.test(key) ||
    /(?:[a-z]+:\/\/[^/\s]+:[^/\s]+@|\b(?:Bearer\s+|sk-|gh[pousr]_|github_pat_|xox[baprs]-)|-----BEGIN .*PRIVATE KEY-----)/i.test(
      value
    )
  );
}

function publicPolicy(policy: CliRoutingPolicy): CliRoutingPolicy {
  for (const engine of Object.values(policy.engines)) {
    for (const [key, value] of Object.entries(engine.extraEnv ?? {})) {
      if (isSecret(key, value)) engine.extraEnv![key] = REDACTED;
    }
  }
  return policy;
}

function normalizePolicy(input: unknown): CliRoutingPolicy {
  const policy = z
    .object({
      engines: z
        .partialRecord(
          engineSchema,
          z
            .object({
              authMode: authMode.catch('local-native').default('local-native'),
              customBinaryPath: binaryPathSchema.optional().catch(undefined),
              injectedProviderId: id.optional().catch(undefined),
              injectedModelId: id.optional().catch(undefined),
              extraEnv: envSchema.optional().catch(undefined),
            })
            .optional()
            .catch(undefined)
        )
        .catch({})
        .default({}),
      slots: z
        .partialRecord(
          slotSchema,
          z
            .object({
              engine: selectionSchema.shape.engine.optional().catch(undefined),
              model: routingModelSchema.optional().catch(undefined),
              target: targetSchema.optional().catch(undefined),
              fallback: fallbackSchema.optional().catch(undefined),
            })
            .optional()
            .catch(undefined)
        )
        .catch({})
        .default({}),
    })
    .safeParse(input);
  const { engines, slots } = policy.success ? policy.data : { engines: {}, slots: {} };
  const engineConfig = (engine: CliAgentEngine): CliEngineConfig =>
    engines[engine] ?? { authMode: 'local-native' };
  const route = (slot: CliRoutingSlot): CliRoutingSlotConfig => {
    const saved = slots[slot];
    const selection = saved?.engine
      ? { engine: saved.engine, model: saved.model ?? 'default' }
      : selectionFromRoutingTarget(saved?.target ?? 'oria-default');
    return { ...selection, ...(saved?.fallback ? { fallback: saved.fallback } : {}) };
  };
  return {
    routingEnabled: true,
    engines: {
      'codex-cli': engineConfig('codex-cli'),
      'claude-code': engineConfig('claude-code'),
      'antigravity-cli': engineConfig('antigravity-cli'),
      'grok-cli': engineConfig('grok-cli'),
    },
    slots: {
      architecture: route('architecture'),
      frontend: route('frontend'),
      coding: route('coding'),
      docs: route('docs'),
      fast_utility: route('fast_utility'),
    },
  };
}

export class RoutingPolicyStore {
  private readonly path: string;

  constructor(private readonly userData: string) {
    this.path = join(userData, 'routing-policy.json');
  }

  private read(): CliRoutingPolicy {
    try {
      return normalizePolicy(JSON.parse(readFileSync(this.path, 'utf8')));
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') {
        return normalizePolicy(undefined);
      }
      throw error;
    }
  }

  get(): CliRoutingPolicy {
    return publicPolicy(this.read());
  }

  engine(engine: CliAgentEngine): CliEngineConfig {
    return this.read().engines[engine];
  }

  resolveTaskRoute(slot: CliRoutingSlot): CliTaskRoute {
    return this.read().slots[slot];
  }

  replaceSlotTarget(
    slot: CliRoutingSlot,
    expected: CliRoutingTarget,
    target: CliRoutingTarget,
    expectedEnabled: boolean
  ): void {
    const policy = this.read();
    if (
      policy.routingEnabled !== expectedEnabled ||
      selectionToRoutingTarget(policy.slots[slot]) !== expected
    ) {
      throw new Error('Routing policy changed during review.');
    }
    policy.slots[slot] = { ...policy.slots[slot], ...selectionFromRoutingTarget(target) };
    this.save(policy);
  }

  save(input: unknown): CliRoutingPolicy {
    const parsed = policySchema.safeParse(input);
    if (!parsed.success) throw new Error('Invalid routing policy.');
    const previous = this.read();
    const policy = normalizePolicy({
      ...parsed.data,
      engines: { ...previous.engines, ...parsed.data.engines },
      slots: { ...previous.slots, ...parsed.data.slots },
    });
    for (const engine of engineSchema.options) {
      const config = policy.engines[engine];
      if (!config.customBinaryPath) delete config.customBinaryPath;
      if (!config.extraEnv) continue;
      for (const [key, value] of Object.entries(config.extraEnv)) {
        if (value !== REDACTED) continue;
        const stored = previous.engines[engine].extraEnv?.[key];
        if (stored !== undefined && isSecret(key, stored)) config.extraEnv[key] = stored;
        else delete config.extraEnv[key];
      }
    }
    mkdirSync(this.userData, { recursive: true });
    const temp = `${this.path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, `${JSON.stringify(policy, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
      renameSync(temp, this.path);
    } finally {
      rmSync(temp, { force: true });
    }
    return publicPolicy(policy);
  }
}
