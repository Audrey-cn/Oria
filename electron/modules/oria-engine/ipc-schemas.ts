import type { IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { onboardingChannels } from './messaging-onboarding-contract';

import { oriaCoreChatConfigPatchSchema } from './chat-config';
import { oriaCoreWorkspaceConfigPatchSchema } from './workspace-config';
import { oriaCoreSafetyConfigPatchSchema } from './safety-config';
import { oriaCoreMemoryConfigPatchSchema } from './memory-config';
import { oriaCoreAdvancedConfigPatchSchema } from './advanced-config';
export { setAuxiliaryModelSchema } from './auxiliary-model-config';
import { windowRegistryService } from '../window-registry';

export const sessionIdSchema = z.string().trim().min(1).max(256);
export const historyTimelineInput = z
  .object({ sessionId: sessionIdSchema, afterRowId: z.number().int().nonnegative() })
  .strict();
export const anchoredHistoryInput = z
  .object({ sessionId: sessionIdSchema, rowId: z.number().int().positive() })
  .strict();
export const uniqueSessionIdsSchema = z
  .array(sessionIdSchema)
  .min(1)
  .max(500)
  .superRefine((ids, ctx) => {
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: 'custom', message: 'session ids must be unique' });
    }
  });
export const semanticSearchSchema = z
  .object({ query: z.string().trim().min(1).max(1_000), sessionIds: uniqueSessionIdsSchema })
  .strict();
export const textSchema = z.string().min(1).max(1_000_000);
export const requestIdSchema = z.string().trim().min(1).max(256);
export const createSessionOptionsSchema = z.object({
  title: z.string().trim().min(1).max(500).optional(),
  profile: z.string().trim().min(1).max(256).optional(),
  model: z.string().trim().min(1).max(512).optional(),
  provider: z.string().trim().min(1).max(256).optional(),
  reasoningEffort: z
    .enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
    .optional(),
  fast: z.boolean().optional(),
  workbenchStyle: z.boolean().optional(),
  skillCreationMode: z.enum(['auto', 'curated']).optional(),
  skills: z.array(z.string().trim().min(1).max(256)).min(1).max(128).optional(),
});
export const createSessionSchema = z.discriminatedUnion('workspaceKind', [
  createSessionOptionsSchema
    .extend({
      workspaceKind: z.literal('project'),
      projectId: z.string().trim().min(1).max(256),
      cwd: z.string().min(1).max(16_384),
    })
    .strict(),
  createSessionOptionsSchema.extend({ workspaceKind: z.literal('projectless') }).strict(),
]);
export const attachmentIdSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);
export const promptSubmitSchema = z
  .object({
    sessionId: sessionIdSchema,
    text: textSchema,
    submissionId: z.string().uuid().optional(),
    attachmentIds: z.array(attachmentIdSchema).max(10).optional(),
    workbenchContext: z.literal(true).optional(),
    engineeringStrictMode: z.literal(true).optional(),
  })
  .strict();
export const resolveUnknownPromptSchema = z
  .object({
    sessionId: sessionIdSchema,
    submissionId: z.string().uuid(),
    admissionId: z.string().regex(/^[a-zA-Z0-9_.:-]{1,256}$/),
  })
  .strict();
export const promptReceiptSchema = promptSubmitSchema.pick({ sessionId: true, submissionId: true });
export const sessionTextSchema = z
  .object({ sessionId: sessionIdSchema, text: textSchema })
  .strict();
export const goalSessionSchema = z.object({ sessionId: sessionIdSchema }).strict();
export const goalSetSchema = z
  .object({
    sessionId: sessionIdSchema,
    objective: z
      .string()
      .trim()
      .min(1)
      .max(4_000)
      .refine((value) => value.length > 0),
  })
  .strict();
export const permissionModeIdSchema = z.enum(['default', 'accept_edits', 'dont_ask']);
export const permissionModeSetSchema = z
  .object({
    sessionId: sessionIdSchema,
    modeId: permissionModeIdSchema,
    executionPolicy: z.enum(['strict', 'balanced', 'trusted', 'full-auto']).optional(),
    botSubmissionId: z.string().uuid().optional(),
    botLease: z
      .discriminatedUnion('mode', [
        z.object({ mode: z.literal('ttl'), expiresAt: z.number().int().positive() }).strict(),
        z
          .object({ mode: z.literal('until-task-end'), grantedAt: z.number().int().positive() })
          .strict(),
      ])
      .optional(),
  })
  .strict();
export const turnQueueTextSchema = z
  .string()
  .min(1)
  .max(1_000_000)
  .refine((value) => value.trim().length > 0);
