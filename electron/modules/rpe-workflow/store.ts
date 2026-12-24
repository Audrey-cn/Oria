import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const identifier = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => value.trim().length > 0 && !value.includes('\0'));
const ownerSchema = z
  .object({ key: z.string().uuid(), identity: identifier.nullable(), enabled: z.boolean() })
  .strict();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const linkageSchema = z
  .object({
    ownerKey: z.string().uuid(),
    jobId: identifier,
    operationId: identifier,
    sessionId: identifier,
    reviewSessionId: identifier.optional(),
    workspace: z
      .string()
      .min(1)
      .max(16_384)
      .refine((value) => value.trim().length > 0 && !value.includes('\0')),
    createdAt: z.iso.datetime(),
    experienceProfile: identifier.optional(),
    learnedRun: identifier.optional(),
    sharing: z
      .strictObject({
        revision: digest,
        grant: z.strictObject({ sender: digest, recipient: digest, receipt: digest }).optional(),
      })
      .optional(),
    experienceScope: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    botClaim: z
      .object({
        taskId: identifier,
        ownerKey: z.string().uuid(),
        sessionId: z.string().uuid(),
        operationId: identifier.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
const stateSchema = z
  .object({
    version: z.literal(1),
    owners: z.array(ownerSchema),
    links: z.array(linkageSchema),
    mcpSessions: z
      .array(
        z
          .object({
            ownerKey: z.string().uuid(),
            scope: z.string().regex(/^[a-f0-9]{64}$/),
            sessionId: z.string().uuid(),
          })
          .strict()
      )
      .optional(),
  })
  .strict()
  .superRefine((state, context) => {
    const owners = new Set(state.owners.map((owner) => owner.key));
    const identities = state.owners.flatMap((owner) =>
      owner.identity === null ? [] : [owner.identity]
    );
    const byId = new Map(state.links.map((link) => [link.operationId, link]));
    const claimSessions = new Set<string>();
    const identitiesByKey = new Map(state.owners.map((owner) => [owner.key, owner.identity]));
    const sessions = state.mcpSessions ?? [];
    const bySession = new Map(sessions.map((item) => [item.sessionId, item]));
    const invalidMcp =
      bySession.size !== sessions.length ||
      new Set(sessions.map((item) => item.ownerKey + item.scope)).size !== sessions.length ||
      sessions.some(({ ownerKey }) => {
        const identity = identitiesByKey.get(ownerKey);
        return !identity || identity.startsWith('bot-task:');
      }) ||
      state.links.some(
        (link) =>
          link.reviewSessionId !== undefined &&
          bySession.get(link.sessionId)?.ownerKey !== link.ownerKey
      );
    const invalidClaim = state.links.some((link) => {
      const claim = link.botClaim;
      if (!claim) return false;
      if (
        claimSessions.has(claim.sessionId) ||
        claim.sessionId === link.sessionId ||
        !identitiesByKey.get(link.ownerKey)?.startsWith('bot-task:') ||
        identitiesByKey.get(claim.ownerKey) !== 'main'
      )
        return true;
      claimSessions.add(claim.sessionId);
      if (!claim.operationId) return false;
      const target = byId.get(claim.operationId);
      return (
        !target ||
        target.ownerKey !== claim.ownerKey ||
        target.sessionId !== claim.sessionId ||
        target.workspace !== link.workspace
      );
    });
    if (
      invalidClaim ||
      invalidMcp ||
      owners.size !== state.owners.length ||
      new Set(identities).size !== identities.length ||
      new Set(state.links.map((link) => link.operationId)).size !== state.links.length ||
      new Set(state.links.map((link) => link.jobId)).size !== state.links.length ||
      state.links.some((link) => !owners.has(link.ownerKey))
    ) {
      context.addIssue({ code: 'custom', message: 'Invalid RPE parent references' });
    }
  });

/** This file never contains proposals, approval receipts, runs, or cached Host facts. */
export type RpeWorkflowState = z.infer<typeof stateSchema>;
export type RpeMcpReservation = NonNullable<RpeWorkflowState['mcpSessions']>[number];
export type RpeDurableLinkage = RpeWorkflowState['links'][number];

export function createRpeWorkflowStore(statePath: string, previous?: string) {
  let warning: string | undefined;
  function load(): RpeWorkflowState {
    try {
      return stateSchema.parse(
        JSON.parse(readFileSync(previous && !existsSync(statePath) ? previous : statePath, 'utf8'))
      );
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        warning =
          'RPE linkage state could not be recovered. Opt-in is disabled and no parent links were restored. Explicitly enable to create a new index; RPE Host data is unchanged.';
      }
      return { version: 1, owners: [], links: [] };
    }
  }

  function save(state: RpeWorkflowState): void {
    const contents = JSON.stringify(stateSchema.parse(state), null, 2) + '\n';
    mkdirSync(path.dirname(statePath), { recursive: true });
    const temporary = `${statePath}.${randomUUID()}.tmp`;
    let descriptor: number | undefined;
    try {
      descriptor = openSync(temporary, 'wx', 0o600);
      writeFileSync(descriptor, contents, 'utf8');
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      renameSync(temporary, statePath);
      warning = undefined;
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
      rmSync(temporary, { force: true });
    }
  }

  return {
    load,
    save,
    get warning() {
      return warning;
    },
  };
}
