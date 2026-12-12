import { z } from 'zod';
import { localCliEngines } from './cli-routing';
import type { CliRoutingTarget } from '../../src/types/electron-api-features';

export const RSI_OUTCOME_LIMIT = 500;
export const RSI_SKILL_PROPOSAL_SESSION_ID = 'rsi';
export const rsiProposalIdSchema = z.string().regex(/^rsi-[a-f0-9]{32}$/);
export const routineHashSchema = z.string().regex(/^[a-f0-9]{32}$/);

export const rsiSlotSchema = z.enum(['architecture', 'frontend', 'coding', 'docs', 'fast_utility']);
// Only route identifiers belong here. Exclude endpoint URLs, emails and free-form labels.
const cliRoute = `cli:(?:${localCliEngines.join('|')})`;
const apiRoute = 'api:[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(?:(?:/|:)[A-Za-z0-9_.-]+)*';
const routeId = new RegExp(`^(?:oria-default|${cliRoute}(?::${apiRoute})?|${apiRoute})$`);
export const rsiTargetSchema = z.custom<CliRoutingTarget>(
  (value) =>
    typeof value === 'string' && value.length <= 512 && !/\s/.test(value) && routeId.test(value)
);

export const routingFitnessSchema = z.object({
  slot: rsiSlotSchema,
  target: rsiTargetSchema,
  samples: z.int().positive(),
  successRate: z.number().min(0).max(1),
  retryRate: z.number().min(0).max(1),
  regenerationRate: z.number().min(0).max(1),
  medianLatencyMs: z.number().nonnegative(),
});

export const rsiProposalFields = {
  id: rsiProposalIdSchema,
  rationale: z.string().min(1),
  status: z.enum(['pending', 'accepted', 'dismissed']),
};

const archiveFields = {
  id: z.uuid(),
  parentId: z.uuid().optional(),
  proposalId: rsiProposalIdSchema,
  samples: z.int().positive().max(RSI_OUTCOME_LIMIT),
  timestamp: z.iso.datetime({ offset: true }),
};

export const rsiReviewArchiveEntrySchema = z.object({
  ...archiveFields,
  action: z.enum(['accept', 'rollback']),
});
export const rsiArchiveEntrySchema = z.union([
  rsiReviewArchiveEntrySchema,
  z.object({ ...archiveFields, result: z.enum(['improved', 'unchanged', 'regressed']) }),
]);
export type RsiArchiveEntry = z.infer<typeof rsiArchiveEntrySchema>;

export const routingTuneProposalSchema = z.object({
  ...rsiProposalFields,
  kind: z.literal('routing-tune'),
  slot: rsiSlotSchema,
  currentTarget: rsiTargetSchema,
  recommendedTarget: rsiTargetSchema,
  previousTarget: rsiTargetSchema.optional(),
  evidence: z.object({ current: routingFitnessSchema, recommended: routingFitnessSchema }),
  verifierGate: z.literal('empirical-routing-metrics'),
});

export type RoutingFitness = z.infer<typeof routingFitnessSchema>;
export type RoutingTuneProposal = z.infer<typeof routingTuneProposalSchema>;

export const rpeToolCategorySchema = z.enum([
  'spreadsheet',
  'document',
  'file',
  'shell',
  'test',
  'other',
]);
export const rpeFailureKindSchema = z.enum([
  'missing-input',
  'conflict',
  'unsupported',
  'verification-failed',
  'interrupted',
]);
export const rpeWorkflowRuleProposalSchema = z.object({
  ...rsiProposalFields,
  kind: z.literal('workflow-rule'),
  evidence: z.object({
    toolCategory: z.union([rpeToolCategorySchema, z.literal('multiple')]),
    failureKind: rpeFailureKindSchema,
    scope: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    capability: z.string().max(96).optional(),
    samples: z.int().positive().max(RSI_OUTCOME_LIMIT),
    occurrences: z.int().min(3).max(RSI_OUTCOME_LIMIT),
  }),
  verifierGate: z.literal('workflow-review'),
});

export const routineTuneProposalSchema = z.object({
  ...rsiProposalFields,
  kind: z.literal('routine-tune'),
  routineId: routineHashSchema,
  recommendation: z.enum(['review-cadence', 'review-failures']),
  evidence: z.object({
    samples: z.int().min(5).max(RSI_OUTCOME_LIMIT),
    adoptionRate: z.number().min(0).max(1),
    failureRate: z.number().min(0).max(1),
  }),
  verifierGate: z.literal('routine-review'),
});

export const memoryIndexSummarySchema = z.object({
  noteCount: z.int().nonnegative(),
  tokenEstimate: z.int().nonnegative(),
});
const patternEvidenceSchema = z.object({
  samples: z.int().positive(),
  occurrences: z.int().positive(),
  memoryIndexSummary: memoryIndexSummarySchema,
});
const reuseEvidence = {
  scope: z.string().regex(/^[a-f0-9]{64}$/),
  series: z.string().regex(/^[a-f0-9]{64}$/),
  samples: z.int().min(3).max(RSI_OUTCOME_LIMIT),
  occurrences: z.int().min(3).max(RSI_OUTCOME_LIMIT),
};
export const jsonStyleSchema = z.enum(['pretty', 'minify']);
export const rpeColumnSchema = z.string().regex(/^[\p{L}_][\p{L}\p{N}_.-]{0,39}$/u);
export const rpeReuseProposalSchema = z.object({
  ...rsiProposalFields,
  kind: z.literal('workflow-rule'),
  verifierGate: z.literal('workflow-review'),
  evidence: z.union([
    z.strictObject({
      ...reuseEvidence,
      keys: z.array(z.string().max(40)).min(1).max(4),
      keep: z.enum(['first', 'last']),
    }),
    z.strictObject({ ...reuseEvidence, style: jsonStyleSchema }),
    z.strictObject({ ...reuseEvidence, column: rpeColumnSchema, operator: z.literal('equals') }),
  ]),
});
export const rsiWorkflowRuleProposalSchema = z.union([
  z.object({
    ...rsiProposalFields,
    kind: z.literal('workflow-rule'),
    slot: rsiSlotSchema,
    evidence: patternEvidenceSchema,
    verifierGate: z.literal('workflow-review'),
  }),
  rpeWorkflowRuleProposalSchema,
  rpeReuseProposalSchema,
]);
export const rsiSkillPatchProposalSchema = z.object({
  ...rsiProposalFields,
  slot: rsiSlotSchema,
  kind: z.literal('skill-patch'),
  target: rsiTargetSchema,
  evidence: patternEvidenceSchema,
  verifierGate: z.literal('skill-review'),
});
export const rsiProposalSchema = z.union([
  routingTuneProposalSchema,
  rsiWorkflowRuleProposalSchema,
  routineTuneProposalSchema,
  rsiSkillPatchProposalSchema,
]);

export type RsiProposal = z.infer<typeof rsiProposalSchema>;
export type RsiMemoryIndexSummary = z.infer<typeof memoryIndexSummarySchema>;