export const turnQueueKeySchema = z.string().trim().min(1).max(256);
export const turnQueueRevisionSchema = z.number().int().nonnegative();
export const turnQueueSessionSchema = z.object({ sessionId: sessionIdSchema }).strict();
export const turnQueueRevisionInputSchema = z
  .object({ sessionId: sessionIdSchema, expectedRevision: turnQueueRevisionSchema })
  .strict();
export const turnQueueEnqueueSchema = turnQueueRevisionInputSchema
  .extend({
    text: turnQueueTextSchema,
    idempotencyKey: turnQueueKeySchema,
    dispatchWhenIdle: z.boolean().optional(),
    engineeringStrictMode: z.literal(true).optional(),
  })
  .strict();
export const turnQueueItemSchema = turnQueueRevisionInputSchema
  .extend({ queueItemId: turnQueueKeySchema })
  .strict();
export const turnQueueEditSchema = turnQueueItemSchema
  .extend({ text: turnQueueTextSchema })
  .strict();
export const turnQueueMoveSchema = turnQueueItemSchema
  .extend({ direction: z.enum(['up', 'down']) })
  .strict();
export const previewTargetSchema = z
  .object({
    sessionId: sessionIdSchema,
    target: z.string().min(1).max(16_384),
    preferBrowser: z.boolean().optional(),
  })
  .strict();
export const workspaceFileSchema = z
  .object({ sessionId: sessionIdSchema, filePath: z.string().min(1).max(4_096) })
  .strict();
export const listSessionsSchema = z
  .object({
    archived: z.enum(['exclude', 'only', 'include']).optional(),
    profile: z.string().trim().min(1).max(256).nullable().optional(),
  })
  .strict();
export const nullableProfileSchema = z.string().trim().min(1).max(256).nullable();
const groupIdentifierSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const groupRoomShape = {
  profile: nullableProfileSchema.optional(),
  room_id: groupIdentifierSchema,
};
const groupNameSchema = z.string().trim().min(1).max(200);
const groupJsonObjectSchema = z.record(z.string(), z.json());
export const groupCapabilitiesSchema = z.undefined();
export const groupListSchema = z
  .object({
    profile: nullableProfileSchema.optional(),
    include_disbanded: z.boolean().optional(),
    limit: z.number().int().min(1).max(500).optional(),
    offset: z.number().int().nonnegative().optional(),
  })
  .strict();
export const groupMemberInputSchema = z
  .object({
    member_id: groupIdentifierSchema,
    profile: groupIdentifierSchema,
    handle: groupIdentifierSchema,
    display_name: z.string().trim().max(200).optional(),
    target: groupJsonObjectSchema.nullable().optional(),
  })
  .strict();
export const groupCreateSchema = z
  .object({
    ...groupRoomShape,
    name: groupNameSchema,
    members: z.array(groupMemberInputSchema).min(2).max(6),
  })
  .strict();
export const groupStateSchema = z
  .object({ ...groupRoomShape, include_disbanded: z.boolean().optional() })
  .strict();
export const groupLogSchema = groupStateSchema
  .extend({
    since_seq: z.number().int().nonnegative().optional(),
    limit: z.number().int().min(1).max(500).optional(),
  })
  .strict();
export const groupRenameSchema = z
  .object({ ...groupRoomShape, event_id: groupIdentifierSchema, name: groupNameSchema })
  .strict();
export const groupContextSchema = z
  .object({
    ...groupRoomShape,
    event_id: groupIdentifierSchema,
    purpose: z.string(),
    notes: z.string(),
    routing: z.enum(['everyone', 'lead']).nullable().optional(),
    lead_member_id: z.string().nullable().optional(),
  })
  .strict();
export const groupCancelSchema = z
  .object({ ...groupRoomShape, cancel_id: z.string().nullable().optional() })
  .strict();
export const groupAttachmentIdSchema = z.string().regex(/^att_[a-f0-9]{32}$/);
const groupAttachmentKindSchema = z.enum(['image', 'pdf', 'file']);
export const groupAttachmentManifestEntrySchema = z
  .object({
    attachment_id: groupAttachmentIdSchema,
    kind: groupAttachmentKindSchema,
    name: z.string().min(1).max(255),
    size: z.number().int().positive(),
    mime: z.string().min(1).max(127),
  })
  .strict();
export const groupMessagePayloadSchema = z
  .object({
    text: z.string(),
    thread_id: groupIdentifierSchema,
    attachments: z.array(groupAttachmentManifestEntrySchema).max(8).optional(),
  })
  .strict();
export const groupSendSchema = z
  .object({
    ...groupRoomShape,
    event_id: groupIdentifierSchema,
    payload: groupMessagePayloadSchema,
  })
  .strict();
export const groupTaskSchema = z
  .object({
    ...groupRoomShape,
    // Preparation retries carry a display list here, so this is not a roster identifier.
    member_id: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0),
    task_id: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0),
    execution_generation: z.number().int().positive(),
  })
  .strict();
export const groupApproveSchema = groupTaskSchema
  .extend({ choice: z.enum(['once', 'deny']), request_id: z.string().min(1) })
  .strict();
export const groupAttachmentUploadSchema = z
  .object({
    ...groupRoomShape,
    upload_id: groupIdentifierSchema,
    kind: groupAttachmentKindSchema,
    name: z.string().min(1).max(255),
    mime: z.string().min(1).max(127),
    data_base64: z.string().min(1).max(20_000_000),
  })
  .strict();
export const groupAttachmentDownloadSchema = z
  .object({
    ...groupRoomShape,
    event_id: groupIdentifierSchema,
    attachment_id: groupAttachmentIdSchema,
  })
  .strict();
export const modelIdentityPartSchema = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => value.trim().length > 0);
export const modelProviderSchema = modelIdentityPartSchema.max(256);
export const modelProfileSchema = modelProviderSchema.nullable();
export const modelSessionIdSchema = modelProviderSchema;
export const modelAttemptIdSchema = modelProviderSchema;
export const modelRevisionSchema = z
  .string()
  .min(1)
  .max(1_024)
  .refine((value) => value.trim().length > 0);
export const uniqueModelIdentitiesSchema = z
  .array(modelIdentityPartSchema)
  .max(500)
  .superRefine((values, ctx) => {
    if (new Set(values).size !== values.length) {
      ctx.addIssue({ code: 'custom', message: 'model identities must be unique' });
    }
  });
export const uniqueModelProvidersSchema = z
  .array(modelProviderSchema)
  .max(500)
  .superRefine((values, ctx) => {
    if (new Set(values).size !== values.length) {
      ctx.addIssue({ code: 'custom', message: 'model providers must be unique' });
    }
  });
export const modelBaseUrlSchema = z
  .string()
  .min(1)
  .max(16_384)
  .superRefine((value, ctx) => {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      ctx.addIssue({ code: 'custom', message: 'invalid model provider URL' });
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      ctx.addIssue({ code: 'custom', message: 'model provider URL must use HTTP or HTTPS' });
    }
    if (parsed.username || parsed.password) {
      ctx.addIssue({ code: 'custom', message: 'model provider URL must not contain credentials' });
    }
  });
export const listModelOptionsSchema = z
  .object({
    profile: modelProfileSchema,
    sessionId: modelSessionIdSchema.optional(),
    includeUnconfigured: z.boolean().optional(),
    refresh: z.boolean().optional(),
    explicitOnly: z.boolean().optional(),
  })
  .strict();
export const listAdvancedModelSettingsSchema = z
  .object({
    profile: modelProfileSchema,
  })
  .strict();
export const setModelSchema = z
  .object({
    profile: modelProfileSchema,
    sessionId: modelSessionIdSchema.optional(),
    scope: z.enum(['profile', 'session', 'once']),
    provider: modelProviderSchema,
    model: modelIdentityPartSchema,
    confirmExpensiveModel: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.scope === 'profile' && value.sessionId !== undefined) {
      ctx.addIssue({ code: 'custom', message: 'Profile scope must not include a session' });
    }
    if (value.scope !== 'profile' && value.sessionId === undefined) {
      ctx.addIssue({ code: 'custom', message: 'session and once scopes require a session' });
    }
  });
export const setSessionModelCapabilitySchema = z.discriminatedUnion('capability', [
  z
    .object({
      profile: modelProfileSchema,
      sessionId: modelSessionIdSchema,
      capability: z.literal('fast'),
      value: z.boolean(),
    })
    .strict(),
  z
    .object({
      profile: modelProfileSchema,
      sessionId: modelSessionIdSchema,
      capability: z.literal('reasoning'),
      value: z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']),
    })
    .strict(),
]);
export const saveModelProviderKeySchema = z
  .object({
    profile: modelProfileSchema,
    provider: modelProviderSchema,
    apiKey: z.string().min(1).max(100_000),
  })
  .strict();
export const disconnectModelProviderSchema = z
  .object({ profile: modelProfileSchema, provider: modelProviderSchema })
  .strict();
export const startModelProviderAuthSchema = z
  .object({ profile: modelProfileSchema, provider: modelProviderSchema })
  .strict();
export const getModelProviderAuthStatusSchema = z
  .object({
    profile: modelProfileSchema,
    provider: modelProviderSchema,
    attemptId: modelAttemptIdSchema,
  })
  .strict();
export const completeModelProviderAuthSchema = z
  .object({
    profile: modelProfileSchema,
    provider: modelProviderSchema,
    attemptId: modelAttemptIdSchema,
    authorizationCode: z.string().min(1).max(100_000),
  })
  .strict();
export const cancelModelProviderAuthSchema = z
  .object({
    profile: modelProfileSchema,
    provider: modelProviderSchema,
    attemptId: modelAttemptIdSchema,
  })
  .strict();
export const testModelProviderSchema = z
  .object({ profile: modelProfileSchema, provider: modelProviderSchema })
  .strict();
export const customModelProviderShape = {
  profile: modelProfileSchema,
  provider: modelProviderSchema.optional(),
  name: z
    .string()
    .min(1)
    .max(500)
    .refine((value) => value.trim().length > 0),
  baseUrl: modelBaseUrlSchema,
  apiMode: z.enum(['chat_completions', 'anthropic_messages', 'codex_responses']),
  defaultModel: modelIdentityPartSchema,
  models: uniqueModelIdentitiesSchema,
  discovery: z.boolean(),
};
export const testCustomModelProviderSchema = z
  .object({
    ...customModelProviderShape,
    preview: z
      .object({ auto: z.boolean(), apiKey: z.string().min(1).max(16384).optional() })
      .strict()
      .optional(),
  })
  .strict();
export const upsertCustomModelProviderSchema = z.object(customModelProviderShape).strict();
export const preflightDeleteCustomModelProviderSchema = z
  .object({ profile: modelProfileSchema, provider: modelProviderSchema })
  .strict();
export const deleteCustomModelProviderSchema = z
  .object({
    profile: modelProfileSchema,
    provider: modelProviderSchema,
    revision: modelRevisionSchema,
    confirm: z.boolean(),
  })
  .strict();
export const preflightCopyProfileModelsSchema = z
  .object({
    sourceProfile: modelProfileSchema,
    targetProfile: modelProfileSchema,
    providers: uniqueModelProvidersSchema,
  })
  .strict();
export const copyProfileModelsSchema = z
  .object({
    sourceProfile: modelProfileSchema,
    targetProfile: modelProfileSchema,
    providers: uniqueModelProvidersSchema,
  })
  .strict();
export const repairSessionModelIdentitySchema = z
  .object({
    profile: modelProfileSchema,
    sessionId: modelSessionIdSchema,
    provider: modelProviderSchema,
  })
  .strict();
export const projectRefSchema = z
  .object({
    id: z.string().trim().min(1).max(16_384),
    path: z.string().trim().min(1).max(16_384),
    profile: nullableProfileSchema,
    isAuto: z.boolean(),
  })
  .strict();
export const sessionWorkspaceTargetSchema = z.discriminatedUnion('workspaceKind', [
  z.object({ workspaceKind: z.literal('project'), project: projectRefSchema }).strict(),
  z.object({ workspaceKind: z.literal('projectless') }).strict(),
]);
export const reassignSessionWorkspaceSchema = z
  .object({ sessionId: sessionIdSchema, target: sessionWorkspaceTargetSchema })
  .strict();
export const listProjectsSchema = z.object({ profile: nullableProfileSchema.optional() }).strict();
export const setActiveProfileSchema = z.object({ profile: nullableProfileSchema }).strict();
export const publicNamedProfileSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
  .refine((profile) => profile !== 'default');
export const publicProfileSchema = publicNamedProfileSchema.nullable();
export const profileCloneSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }).strict(),
  z.object({ kind: z.literal('profile'), profile: publicProfileSchema }).strict(),
]);
export const createProfileSchema = z
  .object({
    name: publicNamedProfileSchema,
    cloneSource: profileCloneSourceSchema.optional(),
    description: z.string().max(1_000_000).optional(),
    soul: z.string().max(1_000_000).optional(),
    model: z.string().max(512).optional(),
    provider: z.string().max(256).optional(),
  })
  .strict();
// The native profile editor addresses the default profile by name.
export const editorProfileSchema = z
  .string()
  .transform((profile) => (profile.trim() ? profile : 'default'))
  .pipe(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/))
  .nullable()
  .transform((profile) => profile ?? 'default');
export const describeProfileSchema = z.object({ profile: editorProfileSchema }).strict();
export const configureProfileSchema = describeProfileSchema
  .extend({
    description: z.string().max(1_000_000).optional(),
    soul: z.string().max(1_000_000).optional(),
    model: z.string().max(512).optional(),
    provider: z.string().max(256).optional(),
    reasoningEffort: z
      .enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
      .optional(),
    disabledSkills: z.array(z.string().min(1).max(256)).max(10_000).optional(),
    enabledToolsets: z.array(z.string().min(1).max(256)).max(10_000).optional(),
    enabledMcpServers: z.array(z.string().min(1).max(256)).max(10_000).optional(),
    confirmExpensiveModel: z.boolean().optional(),
  })
  .strict();
export const renameProfileSchema = z
  .object({ profile: publicNamedProfileSchema, newName: publicNamedProfileSchema })
  .strict();
export const deleteProfileSchema = z.object({ profile: publicNamedProfileSchema }).strict();
export const hubProfileInputSchema = z.object({ profile: nullableProfileSchema }).strict();
export const hubNameSchema = z.string().trim().min(1).max(256);
export const hubDetailInputSchema = hubProfileInputSchema.extend({ name: hubNameSchema }).strict();
export const skillDescriptionKeySchema = z.string().trim().min(1).max(1_024);
export const skillDescriptionLocalizationSchema = z
  .object({
    language: z.enum(['zh', 'en']),
    entries: z
      .array(
        z.object({ name: skillDescriptionKeySchema, description: z.string().max(4_096) }).strict()
      )
      .max(200),
  })
  .strict();
export const kanbanBoardInputSchema = z
  .object({ board: z.string().trim().min(1).max(128).nullable().optional() })
  .strict();
export const envVarKeySchema = hubProfileInputSchema
  .extend({ key: z.string().trim().min(1).max(512) })
  .strict();
export const envVarSetSchema = envVarKeySchema.extend({ value: z.string().max(32_768) }).strict();
export const hubOpActionSchema = z.enum(['doctor', 'security-audit', 'backup']);
export const hubOpStartSchema = z.object({ action: hubOpActionSchema }).strict();
export const hubOpStatusSchema = z
  .object({ action: hubOpActionSchema, lines: z.number().int().min(1).max(2_000).optional() })
  .strict();
export const hubUsageAnalyticsSchema = z
  .object({ profile: nullableProfileSchema, days: z.number().int().min(1).max(365) })
  .strict();
export const hubSkillToggleSchema = hubProfileInputSchema
  .extend({ name: hubNameSchema, enabled: z.boolean() })
  .strict();
export const hubSkillSearchSchema = hubProfileInputSchema
  .extend({
    q: z.string().trim().min(1).max(512),
    source: z.string().trim().min(1).max(128).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();
export const hubIdentifierSchema = hubProfileInputSchema
  .extend({ identifier: z.string().trim().min(1).max(512) })
  .strict();
export const hubActionStatusSchema = hubProfileInputSchema
  .extend({
    name: hubNameSchema,
    lines: z.number().int().min(1).max(2_000).optional(),
  })
  .strict();
export const terminalBackendSelectSchema = hubProfileInputSchema
  .extend({ backend: hubNameSchema })
  .strict();
export const toolsetToggleSchema = hubSkillToggleSchema;
export const toolsetNameSchema = hubDetailInputSchema;
export const toolsetProviderSelectSchema = hubProfileInputSchema
  .extend({
    name: hubNameSchema,
    provider: hubNameSchema,
    capability: z.enum(['search', 'extract']).optional(),
  })
  .strict();
export const toolsetModelsSchema = hubProfileInputSchema
  .extend({
    name: hubNameSchema,
    provider: hubNameSchema.optional(),
  })
  .strict();
export const toolsetModelSelectSchema = hubProfileInputSchema
  .extend({
    name: hubNameSchema,
    model: hubNameSchema,
    provider: hubNameSchema.optional(),
  })
  .strict();
export const workspaceConfigReadSchema = hubProfileInputSchema;
export const workspaceConfigSaveSchema = hubProfileInputSchema
  .extend({ patch: oriaCoreWorkspaceConfigPatchSchema })
  .strict();
export const chatConfigReadSchema = hubProfileInputSchema;
export const chatConfigSaveSchema = hubProfileInputSchema
  .extend({ patch: oriaCoreChatConfigPatchSchema })
  .strict();
export const safetyConfigReadSchema = hubProfileInputSchema;
export const safetyConfigSaveSchema = hubProfileInputSchema
  .extend({ patch: oriaCoreSafetyConfigPatchSchema })
  .strict();
export const memoryConfigReadSchema = hubProfileInputSchema;
export const memoryConfigSaveSchema = hubProfileInputSchema
  .extend({ patch: oriaCoreMemoryConfigPatchSchema })
  .strict();
export const advancedConfigReadSchema = hubProfileInputSchema;
export const advancedConfigSaveSchema = hubProfileInputSchema
  .extend({ patch: oriaCoreAdvancedConfigPatchSchema })
  .strict();
export const starmapGraphReadSchema = hubProfileInputSchema;
export const hubCronCreateSchema = hubProfileInputSchema
  .extend({
    payload: z
      .object({
        prompt: z.string().trim().min(1).max(1_000_000),
        schedule: z.string().trim().min(1).max(512),
        deliver: z.string().trim().min(1).max(256).optional(),
        model: z.string().trim().min(1).max(512).optional(),
        provider: z.string().trim().min(1).max(256).optional(),
        name: z.string().trim().min(1).max(512).optional(),
        workdir: z.string().trim().min(1).max(4096).optional(),
        approval_policy: z.literal('deny').optional(),
        terminal_backend: z
          .string()
          .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/u)
          .optional(),
      })
      .strict(),
  })
  .strict();
export const hubCronUpdateSchema = hubProfileInputSchema
  .extend({
    id: hubNameSchema,
    updates: z
      .object({
        deliver: z.string().trim().min(1).max(256).optional(),
        enabled: z.boolean().optional(),
        model: z.string().trim().min(1).max(512).nullable().optional(),
        name: z.string().trim().min(1).max(512).optional(),
        prompt: z.string().trim().min(1).max(1_000_000).optional(),
        provider: z.string().trim().min(1).max(256).nullable().optional(),
        schedule: z.string().trim().min(1).max(512).optional(),
        workdir: z.string().trim().min(1).max(4096).nullable().optional(),
        approval_policy: z.literal('deny').nullable().optional(),
        terminal_backend: z
          .string()
          .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/u)
          .nullable()
          .optional(),
      })
      .strict()
      .refine((value) => Object.keys(value).length > 0, {
        message: 'updates must not be empty',
      }),
  })
  .strict();
export const hubCronIdSchema = hubProfileInputSchema.extend({ id: hubNameSchema }).strict();
export const hubCronRedeliverSchema = hubCronIdSchema
  .extend({
    executionId: z.string().trim().min(1).max(256),
  })
  .strict();
export const hubBlueprintInstantiateSchema = hubProfileInputSchema
  .extend({
    blueprint: hubNameSchema,
    values: z.record(z.string(), z.string().max(16_384)),
  })
  .strict();
export const hubMcpCreateSchema = hubDetailInputSchema
  .extend({
    command: z.string().trim().min(1).max(4096).optional(),
    args: z.array(z.string().max(16_384)).max(100).optional(),
    url: z.string().trim().url().max(4096).optional(),
    env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(16_384)).optional(),
    auth: z.literal('header').optional(),
    bearer_token: z.string().trim().min(1).max(16_384).optional(),
  })
  .strict()
  .refine(({ command, url, args, env, auth, bearer_token }) =>
    url
      ? !command &&
        !args?.length &&
        !env &&
        Boolean(auth) === Boolean(bearer_token) &&
        (!auth || url.toLowerCase().startsWith('https://'))
      : Boolean(command) && !auth && !bearer_token
  );
export const hubMcpInstallSchema = hubProfileInputSchema
  .extend({
    name: hubNameSchema,
    env: z.record(z.string(), z.string().max(16_384)),
    browserSignIn: z.literal(true).optional(),
  })
  .strict()
  .refine((input) => !input.browserSignIn || !Object.keys(input.env).length);
export const hubMcpFlowSchema = hubProfileInputSchema
  .extend({ flowId: z.string().trim().min(1).max(256) })
  .strict();
export const hubMemoryProviderSchema = hubProfileInputSchema
  .extend({ provider: hubNameSchema })
  .strict();
export const hubMemoryResetSchema = hubProfileInputSchema
  .extend({ target: z.enum(['all', 'memory', 'user']) })
  .strict();
export const hubWebhookCreateSchema = hubProfileInputSchema
  .extend({
    payload: z
      .object({
        name: hubNameSchema,
        description: z.string().max(2_000).optional(),
        events: z.array(z.string().trim().min(1).max(256)).max(100).optional(),
        prompt: z.string().max(1_000_000).optional(),
        skills: z.array(z.string().trim().min(1).max(256)).max(200).optional(),
        deliver: z.string().trim().min(1).max(256).optional(),
        deliverOnly: z.boolean().optional(),
        deliverChatId: z.string().trim().min(1).max(256).optional(),
      })
      .strict(),
  })
  .strict();
export const hubWebhookEnabledSchema = hubProfileInputSchema
  .extend({ name: hubNameSchema, enabled: z.boolean() })
  .strict();
export const hubCuratorPausedSchema = hubProfileInputSchema
  .extend({ paused: z.boolean() })
  .strict();
export const crashForensicsSchema = z
  .object({ limit: z.number().int().min(1).max(100).optional() })
  .strict();
export const workspaceFilePrefixSchema = z.string().max(2048);
export const listWorkspaceFilesSchema = z
  .object({ sessionId: sessionIdSchema, prefix: workspaceFilePrefixSchema })
  .strict();
export const profileSoulSchema = z.object({ profile: publicProfileSchema }).strict();
export const setProfileSoulSchema = z
  .object({ profile: publicProfileSchema, content: z.string().max(1_000_000) })
  .strict();
export const exportProfileSchema = z.object({ profile: publicProfileSchema }).strict();
export const messagingOnboardingSchema = z
  .object({
    profile: publicProfileSchema,
    attempt: z.string().regex(/^[0-9a-f]{32}$/),
    platformId: z.enum(onboardingChannels),
    action: z.enum(['start', 'status', 'apply', 'cancel', 'open']),
  })
  .strict();
export const listMessagingPlatformsSchema = z.object({ profile: publicProfileSchema }).strict();
export const messagingPlatformIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/);
export const messagingFieldIdSchema = z.string().regex(/^[a-z][a-z0-9_]{0,127}$/);
export const messagingFieldValueSchema = z
  .string()
  .max(16_384)
  .refine((value) => !value.includes('\0'));
export const hasMessagingControlCharacter = (value: string) =>
  [...value].some((character) => character.charCodeAt(0) < 32);
export const messagingUpdateSchema = z
  .object({
    profile: publicProfileSchema,
    platformId: messagingPlatformIdSchema,
    enabled: z.boolean().nullable(),
    installDependencies: z.boolean().optional(),
    fields: z.record(messagingFieldIdSchema, messagingFieldValueSchema),
    clearFields: z.array(messagingFieldIdSchema).max(128),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (new Set(value.clearFields).size !== value.clearFields.length) {
      ctx.addIssue({ code: 'custom', message: 'clear fields must be unique' });
    }
    if (value.clearFields.some((fieldId) => Object.hasOwn(value.fields, fieldId))) {
      ctx.addIssue({ code: 'custom', message: 'fields and clear fields must not overlap' });
    }
  });
export const messagingPlatformTargetSchema = z
  .object({ profile: publicProfileSchema, platformId: messagingPlatformIdSchema })
  .strict();
export const messagingRestartSchema = z
  .object({
    profile: publicProfileSchema,
    platformId: messagingPlatformIdSchema,
    generation: z.string().regex(/^[0-9a-f]{16}$/),
  })
  .strict();
export const messagingPairingRequestSchema = z
  .object({
    profile: publicProfileSchema,
    platform: messagingPlatformIdSchema,
    requestId: z.string().regex(/^(?:[0-9a-f]{16})?$/),
    userId: z
      .string()
      .min(1)
      .max(256)
      .refine((value) => !hasMessagingControlCharacter(value)),
    userName: z
      .string()
      .max(160)
      .refine((value) => !hasMessagingControlCharacter(value))
      .nullable(),
  })
  .strict();
export const upsertProjectPathSchema = z
  .object({
    path: z.string().trim().min(1).max(16_384),
    profile: nullableProfileSchema,
    name: z.string().trim().min(1).max(500).optional(),
  })
  .strict();
export const renameProjectSchema = projectRefSchema
  .extend({ name: z.string().trim().min(1).max(500) })
  .strict();
export const sessionArchiveSchema = z
  .object({ sessionId: sessionIdSchema, archived: z.boolean() })
  .strict();
export const sessionMetadataPatchSchema = z
  .object({
    title: z.string().trim().min(1).max(100).optional(),
    pinned: z.boolean().optional(),
  })
  .strict()
  .refine((value) => value.title !== undefined || value.pinned !== undefined);
export const sessionMetadataSchema = z
  .object({ sessionId: sessionIdSchema, patch: sessionMetadataPatchSchema })
  .strict();
export const semanticLookupSchema = z
  .object({
    sessionId: sessionIdSchema.optional(),
    previewToken: sessionIdSchema.optional(),
  })
  .strict()
  .refine((value) => Boolean(value.sessionId || value.previewToken));
export const semanticRetainSchema = z
  .object({ sessionId: sessionIdSchema, retain: z.boolean() })
  .strict();
export const semanticDueSchema = z
  .object({ batchSize: z.number().int().min(1).max(100).optional() })
  .strict();
export const prepareProfileHandoffSchema = z
  .object({
    sourceSessionId: sessionIdSchema,
    targetProfile: nullableProfileSchema,
    goal: z.string().trim().min(1).max(4_000).optional(),
    attachmentIds: z
      .array(attachmentIdSchema)
      .max(10)
      .refine((ids) => new Set(ids).size === ids.length, 'attachment ids must be unique'),
  })
  .strict();
export const previewTokenSchema = z.object({ previewToken: sessionIdSchema }).strict();
export const profileHandoffWorkflowRenameSchema = z
  .object({ workflowId: sessionIdSchema, title: z.string().trim().min(1).max(500) })
  .strict();
export const profileHandoffWorkflowArchiveSchema = z
  .object({ workflowId: sessionIdSchema, archived: z.boolean() })
  .strict();
export const profileHandoffTombstoneSchema = z.object({ sessionId: sessionIdSchema }).strict();
export const responseSchema = z.union([
  z
    .object({
      kind: z.literal('clarify'),
      sessionId: sessionIdSchema,
      requestId: requestIdSchema,
      answer: z.string().max(1_000_000),
    })
    .strict(),
  z
    .object({
      kind: z.literal('sudo'),
      sessionId: sessionIdSchema,
      requestId: requestIdSchema,
      password: z.string().max(100_000).nullable(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('secret'),
      sessionId: sessionIdSchema,
      requestId: requestIdSchema,
      value: z.string().max(1_000_000).nullable(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('secret'),
      sessionId: sessionIdSchema,
      requestId: requestIdSchema,
      vaultEnvVar: z.string().regex(/^[A-Z][A-Z0-9_]{0,127}$/),
    })
    .strict(),
]);
export const approvalResponseSchema = z
  .object({
    sessionId: sessionIdSchema,
    approvalId: requestIdSchema,
    choice: z.enum(['once', 'session', 'always', 'deny']),
  })
  .strict();
export const desktopReadResponseSchema = z
  .object({
    sessionId: sessionIdSchema,
    kind: z.enum(['terminal', 'preview', 'previewAct', 'window']),
    requestId: requestIdSchema,
    text: z.string().max(1_000_000),
  })
  .strict();

export const historyWindowInputSchema = z
  .object({ sessionId: sessionIdSchema, beforeRowId: z.number().int().positive().optional() })
  .strict();
export const profileImportInputSchema = z.undefined();
export const profileCatalogInputSchema = z.undefined();

export type OriaCoreIpcEvent = Pick<IpcMainInvokeEvent, 'sender'>;
export type OriaCoreOwnerRead = <T>(
  event: IpcMainInvokeEvent,
  read: (ownerId: number) => Promise<T>
) => Promise<T | undefined>;

export function invalidInput(name: string, value: unknown, schema: z.ZodType) {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`Invalid Oria Core ${name}.`);
  return result.data;
}

export function requireMainWindow(event: OriaCoreIpcEvent): void {
  if (windowRegistryService.getByWebContentsId(event.sender.id)?.type !== 'main') {
    throw new Error('Main window access required.');
  }
}

const composerRequestId = z.string().uuid();
const composerRewriteBody = {
  requestId: composerRequestId,
  input: z.string().trim().min(1).max(16000),
  language: z.string().min(1).max(32),
  workspaceName: z.string().trim().min(1).max(256).optional(),
  gitBranch: z.string().trim().min(1).max(256).optional(),
  recentTurns: z
    .array(
      z.object({ role: z.string().max(64), summary: z.string().trim().min(1).max(2000) }).strict()
    )
    .max(2)
    .optional(),
  botRole: z.string().trim().min(1).max(128).optional(),
  attachments: z.array(z.string().trim().min(1).max(512)).max(16).optional(),
  mainModel: z
    .object({ provider: modelProviderSchema, model: modelIdentityPartSchema })
    .strict()
    .optional(),
  preferMainModel: z.literal(true).optional(),
};
export const composerRewriteIdentitySchema = z.union([
  z.object({ sessionId: sessionIdSchema, requestId: composerRequestId }).strict(),
  z.object({ profile: modelProfileSchema, requestId: composerRequestId }).strict(),
]);
export const composerRewriteSchema = z
  .union([
    z.object({ sessionId: sessionIdSchema, ...composerRewriteBody }).strict(),
    z.object({ profile: modelProfileSchema, ...composerRewriteBody }).strict(),
  ])
  .refine((input) => !input.preferMainModel || input.mainModel !== undefined);
