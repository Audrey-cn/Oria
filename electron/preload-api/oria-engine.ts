import {
  checkOnboardingInput,
  checkOnboardingResult,
  type MessagingOnboardingInput,
  type MessagingOnboardingResult,
} from '../modules/oria-engine/messaging-onboarding-contract';
import type { IpcRenderer } from 'electron';

import type {
  OriaCoreGroupApi,
  OriaCoreAutomationBlueprints,
  OriaCoreAchievement,
  OriaCoreAchievementsState,
  OriaCoreAchievementScanStatus,
  OriaCoreApprovalRecord,
  OriaCoreApprovalResolution,
  OriaCoreApprovalResponseInput,
  OriaCoreCapabilityHubDetailInput,
  OriaCoreCapabilityHubProfileInput,
  OriaCoreChatConfig,
  OriaCoreChatConfigInput,
  OriaCoreChatConfigSaveInput,
  OriaCoreChatConfigSaveResult,
  OriaCoreConnectionTestResult,
  OriaCoreConnectionRevalidateResult,
  OriaCoreAdvancedModelSettings,
  OriaCoreSetAuxiliaryModelInput,
  OriaCoreFallbackModel,
  OriaCoreGetFallbackModelsInput,
  OriaCoreSetFallbackModelsInput,
  OriaCoreCrashReport,
  OriaCoreCronDeliveryTarget,
  OriaCoreCronJob,
  OriaCoreCustomProviderMutation,
  OriaCoreCuratorPausedInput,
  OriaCoreCuratorStatus,
  OriaCoreEnvVarInfo,
  OriaCoreEnvVarKeyInput,
  OriaCoreEnvVarSetInput,
  OriaCoreHubAction,
  OriaCoreHubActionStatus,
  OriaCoreHubActionStatusInput,
  OriaCoreHubAutomationInstantiateInput,
  OriaCoreHubCronCreateInput,
  OriaCoreHubCronIdInput,
  OriaCoreHubCronRedeliverInput,
  OriaCoreHubCronUpdateInput,
  OriaCoreHubMcpCreateInput,
  OriaCoreHubMcpInstallInput,
  OriaCoreHubMcpOAuthFlowInput,
  OriaCoreHubOpStartInput,
  OriaCoreHubOpStatusInput,
  OriaCoreHubSkillToggleInput,
  OriaCoreHubUsageAnalyticsInput,
  OriaCoreKanbanBoard,
  OriaCoreKanbanBoardInput,
  OriaCoreKanbanBoardsResponse,
  OriaCoreKanbanStats,
  OriaCoreMcpCatalogInstallResult,
  OriaCoreMcpOAuthFlow,
  OriaCoreMcpTestResult,
  OriaCoreMemoryProviderOAuthInput,
  OriaCoreMemoryProviderOAuthStatus,
  OriaCoreOpsStatus,
  OriaCoreSafetyConfig,
  OriaCoreSafetyConfigInput,
  OriaCoreSafetyConfigSaveInput,
  OriaCoreSafetyConfigSaveResult,
  OriaCoreMemoryConfig,
  OriaCoreMemoryConfigInput,
  OriaCoreMemoryConfigSaveInput,
  OriaCoreMemoryConfigSaveResult,
  OriaCoreAdvancedConfig,
  OriaCoreAdvancedConfigInput,
  OriaCoreAdvancedConfigSaveInput,
  OriaCoreAdvancedConfigSaveResult,
  OriaCoreStarmapGraphInput,
  OriaCoreStarmapGraphResult,
  OriaCoreSkillHubIdentifierInput,
  OriaCoreSkillHubPreview,
  OriaCoreSkillHubScanResult,
  OriaCoreSkillHubSearch,
  OriaCoreSkillHubSearchInput,
  OriaCoreSkillHubSources,
  OriaCoreSkillDescriptionLocalizationInput,
  OriaCoreSlashCommandCatalog,
  OriaCoreTerminalBackendSelectInput,
  OriaCoreTerminalBackendSelectResult,
  OriaCoreTerminalBackendState,
  OriaCoreToolset,
  OriaCoreToolsetConfig,
  OriaCoreToolsetModels,
  OriaCoreToolsetModelsInput,
  OriaCoreToolsetModelSelectInput,
  OriaCoreToolsetModelSelectResult,
  OriaCoreToolsetNameInput,
  OriaCoreToolsetProviderSelectInput,
  OriaCoreToolsetProviderSelectResult,
  OriaCoreToolsetToggleInput,
  OriaCoreToolsetToggleResult,
  OriaCoreUsageAnalytics,
  OriaCoreWebhookCreateInput,
  OriaCoreWebhookCreateResponse,
  OriaCoreWebhookEnableResponse,
  OriaCoreWebhookEnabledInput,
  OriaCoreWebhookRoute,
  OriaCoreWebhooksCatalog,
  OriaCoreWorkspaceConfig,
  OriaCoreWorkspaceConfigInput,
  OriaCoreWorkspaceConfigSaveInput,
  OriaCoreWorkspaceConfigSaveResult,
  OriaCoreWorkspaceFileEntry,
  OriaCoreDesktopReadResponse,
  OriaCoreGoalCommandReceipt,
  OriaCoreGoalSetReceipt,
  OriaCoreHistoryMessage,
  OriaCoreHostEvent,
  OriaCoreMessagingCatalog,
  OriaCoreMessagingField,
  OriaCoreMessagingMutationReceipt,
  OriaCoreMessagingPairingCatalog,
  OriaCoreMessagingPlatform,
  OriaCoreMessagingRestartInput,
  OriaCoreMessagingTestReceipt,
  OriaCoreMessagingUpdateInput,
  OriaCoreMcpCatalogState,
  OriaCoreMemoryProviderConfig,
  OriaCoreMemoryStatus,
  OriaCorePairingApprovalReceipt,
  OriaCorePairingRequest,
  OriaCorePairingRevokeReceipt,
  OriaCorePermissionModeState,
  OriaCoreModelAuthAttempt,
  OriaCoreModelAuthStatus,
  OriaCoreProviderConnectionTestInput,
  OriaCoreProviderConnectionTestResult,
  OriaCoreModelCatalog,
  OriaCoreModelProvider,
  OriaCoreProjectRef,
  OriaCoreProjectRenameInput,
  OriaCoreProjectSummary,
  OriaCoreProfileHandoffCatalog,
  OriaCoreProfileHandoffPreview,
  OriaCoreProfileHandoffReconcileResult,
  OriaCoreProfileHandoffTombstone,
  OriaCoreProfileContextState,
  OriaCoreProfileCatalogEntry,
  OriaCoreProfileCatalogState,
  OriaCoreProfileDescription,
  OriaCoreProfileConfigureInput,
  OriaCoreProfileConfigureResult,
  OriaCoreProfilesChangedEvent,
  OriaCoreCreateProfileInput,
  OriaCoreRenameProfileInput,
  OriaCoreProfileCopyPreflight,
  OriaCoreProfileCopyRequest,
  OriaCoreProfileCopyResult,
  OriaCoreProfileCopyTarget,
  OriaCoreProviderDeleteImpact,
  OriaCoreProviderDeleteRequest,
  OriaCoreProviderTarget,
  OriaCoreResolvedProject,
  OriaCoreSessionCreateInput,
  OriaCoreSessionCreateResult,
  OriaCoreSessionWorkspaceReassignmentInput,
  OriaCoreSessionWorkspaceReassignmentResult,
  OriaCorePromptResponse,
  OriaCoreResolvedPreviewTarget,
  OriaCoreSemanticArchiveContinueResult,
  OriaCoreSemanticArchiveCreateResult,
  OriaCoreSemanticArchiveGetResult,
  OriaCoreSemanticArchiveRecord,
  OriaCoreSessionListOptions,
  OriaCoreSessionModelCapabilityInput,
  OriaCoreSessionModelCapabilityResult,
  OriaCoreSessionModelRepairRequest,
  OriaCoreSessionModelRepairResult,
  OriaCoreSessionSummary,
  OriaCoreSetActiveProfileInput,
  OriaCoreSetModelInput,
  OriaCoreSetModelResult,
  OriaCoreSkillDetail,
  OriaCoreSkillSummary,
  OriaCoreTurnControlReceipt,
  OriaCoreTurnQueueItemInput,
  OriaCoreTurnQueueResult,
  OriaCoreTurnQueueRevisionInput,
  OriaCoreTurnQueueSnapshot,
  OriaCoreWorkspaceChanges,
  OriaCoreWorkspaceFileDiff,
} from '../modules/oria-engine/service-types';
import type { OriaCoreRuntimeStatus } from '../modules/oria-engine/supervisor';
import type { RuntimeAuthority } from '../shared/runtime-authority';
import {
  type OriaCoreIpcProtocol,
  RECOVERY_REPLY_V1,
  TRANSPORT_CLOSED_REPLY,
} from '../shared/oria-core-ipc-protocol';
import { INVOKE_CHANNELS, ON_CHANNELS } from '../shared/ipc-channels';
import type {
  WindowBelowResult,
  WindowBelowUnavailable,
} from '../modules/oria-engine/window-below';
import { parseOriaCoreTurnQueueSnapshot } from '../modules/oria-engine/turn-queue-contract';
import { unwrapOriaCoreGroupInvocation } from '../shared/oria-group-rpc';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

type InvokeChannelName = keyof typeof INVOKE_CHANNELS;
type OnChannelName = keyof typeof ON_CHANNELS;

function subscribe<T>(ipcRenderer: IpcRenderer, channel: string, listener: (value: T) => void) {
  const wrapped = (_event: unknown, value: T) => listener(value);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

// Keep one IPC listener per channel and renderer while both shell surfaces are mounted.
function sharedSubscription<T>(ipcRenderer: IpcRenderer, channel: OnChannelName) {
  const listeners = new Set<(value: T) => void>();
  let detach: (() => void) | undefined;
  return (listener: (value: T) => void) => {
    // Each registration has its own unsubscribe, even for the same callback.
    const receive = (value: T) => listener(value);
    listeners.add(receive);
    detach ??= subscribe<T | T[]>(ipcRenderer, channel, (payload) => {
      // Deliver each gateway frame to all current listeners before advancing the batch.
      for (const value of Array.isArray(payload) ? payload : [payload]) {
        for (const deliver of [...listeners]) {
          try {
            deliver(value);
          } catch (error) {
            queueMicrotask(() => {
              throw error;
            });
          }
        }
      }
    });
    return () => {
      listeners.delete(receive);
      if (!listeners.size) {
        detach?.();
        detach = undefined;
      }
    };
  };
}

function exactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  const actual = Object.keys(value).sort();
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

function invalidProfileLifecycleResult(): never {
  throw new Error('Oria Core returned an invalid Profile lifecycle IPC result');
}

function invalidMessagingResult(): never {
  throw new Error('Oria Core returned an invalid messaging inventory IPC result');
}

function exactMessagingRecord(value: unknown, keys: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !exactKeys(value as Record<string, unknown>, [...keys].sort())
  ) {
    return invalidMessagingResult();
  }
  return value as Record<string, unknown>;
}

function exactRecord(value: unknown, keys: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !exactKeys(value as Record<string, unknown>, [...keys].sort())
  ) {
    return invalidProfileLifecycleResult();
  }
  return value as Record<string, unknown>;
}

function isPublicNamedProfile(value: unknown): value is string {
  return (
    typeof value === 'string' && value !== 'default' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)
  );
}

function messagingInventoryInput(value: unknown): { profile: string | null } {
  const input = exactMessagingRecord(value, ['profile']);
  if (input.profile !== null && !isPublicNamedProfile(input.profile)) {
    return invalidMessagingResult();
  }
  return { profile: input.profile as string | null };
}

const messagingPlatformIdPattern = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const messagingFieldIdPattern = /^[a-z][a-z0-9_]{0,127}$/;
const messagingRequestIdPattern = /^[0-9a-f]{16}$/;

function hasMessagingControlCharacter(value: string): boolean {
  return [...value].some((character) => character.charCodeAt(0) < 32);
}

function messagingPlatformTarget(value: unknown): { profile: string | null; platformId: string } {
  const input = exactMessagingRecord(value, ['platformId', 'profile']);
  if (
    (input.profile !== null && !isPublicNamedProfile(input.profile)) ||
    typeof input.platformId !== 'string' ||
    !messagingPlatformIdPattern.test(input.platformId)
  ) {
    return invalidMessagingResult();
  }
  return { profile: input.profile as string | null, platformId: input.platformId };
}

function messagingRestartInput(value: unknown): OriaCoreMessagingRestartInput {
  const input = exactMessagingRecord(value, ['generation', 'platformId', 'profile']);
  const target = messagingPlatformTarget({ profile: input.profile, platformId: input.platformId });
  if (typeof input.generation !== 'string' || !messagingRequestIdPattern.test(input.generation)) {
    return invalidMessagingResult();
  }
  return { ...target, generation: input.generation };
}

function messagingUpdateInput(value: unknown): OriaCoreMessagingUpdateInput {
  const hasInstall =
    !!value && typeof value === 'object' && Object.hasOwn(value, 'installDependencies');
  const input = exactMessagingRecord(value, [
    'clearFields',
    'enabled',
    'fields',
    'platformId',
    'profile',
    ...(hasInstall ? ['installDependencies'] : []),
  ]);
  const target = messagingPlatformTarget({ profile: input.profile, platformId: input.platformId });
  if (
    (input.enabled !== null && typeof input.enabled !== 'boolean') ||
    !input.fields ||
    typeof input.fields !== 'object' ||
    Array.isArray(input.fields) ||
    !Array.isArray(input.clearFields) ||
    (hasInstall && typeof input.installDependencies !== 'boolean')
  ) {
    return invalidMessagingResult();
  }
  const fields: Record<string, string> = {};
  for (const [fieldId, fieldValue] of Object.entries(input.fields)) {
    if (
      !messagingFieldIdPattern.test(fieldId) ||
      typeof fieldValue !== 'string' ||
      fieldValue.length > 16_384 ||
      fieldValue.includes('\0')
    ) {
      return invalidMessagingResult();
    }
    fields[fieldId] = fieldValue;
  }
  if (
    input.clearFields.length > 128 ||
    !input.clearFields.every(
      (fieldId): fieldId is string =>
        typeof fieldId === 'string' && messagingFieldIdPattern.test(fieldId)
    )
  ) {
    return invalidMessagingResult();
  }
  const clearFields = [...input.clearFields];
  if (
    new Set(clearFields).size !== clearFields.length ||
    clearFields.some((fieldId) => Object.hasOwn(fields, fieldId))
  ) {
    return invalidMessagingResult();
  }
  return {
    ...target,
    enabled: input.enabled as boolean | null,
    fields,
    clearFields,
    ...(hasInstall ? { installDependencies: input.installDependencies as boolean } : {}),
  };
}

function messagingPairingRequest(value: unknown): OriaCorePairingRequest {
  const input = exactMessagingRecord(value, [
    'platform',
    'profile',
    'requestId',
    'userId',
    'userName',
  ]);
  if (
    (input.profile !== null && !isPublicNamedProfile(input.profile)) ||
    typeof input.platform !== 'string' ||
    !messagingPlatformIdPattern.test(input.platform) ||
    typeof input.requestId !== 'string' ||
    (input.requestId !== '' && !messagingRequestIdPattern.test(input.requestId)) ||
    typeof input.userId !== 'string' ||
    !input.userId ||
    input.userId.length > 256 ||
    hasMessagingControlCharacter(input.userId) ||
    (input.userName !== null &&
      (typeof input.userName !== 'string' ||
        input.userName.length > 160 ||
        hasMessagingControlCharacter(input.userName)))
  ) {
    return invalidMessagingResult();
  }
  return {
    profile: input.profile as string | null,
    platform: input.platform,
    requestId: input.requestId,
    userId: input.userId,
    userName: input.userName as string | null,
  };
}

function profileCatalogEntry(value: unknown): OriaCoreProfileCatalogEntry {
  const entry = exactRecord(value, [
    'name',
    'profile',
    'isDefault',
    'path',
    'gatewayRunning',
    'model',
    'provider',
    'skillCount',
    'description',
    'descriptionAuto',
  ]);
  const profile = entry.profile;
  const isDefault = entry.isDefault;
  const validIdentity =
    profile === null
      ? entry.name === 'Default' && isDefault === true
      : isPublicNamedProfile(profile) && entry.name === profile && isDefault === false;
  if (
    typeof entry.name !== 'string' ||
    !entry.name ||
    typeof isDefault !== 'boolean' ||
    !validIdentity ||
    typeof entry.path !== 'string' ||
    !entry.path ||
    typeof entry.gatewayRunning !== 'boolean' ||
    (entry.model !== null && typeof entry.model !== 'string') ||
    (entry.provider !== null && typeof entry.provider !== 'string') ||
    typeof entry.skillCount !== 'number' ||
    !Number.isInteger(entry.skillCount) ||
    entry.skillCount < 0 ||
    typeof entry.description !== 'string' ||
    typeof entry.descriptionAuto !== 'boolean'
  ) {
    return invalidProfileLifecycleResult();
  }
  return {
    name: entry.name,
    profile: profile as string | null,
    isDefault,
    path: entry.path,
    gatewayRunning: entry.gatewayRunning,
    model: entry.model as string | null,
    provider: entry.provider as string | null,
    skillCount: entry.skillCount,
    description: entry.description,
    descriptionAuto: entry.descriptionAuto,
  };
}

async function profileCatalogInvocation(
  invocation: Promise<unknown>
): Promise<OriaCoreProfileCatalogState> {
  const result = exactRecord(await invocation, ['activeProfile', 'profiles']);
  const activeProfile = result.activeProfile;
  if (
    (activeProfile !== null && !isPublicNamedProfile(activeProfile)) ||
    !Array.isArray(result.profiles)
  ) {
    return invalidProfileLifecycleResult();
  }
  const profiles = result.profiles.map(profileCatalogEntry);
  const identities = new Set<string | null>();
  for (const profile of profiles) {
    if (identities.has(profile.profile)) return invalidProfileLifecycleResult();
    identities.add(profile.profile);
  }
  if (
    !identities.has(null) ||
    profiles.filter((profile) => profile.profile === activeProfile).length !== 1
  ) {
    return invalidProfileLifecycleResult();
  }
  return { activeProfile, profiles };
}

async function profileEntryInvocation(
  invocation: Promise<unknown>,
  expectedProfile?: string
): Promise<OriaCoreProfileCatalogEntry> {
  const profile = profileCatalogEntry(await invocation);
  if (expectedProfile !== undefined && profile.profile !== expectedProfile) {
    return invalidProfileLifecycleResult();
  }
  return profile;
}

async function deleteProfileInvocation(
  invocation: Promise<unknown>,
  expectedProfile: string
): Promise<{ deletedProfile: string }> {
  const result = exactRecord(await invocation, ['deletedProfile']);
  if (result.deletedProfile !== expectedProfile) return invalidProfileLifecycleResult();
  return { deletedProfile: expectedProfile };
}

async function profileSoulInvocation(
  invocation: Promise<unknown>
): Promise<{ content: string; exists: boolean }> {
  const result = exactRecord(await invocation, ['content', 'exists']);
  if (typeof result.content !== 'string' || typeof result.exists !== 'boolean') {
    return invalidProfileLifecycleResult();
  }
  return { content: result.content, exists: result.exists };
}

async function setProfileSoulInvocation(invocation: Promise<unknown>): Promise<{ ok: true }> {
  const result = exactRecord(await invocation, ['ok']);
  if (result.ok !== true) return invalidProfileLifecycleResult();
  return { ok: true };
}

async function importProfileInvocation(
  invocation: Promise<unknown>
): Promise<{ cancelled: boolean; profile: OriaCoreProfileCatalogEntry | null }> {
  const result = exactRecord(await invocation, ['cancelled', 'profile']);
  if (result.cancelled === true && result.profile === null) {
    return { cancelled: true, profile: null };
  }
  if (result.cancelled === false) {
    return { cancelled: false, profile: profileCatalogEntry(result.profile) };
  }
  return invalidProfileLifecycleResult();
}

async function exportProfileInvocation(
  invocation: Promise<unknown>
): Promise<{ cancelled: boolean; filePath: string | null }> {
  const result = exactRecord(await invocation, ['cancelled', 'filePath']);
  if (result.cancelled === true && result.filePath === null) {
    return { cancelled: true, filePath: null };
  }
  if (
    result.cancelled === false &&
    typeof result.filePath === 'string' &&
    result.filePath.endsWith('.tar.gz')
  ) {
    return { cancelled: false, filePath: result.filePath };
  }
  return invalidProfileLifecycleResult();
}

function messagingField(value: unknown): OriaCoreMessagingField {
  const entry = exactMessagingRecord(value, [
    'key',
    'label',
    'description',
    'required',
    'advanced',
    'isSet',
  ]);
  if (
    typeof entry.key !== 'string' ||
    !/^[a-z][a-z0-9_]{0,127}$/.test(entry.key) ||
    typeof entry.label !== 'string' ||
    !entry.label ||
    typeof entry.description !== 'string' ||
    /\b[A-Z][A-Z0-9]+_[A-Z0-9_]+\b/.test(entry.label + entry.description) ||
    messagingMetadataPath.test(entry.label + entry.description) ||
    credentialShapedMessagingValue.test(entry.label + entry.description) ||
    typeof entry.required !== 'boolean' ||
    typeof entry.advanced !== 'boolean' ||
    typeof entry.isSet !== 'boolean'
  ) {
    return invalidMessagingResult();
  }
  return {
    key: entry.key,
    label: entry.label,
    description: entry.description,
    required: entry.required,
    advanced: entry.advanced,
    isSet: entry.isSet,
  };
}

const messagingMetadataPath =
  /(?:^|[\s(])(?:(?:\/|~\/|\.\.?\/)|[A-Za-z]:\\)|(?:^|[^A-Za-z0-9])\\\\[^\\/\s]+\\|(?:^|[^A-Za-z0-9:])\/\/[^/\s]+\//;
const sensitiveMessagingError =
  /(?:\b(?:authorization|bearer|credential|password|secret|token)\b|[A-Z][A-Z0-9]+_[A-Z0-9_]+|(?:https?|wss?):\/\/|(?:^|[^A-Za-z0-9])\\\\[^\\/\s]+\\|(?:^|[^A-Za-z0-9:])\/\/[^/\s]+\/|(?:^|[^A-Za-z0-9])(?:\/|~\/|\.\.?\/)|(?:^|[^A-Za-z0-9])[A-Za-z]:\\|=)/i;
const credentialShapedMessagingValue =
  /(?:xox[abprs]-[A-Za-z0-9-]{6,}|\d{5,}:[A-Za-z0-9_-]{20,}|(?:sk|pk|rk|ghp|github_pat)[-_][A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}|[A-Za-z0-9+/=_-]{40,})/i;

function validMessagingError(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === 'string' &&
      value.length <= 240 &&
      !/[\n\r\0]/.test(value) &&
      !sensitiveMessagingError.test(value) &&
      !credentialShapedMessagingValue.test(value))
  );
}

function messagingPlatform(value: unknown): OriaCoreMessagingPlatform {
  const hasDependencies =
    !!value && typeof value === 'object' && Object.hasOwn(value, 'dependencies');
  const entry = exactMessagingRecord(value, [
    'id',
    'name',
    'enabled',
    'configured',
    'state',
    'gatewayRunning',
    'errorMessage',
    'restartGeneration',
    'fields',
    ...(hasDependencies ? ['dependencies'] : []),
  ]);
  if (
    typeof entry.id !== 'string' ||
    !/^[a-z0-9][a-z0-9_-]{0,127}$/.test(entry.id) ||
    typeof entry.name !== 'string' ||
    !entry.name ||
    typeof entry.enabled !== 'boolean' ||
    typeof entry.configured !== 'boolean' ||
    (entry.state !== null &&
      (typeof entry.state !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(entry.state))) ||
    typeof entry.gatewayRunning !== 'boolean' ||
    !validMessagingError(entry.errorMessage) ||
    (entry.restartGeneration !== null &&
      (typeof entry.restartGeneration !== 'string' ||
        !messagingRequestIdPattern.test(entry.restartGeneration))) ||
    !Array.isArray(entry.fields)
  ) {
    return invalidMessagingResult();
  }
  const fields = entry.fields.map(messagingField);
  if (new Set(fields.map((field) => field.key)).size !== fields.length) {
    return invalidMessagingResult();
  }
  return {
    id: entry.id,
    name: entry.name,
    enabled: entry.enabled,
    configured: entry.configured,
    state: entry.state as string | null,
    gatewayRunning: entry.gatewayRunning,
    errorMessage: entry.errorMessage as string | null,
    restartGeneration: entry.restartGeneration as string | null,
    fields,
    ...(hasDependencies ? { dependencies: messagingDependencies(entry.dependencies) } : {}),
  };
}

function messagingDependencies(
  value: unknown
): NonNullable<OriaCoreMessagingPlatform['dependencies']> {
  const entry = exactMessagingRecord(value, ['ready', 'missingPackages', 'extraName']);
  if (
    typeof entry.ready !== 'boolean' ||
    !Array.isArray(entry.missingPackages) ||
    entry.missingPackages.length > 32 ||
    !entry.missingPackages.every(
      (name): name is string => typeof name === 'string' && /^[a-z0-9][a-z0-9._-]{0,79}$/.test(name)
    ) ||
    new Set(entry.missingPackages).size !== entry.missingPackages.length ||
    entry.ready !== (entry.missingPackages.length === 0) ||
    (entry.extraName !== null &&
      !['messaging', 'telegram', 'discord', 'slack', 'feishu', 'dingtalk', 'wecom'].includes(
        entry.extraName as string
      )) ||
    (!entry.ready && entry.extraName === null)
  ) {
    return invalidMessagingResult();
  }
  return {
    ready: entry.ready,
    missingPackages: entry.missingPackages,
    extraName: entry.extraName as string | null,
  };
}

async function messagingCatalogInvocation(
  invocation: Promise<unknown>,
  expectedProfile: string | null
): Promise<OriaCoreMessagingCatalog> {
  let response: unknown;
  try {
    response = await invocation;
  } catch {
    throw new Error('Could not load Agent channel inventory');
  }
  const result = exactMessagingRecord(response, ['profile', 'platforms', 'pendingPairingCount']);
  if (
    result.profile !== expectedProfile ||
    (result.profile !== null && !isPublicNamedProfile(result.profile)) ||
    !Array.isArray(result.platforms) ||
    typeof result.pendingPairingCount !== 'number' ||
    !Number.isInteger(result.pendingPairingCount) ||
    result.pendingPairingCount < 0
  ) {
    return invalidMessagingResult();
  }
  const platforms = result.platforms.map(messagingPlatform);
  if (new Set(platforms.map((platform) => platform.id)).size !== platforms.length) {
    return invalidMessagingResult();
  }
  return {
    profile: result.profile as string | null,
    platforms,
    pendingPairingCount: result.pendingPairingCount,
  };
}

async function messagingMutationTransport(
  invocation: Promise<unknown>,
  failure: string
): Promise<unknown> {
  try {
    return await invocation;
  } catch {
    throw new Error(failure);
  }
}

function messagingMutationReceipt(
  value: unknown,
  input: { profile: string | null; platformId: string }
): OriaCoreMessagingMutationReceipt {
  const result = exactMessagingRecord(value, ['generation', 'ok', 'platformId', 'profile']);
  if (
    result.ok !== true ||
    result.profile !== input.profile ||
    result.platformId !== input.platformId ||
    typeof result.generation !== 'string' ||
    !messagingRequestIdPattern.test(result.generation)
  ) {
    return invalidMessagingResult();
  }
  return {
    ok: true,
    profile: input.profile,
    platformId: input.platformId,
    generation: result.generation,
  };
}

function messagingTestReceipt(
  value: unknown,
  input: { profile: string | null; platformId: string }
): OriaCoreMessagingTestReceipt {
  const result = exactMessagingRecord(value, ['message', 'ok', 'platformId', 'profile', 'state']);
  if (
    typeof result.ok !== 'boolean' ||
    result.profile !== input.profile ||
    result.platformId !== input.platformId ||
    (result.state !== null &&
      (typeof result.state !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(result.state))) ||
    typeof result.message !== 'string' ||
    !result.message ||
    result.message.length > 240 ||
    /[\n\r\0]/.test(result.message) ||
    sensitiveMessagingError.test(result.message) ||
    credentialShapedMessagingValue.test(result.message)
  ) {
    return invalidMessagingResult();
  }
  return {
    ok: result.ok,
    profile: input.profile,
    platformId: input.platformId,
    state: result.state as string | null,
    message: result.message,
  };
}

function messagingPairingCatalogResult(
  value: unknown,
  expectedProfile: string | null
): OriaCoreMessagingPairingCatalog {
  const result = exactMessagingRecord(value, ['approved', 'pending', 'profile']);
  if (
    result.profile !== expectedProfile ||
    !Array.isArray(result.pending) ||
    !Array.isArray(result.approved)
  ) {
    return invalidMessagingResult();
  }
  const pending = result.pending.map(messagingPairingRequest);
  const approved = result.approved.map(messagingPairingRequest);
  if (
    pending.some(
      (row) => row.profile !== expectedProfile || !messagingRequestIdPattern.test(row.requestId)
    ) ||
    approved.some((row) => row.profile !== expectedProfile || row.requestId !== '')
  ) {
    return invalidMessagingResult();
  }
  const identities = [...pending, ...approved].map(
    (row) => `${row.platform}\0${row.requestId}\0${row.userId}`
  );
  if (new Set(identities).size !== identities.length) return invalidMessagingResult();
  return { profile: expectedProfile, pending, approved };
}

function pairingApprovalReceipt(
  value: unknown,
  request: OriaCorePairingRequest
): OriaCorePairingApprovalReceipt {
  const result = exactMessagingRecord(value, ['ok', 'platform', 'profile', 'requestId', 'userId']);
  if (
    result.ok !== true ||
    result.profile !== request.profile ||
    result.platform !== request.platform ||
    result.requestId !== request.requestId ||
    result.userId !== request.userId
  ) {
    return invalidMessagingResult();
  }
  return {
    ok: true,
    profile: request.profile,
    platform: request.platform,
    requestId: request.requestId,
    userId: request.userId,
  };
}

function pairingRevokeReceipt(
  value: unknown,
  request: OriaCorePairingRequest
): OriaCorePairingRevokeReceipt {
  const result = exactMessagingRecord(value, ['ok', 'platform', 'profile', 'userId']);
  if (
    result.ok !== true ||
    result.profile !== request.profile ||
    result.platform !== request.platform ||
    result.userId !== request.userId
  ) {
    return invalidMessagingResult();
  }
  return {
    ok: true,
    profile: request.profile,
    platform: request.platform,
    userId: request.userId,
  };
}

function invalidTurnQueueResult(): never {
  throw new Error('Oria Core returned an invalid turn queue IPC result');
}

function parseTurnQueueResultSnapshot(value: unknown): OriaCoreTurnQueueSnapshot {
  try {
    return parseOriaCoreTurnQueueSnapshot(value);
  } catch {
    return invalidTurnQueueResult();
  }
}

async function turnQueueInvocation(
  invocation: Promise<unknown>
): Promise<OriaCoreTurnQueueResult<OriaCoreTurnQueueSnapshot>> {
  const result = await invocation;
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return invalidTurnQueueResult();
  }
  const envelope = result as Record<string, unknown>;
  if (envelope.ok === true && exactKeys(envelope, ['ok', 'value'])) {
    return { ok: true, value: parseTurnQueueResultSnapshot(envelope.value) };
  }
  if (envelope.ok === false && exactKeys(envelope, ['error', 'ok'])) {
    const error = envelope.error;
    if (
      error &&
      typeof error === 'object' &&
      !Array.isArray(error) &&
      exactKeys(error as Record<string, unknown>, ['kind', 'message', 'queue']) &&
      (error as Record<string, unknown>).kind === 'turn_queue_revision_conflict' &&
      typeof (error as Record<string, unknown>).message === 'string'
    ) {
      return {
        ok: false,
        error: {
          kind: 'turn_queue_revision_conflict',
          message: (error as Record<string, unknown>).message as string,
          queue: parseTurnQueueResultSnapshot((error as Record<string, unknown>).queue),
        },
      };
    }
  }
  return invalidTurnQueueResult();
}

export interface OriaCoreRendererApi extends OriaCoreGroupApi {
  getIpcProtocol(): Promise<OriaCoreIpcProtocol>;
  getAuthority(): Promise<RuntimeAuthority>;
  getStatus(): Promise<OriaCoreRuntimeStatus>;
  revalidateConnection(): Promise<OriaCoreConnectionRevalidateResult>;
  getCrashForensics(input?: { limit?: number }): Promise<OriaCoreCrashReport[]>;
  rewriteComposerPrompt(input: {
    sessionId?: string;
    profile?: string | null;
    mainModel?: { provider: string; model: string };
    preferMainModel?: true;
    requestId: string;
    input: string;
    language: string;
    workspaceName?: string;
    gitBranch?: string;
    recentTurns?: Array<{ role: string; summary: string }>;
    botRole?: string;
    attachments?: string[];
  }): Promise<{ suggestion: string | null; error?: string }>;
  cancelComposerRewrite(input: {
    sessionId?: string;
    profile?: string | null;
    requestId: string;
  }): Promise<void>;
  listModelOptions(input: {
    profile: string | null;
    sessionId?: string;
    includeUnconfigured?: boolean;
    refresh?: boolean;
    explicitOnly?: boolean;
  }): Promise<OriaCoreModelCatalog>;
  listAdvancedModelSettings(input: {
    profile: string | null;
  }): Promise<OriaCoreAdvancedModelSettings>;
  getAdvancedModelSettings: OriaCoreRendererApi['listAdvancedModelSettings'];
  saveAuxiliaryModel: OriaCoreRendererApi['setAuxiliaryModel'];
  getFallbackModels(input: OriaCoreGetFallbackModelsInput): Promise<OriaCoreFallbackModel[]>;
  setFallbackModels(input: OriaCoreSetFallbackModelsInput): Promise<void>;
  setAuxiliaryModel(input: OriaCoreSetAuxiliaryModelInput): Promise<void>;
  setModel(input: OriaCoreSetModelInput): Promise<OriaCoreSetModelResult>;
  setSessionModelCapability(
    input: OriaCoreSessionModelCapabilityInput
  ): Promise<OriaCoreSessionModelCapabilityResult>;
  saveModelProviderKey(input: {
    profile: string | null;
    provider: string;
    apiKey: string;
  }): Promise<void>;
  disconnectModelProvider(input: OriaCoreProviderTarget): Promise<void>;
  startModelProviderAuth(input: OriaCoreProviderTarget): Promise<OriaCoreModelAuthAttempt>;
  getModelProviderAuthStatus(
    input: OriaCoreProviderTarget & { attemptId: string }
  ): Promise<OriaCoreModelAuthStatus>;
  completeModelProviderAuth(
    input: OriaCoreProviderTarget & { attemptId: string; authorizationCode: string }
  ): Promise<OriaCoreModelAuthStatus>;
  cancelModelProviderAuth(input: OriaCoreProviderTarget & { attemptId: string }): Promise<void>;
  testModelProvider(
    input: OriaCoreProviderConnectionTestInput
  ): Promise<OriaCoreProviderConnectionTestResult>;
  testCustomModelProvider(
    input: OriaCoreCustomProviderMutation
  ): Promise<OriaCoreConnectionTestResult>;
  upsertCustomModelProvider(input: OriaCoreCustomProviderMutation): Promise<OriaCoreModelProvider>;
  preflightDeleteCustomModelProvider(
    input: OriaCoreProviderTarget
  ): Promise<OriaCoreProviderDeleteImpact>;
  deleteCustomModelProvider(input: OriaCoreProviderDeleteRequest): Promise<void>;
  preflightCopyProfileModels(
    input: OriaCoreProfileCopyTarget
  ): Promise<OriaCoreProfileCopyPreflight>;
  copyProfileModels(input: OriaCoreProfileCopyRequest): Promise<OriaCoreProfileCopyResult>;
  repairSessionModelIdentity(
    input: OriaCoreSessionModelRepairRequest
  ): Promise<OriaCoreSessionModelRepairResult>;
  listSessions(options?: OriaCoreSessionListOptions): Promise<OriaCoreSessionSummary[]>;
  listProfiles(): Promise<string[]>;
  getProfileContext(): Promise<OriaCoreProfileContextState>;
  setActiveProfile(input: OriaCoreSetActiveProfileInput): Promise<OriaCoreProfileContextState>;
  getProfileCatalog(): Promise<OriaCoreProfileCatalogState>;
  describeProfile(input: { profile: string | null }): Promise<OriaCoreProfileDescription>;
  configureProfile(input: OriaCoreProfileConfigureInput): Promise<OriaCoreProfileConfigureResult>;
  messagingOnboarding(input: MessagingOnboardingInput): Promise<MessagingOnboardingResult>;
  listMessagingPlatforms(input: { profile: string | null }): Promise<OriaCoreMessagingCatalog>;
  updateMessagingPlatform(
    input: OriaCoreMessagingUpdateInput
  ): Promise<OriaCoreMessagingMutationReceipt>;
  restartMessagingPlatform(
    input: OriaCoreMessagingRestartInput
  ): Promise<OriaCoreMessagingMutationReceipt>;
  testMessagingPlatform(input: {
    profile: string | null;
    platformId: string;
  }): Promise<OriaCoreMessagingTestReceipt>;
  listMessagingPairings(input: {
    profile: string | null;
  }): Promise<OriaCoreMessagingPairingCatalog>;
  approveMessagingPairing(input: OriaCorePairingRequest): Promise<OriaCorePairingApprovalReceipt>;
  revokeMessagingPairing(input: OriaCorePairingRequest): Promise<OriaCorePairingRevokeReceipt>;
  createProfile(input: OriaCoreCreateProfileInput): Promise<OriaCoreProfileCatalogEntry>;
  renameProfile(input: OriaCoreRenameProfileInput): Promise<OriaCoreProfileCatalogEntry>;
  deleteProfile(input: { profile: string }): Promise<{ deletedProfile: string }>;
  getProfileSoul(input: { profile: string | null }): Promise<{ content: string; exists: boolean }>;
  setProfileSoul(input: { profile: string | null; content: string }): Promise<{ ok: true }>;
  importProfile(): Promise<{ cancelled: boolean; profile: OriaCoreProfileCatalogEntry | null }>;
  exportProfile(input: {
    profile: string | null;
  }): Promise<{ cancelled: boolean; filePath: string | null }>;
  listProjects(profile?: string | null): Promise<OriaCoreProjectSummary[]>;
  upsertProjectPath(input: {
    path: string;
    profile: string | null;
    name?: string;
  }): Promise<OriaCoreProjectRef>;
  renameProject(input: OriaCoreProjectRenameInput): Promise<OriaCoreProjectRef>;
  removeProject(ref: OriaCoreProjectRef): Promise<void>;
  resolveProject(ref: OriaCoreProjectRef): Promise<OriaCoreResolvedProject>;
  reassignSessionWorkspace(
    input: OriaCoreSessionWorkspaceReassignmentInput
  ): Promise<OriaCoreSessionWorkspaceReassignmentResult>;
  openProjectFolder(ref: OriaCoreProjectRef): Promise<{ ok: boolean; error?: string }>;
  createSession(input: OriaCoreSessionCreateInput): Promise<OriaCoreSessionCreateResult>;
  branchSession(sessionId: string, anchorRowId?: number): Promise<OriaCoreSessionCreateResult>;
  activateSession(sessionId: string): Promise<void | { running: boolean }>;
  activateWorkspace(sessionId: string): Promise<{ ok: true; cwd: string }>;
  resolvePreviewTarget(input: {
    sessionId: string;
    target: string;
    preferBrowser?: boolean;
  }): Promise<OriaCoreResolvedPreviewTarget | null>;
  readWorkspaceChanges(sessionId: string): Promise<OriaCoreWorkspaceChanges>;
  readWorkspaceFileDiff(input: {
    sessionId: string;
    filePath: string;
  }): Promise<OriaCoreWorkspaceFileDiff>;
  getHistory(sessionId: string): Promise<OriaCoreHistoryMessage[]>;
  getHistoryWindow(input: { sessionId: string; beforeRowId?: number }): Promise<{
    messages: OriaCoreHistoryMessage[];
    previousCursor: number | null;
  }>;
  prefetchHistoryWindow(input: {
    sessionId: string;
  }): ReturnType<OriaCoreRendererApi['getHistoryWindow']>;
  getHistoryTimeline(input: { sessionId: string; afterRowId: number }): Promise<{
    entries: Array<{ rowId: number; preview: string; timestamp: string }>;
    nextCursor: number | null;
  }>;
  getAnchoredHistory(input: { sessionId: string; rowId: number }): Promise<{
    messages: OriaCoreHistoryMessage[];
    hasOlder: boolean;
    hasNewer: boolean;
  }>;
  resolveUnknownPrompt(input: {
    sessionId: string;
    submissionId: string;
    admissionId: string;
  }): Promise<{ outcome: string }>;
  getPromptReceipt(input: { sessionId: string; submissionId?: string }): Promise<{
    canResolve?: true;
    submissionId: string;
    admissionId?: string;
    status: 'queued' | 'started' | 'terminal' | 'unknown' | 'absent';
    outcome?: string;
  } | null>;
  submitPrompt(input: {
    sessionId: string;
    submissionId?: string;
    text: string;
    attachmentIds?: string[];
  }): Promise<{ accepted: true }>;
  reviewJsonDraft(
    input: import('../shared/rpe-json-review').JsonReviewRequest
  ): Promise<import('../shared/rpe-json-review').JsonReviewReply>;
  getScopedJsonRecovery(
    sessionId: string
  ): Promise<import('../shared/rpe-workflow').RpeScopedJsonRecoveryOffer | null>;
  continueScopedJsonRecovery(
    input: import('../shared/rpe-workflow').RpeScopedJsonRecoveryRef
  ): Promise<import('../shared/rpe-workflow').RpeScopedJsonRecoveryResult>;
  discardScopedJsonRecovery(
    input: import('../shared/rpe-workflow').RpeScopedJsonRecoveryDiscard
  ): Promise<boolean>;
  getGoalStatus(input: { sessionId: string }): Promise<OriaCoreGoalCommandReceipt>;
  setGoal(input: { sessionId: string; objective: string }): Promise<OriaCoreGoalSetReceipt>;
  draftGoal(input: { sessionId: string; objective: string }): Promise<OriaCoreGoalSetReceipt>;
  pauseGoal(input: { sessionId: string }): Promise<OriaCoreGoalCommandReceipt>;
  resumeGoal(input: { sessionId: string }): Promise<OriaCoreGoalCommandReceipt>;
  clearGoal(input: { sessionId: string }): Promise<OriaCoreGoalCommandReceipt>;
  getPermissionMode(input: { sessionId: string }): Promise<OriaCorePermissionModeState>;
  setPermissionMode(input: {
    sessionId: string;
    modeId: 'default' | 'accept_edits' | 'dont_ask';
    executionPolicy?: 'strict' | 'balanced' | 'trusted' | 'full-auto';
    botLease?: { mode: 'ttl'; expiresAt: number } | { mode: 'until-task-end'; grantedAt: number };
    botSubmissionId?: string;
  }): Promise<OriaCorePermissionModeState>;
  listTurnQueue(sessionId: string): Promise<OriaCoreTurnQueueResult<OriaCoreTurnQueueSnapshot>>;
  enqueueTurn(
    input: OriaCoreTurnQueueRevisionInput & {
      text: string;
      idempotencyKey: string;
      dispatchWhenIdle?: boolean;
      engineeringStrictMode?: true;
    }
  ): Promise<OriaCoreTurnQueueResult<OriaCoreTurnQueueSnapshot>>;
  editQueuedTurn(
    input: OriaCoreTurnQueueItemInput & { text: string }
  ): Promise<OriaCoreTurnQueueResult<OriaCoreTurnQueueSnapshot>>;
  moveQueuedTurn(
    input: OriaCoreTurnQueueItemInput & { direction: 'up' | 'down' }
  ): Promise<OriaCoreTurnQueueResult<OriaCoreTurnQueueSnapshot>>;
  removeQueuedTurn(
    input: OriaCoreTurnQueueItemInput
  ): Promise<OriaCoreTurnQueueResult<OriaCoreTurnQueueSnapshot>>;
  sendQueuedTurnNow(
    input: OriaCoreTurnQueueItemInput
  ): Promise<OriaCoreTurnQueueResult<OriaCoreTurnQueueSnapshot>>;
  pauseTurnQueue(
    input: OriaCoreTurnQueueRevisionInput
  ): Promise<OriaCoreTurnQueueResult<OriaCoreTurnQueueSnapshot>>;
  resumeTurnQueue(
    input: OriaCoreTurnQueueRevisionInput
  ): Promise<OriaCoreTurnQueueResult<OriaCoreTurnQueueSnapshot>>;
  interrupt(sessionId: string): Promise<OriaCoreTurnControlReceipt>;
  steer(input: { sessionId: string; text: string }): Promise<OriaCoreTurnControlReceipt>;
  respond(input: OriaCorePromptResponse): Promise<void>;
  listApprovals(sessionId: string): Promise<OriaCoreApprovalRecord[]>;
  respondApproval(input: OriaCoreApprovalResponseInput): Promise<OriaCoreApprovalResolution>;
  respondDesktopRead(input: OriaCoreDesktopReadResponse): Promise<void>;
  readWindowBelow(): Promise<WindowBelowResult | WindowBelowUnavailable | null>;
  closeSession(sessionId: string): Promise<void>;
  setSessionArchived(sessionId: string, archived: boolean): Promise<void>;
  updateSessionMetadata(
    sessionId: string,
    patch: { title?: string; pinned?: boolean }
  ): Promise<void>;
  exportSession(
    sessionId: string
  ): Promise<{ cancelled: boolean; filePath: string | null; error?: string }>;
  searchSemanticArchives(input: { query: string; sessionIds: string[] }): Promise<{
    matchedSessionIds: string[];
    failed: Array<{ profile: string | null; sessionIds: string[]; error: string }>;
  }>;
  exportArchivedConversations(sessionIds: string[]): Promise<{
    cancelled: boolean;
    filePath: string | null;
    succeededIds: string[];
    failed: Array<{ sessionId: string; error: string }>;
  }>;
  deleteSession(sessionId: string): Promise<void>;
  createSemanticArchive(sessionId: string): Promise<OriaCoreSemanticArchiveCreateResult>;
  getSemanticArchive(input: {
    sessionId?: string;
    previewToken?: string;
  }): Promise<OriaCoreSemanticArchiveGetResult>;
  commitSemanticArchive(previewToken: string): Promise<OriaCoreSemanticArchiveGetResult>;
  cancelSemanticArchive(input: { sessionId?: string; previewToken?: string }): Promise<void>;
  retainSemanticArchiveSource(
    sessionId: string,
    retain: boolean
  ): Promise<OriaCoreSemanticArchiveRecord>;
  purgeSemanticArchiveSource(sessionId: string): Promise<Record<string, unknown>>;
  purgeDueSemanticArchives(batchSize?: number): Promise<Record<string, unknown>>;
  exportSemanticArchiveSource(
    sessionId: string
  ): Promise<{ cancelled: boolean; filePath: string | null; error?: string }>;
  continueFromSemanticArchive(sessionId: string): Promise<OriaCoreSemanticArchiveContinueResult>;
  prepareProfileHandoff(input: {
    sourceSessionId: string;
    targetProfile: string | null;
    goal?: string;
    attachmentIds: string[];
  }): Promise<OriaCoreProfileHandoffPreview>;
  cancelProfileHandoff(input: { previewToken: string }): Promise<void>;
  commitProfileHandoff(input: { previewToken: string }): Promise<{
    sessionId: string;
    storedSessionId: string;
    profile: string | null;
    workflowId: string;
    handoffId: string;
  }>;
  listProfileHandoffWorkflows(): Promise<OriaCoreProfileHandoffCatalog>;
  reconcileProfileHandoffs(): Promise<OriaCoreProfileHandoffReconcileResult>;
  renameProfileHandoffWorkflow(input: { workflowId: string; title: string }): Promise<void>;
  archiveProfileHandoffWorkflow(input: { workflowId: string; archived: boolean }): Promise<void>;
  recordProfileHandoffTombstone(input: {
    sessionId: string;
  }): Promise<OriaCoreProfileHandoffTombstone>;
  listHubSkills(input: OriaCoreCapabilityHubProfileInput): Promise<OriaCoreSkillSummary[]>;
  getHubSkillDetail(input: OriaCoreCapabilityHubDetailInput): Promise<OriaCoreSkillDetail>;
  listHubCronJobs(input: OriaCoreCapabilityHubProfileInput): Promise<OriaCoreCronJob[]>;
  getHubCronJob(input: OriaCoreCapabilityHubDetailInput): Promise<OriaCoreCronJob>;
  getHubMcpCatalog(input: OriaCoreCapabilityHubProfileInput): Promise<OriaCoreMcpCatalogState>;
  getHubMemoryStatus(input: OriaCoreCapabilityHubProfileInput): Promise<OriaCoreMemoryStatus>;
  getHubMemoryProviderConfig(
    input: OriaCoreCapabilityHubDetailInput
  ): Promise<OriaCoreMemoryProviderConfig>;
  listWebhooks(input: OriaCoreCapabilityHubProfileInput): Promise<OriaCoreWebhooksCatalog>;
  getWebhookDetail(input: OriaCoreCapabilityHubDetailInput): Promise<OriaCoreWebhookRoute>;
  getKanbanBoard(input: OriaCoreKanbanBoardInput): Promise<OriaCoreKanbanBoard>;
  listKanbanBoards(): Promise<OriaCoreKanbanBoardsResponse>;
  getKanbanStats(input: OriaCoreKanbanBoardInput): Promise<OriaCoreKanbanStats>;
  getAchievements(): Promise<OriaCoreAchievementsState>;
  getAchievementScanStatus(): Promise<OriaCoreAchievementScanStatus>;
  getAchievementRecentUnlocks(): Promise<OriaCoreAchievement[]>;
  rescanAchievements(): Promise<OriaCoreAchievementsState>;
  listEnvVars(
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<Record<string, OriaCoreEnvVarInfo>>;
  setEnvVar(input: OriaCoreEnvVarSetInput): Promise<{ ok: boolean }>;
  deleteEnvVar(input: OriaCoreEnvVarKeyInput): Promise<{ ok: boolean }>;
  revealEnvVar(input: OriaCoreEnvVarKeyInput): Promise<{ key: string; value: string }>;
  startHubOp(input: OriaCoreHubOpStartInput): Promise<OriaCoreOpsStatus>;
  getHubOpStatus(input: OriaCoreHubOpStatusInput): Promise<OriaCoreOpsStatus>;
  getHubUsageAnalytics(input: OriaCoreHubUsageAnalyticsInput): Promise<OriaCoreUsageAnalytics>;
  listSlashCommands(input: OriaCoreCapabilityHubProfileInput): Promise<OriaCoreSlashCommandCatalog>;
  listWorkspaceFiles(input: {
    sessionId: string;
    prefix: string;
  }): Promise<OriaCoreWorkspaceFileEntry[]>;
  toggleHubSkill(input: OriaCoreHubSkillToggleInput): Promise<{
    ok: boolean;
    name: string;
    enabled: boolean;
  }>;
  deleteLocalSkill(
    input: OriaCoreCapabilityHubDetailInput
  ): Promise<{ ok: boolean; message: string }>;
  localizeSkillDescriptions(
    input: OriaCoreSkillDescriptionLocalizationInput
  ): Promise<Record<string, string>>;
  listHubSkillSources(input: OriaCoreCapabilityHubProfileInput): Promise<OriaCoreSkillHubSources>;
  searchSkillsHub(input: OriaCoreSkillHubSearchInput): Promise<OriaCoreSkillHubSearch>;
  previewSkillHub(input: OriaCoreSkillHubIdentifierInput): Promise<OriaCoreSkillHubPreview>;
  scanSkillHub(input: OriaCoreSkillHubIdentifierInput): Promise<OriaCoreSkillHubScanResult>;
  installSkillFromHub(input: OriaCoreSkillHubIdentifierInput): Promise<OriaCoreHubAction>;
  uninstallSkillFromHub(input: OriaCoreCapabilityHubDetailInput): Promise<OriaCoreHubAction>;
  updateSkillsFromHub(input: OriaCoreCapabilityHubProfileInput): Promise<OriaCoreHubAction>;
  getCronDeliveryTargets(
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<OriaCoreCronDeliveryTarget[]>;
  createHubCronJob(input: OriaCoreHubCronCreateInput): Promise<OriaCoreCronJob>;
  updateHubCronJob(input: OriaCoreHubCronUpdateInput): Promise<OriaCoreCronJob>;
  pauseHubCronJob(input: OriaCoreHubCronIdInput): Promise<OriaCoreCronJob>;
  resumeHubCronJob(input: OriaCoreHubCronIdInput): Promise<OriaCoreCronJob>;
  triggerHubCronJob(input: OriaCoreHubCronIdInput): Promise<OriaCoreCronJob>;
  runOncePausedHubCronJob(input: OriaCoreHubCronIdInput): Promise<OriaCoreCronJob>;
  redeliverHubCronJob(input: OriaCoreHubCronRedeliverInput): Promise<OriaCoreCronJob>;
  deleteHubCronJob(input: OriaCoreHubCronIdInput): Promise<{ ok: boolean }>;
  getAutomationBlueprints(
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<OriaCoreAutomationBlueprints>;
  instantiateAutomationBlueprint(
    input: OriaCoreHubAutomationInstantiateInput
  ): Promise<OriaCoreCronJob>;
  addHubMcpServer(input: OriaCoreHubMcpCreateInput): Promise<void>;
  removeHubMcpServer(input: OriaCoreCapabilityHubDetailInput): Promise<{ ok: boolean }>;
  testMcpServer(input: OriaCoreCapabilityHubDetailInput): Promise<OriaCoreMcpTestResult>;
  setMcpServerEnabled(input: OriaCoreHubSkillToggleInput): Promise<{
    ok: boolean;
    name: string;
    enabled: boolean;
  }>;
  installHubMcpEntry(input: OriaCoreHubMcpInstallInput): Promise<OriaCoreMcpCatalogInstallResult>;
  authMcpServer(input: OriaCoreCapabilityHubDetailInput): Promise<OriaCoreMcpOAuthFlow>;
  getMcpOAuthFlow(input: OriaCoreHubMcpOAuthFlowInput): Promise<OriaCoreMcpOAuthFlow>;
  resetHubMemory(input: {
    profile: string | null;
    target: 'all' | 'memory' | 'user';
  }): Promise<{ ok: boolean; deleted: string[] }>;
  startMemoryProviderOAuth(
    input: OriaCoreMemoryProviderOAuthInput
  ): Promise<OriaCoreMemoryProviderOAuthStatus>;
  getMemoryProviderOAuthStatus(
    input: OriaCoreMemoryProviderOAuthInput
  ): Promise<OriaCoreMemoryProviderOAuthStatus>;
  enableHubWebhooks(
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<OriaCoreWebhookEnableResponse>;
  createHubWebhook(input: OriaCoreWebhookCreateInput): Promise<OriaCoreWebhookCreateResponse>;
  deleteHubWebhook(input: OriaCoreCapabilityHubDetailInput): Promise<{ ok: boolean }>;
  setHubWebhookEnabled(input: OriaCoreWebhookEnabledInput): Promise<{
    ok: boolean;
    name: string;
    enabled: boolean;
  }>;
  getCuratorStatus(input: OriaCoreCapabilityHubProfileInput): Promise<OriaCoreCuratorStatus>;
  setCuratorPaused(input: OriaCoreCuratorPausedInput): Promise<{ ok: boolean; paused: boolean }>;
  runCurator(input: OriaCoreCapabilityHubProfileInput): Promise<OriaCoreHubAction>;
  getHubActionStatus(input: OriaCoreHubActionStatusInput): Promise<OriaCoreHubActionStatus>;
  restartOriaCoreGateway(): Promise<OriaCoreHubAction>;
  getTerminalBackends(
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<OriaCoreTerminalBackendState>;
  selectTerminalBackend(
    input: OriaCoreTerminalBackendSelectInput
  ): Promise<OriaCoreTerminalBackendSelectResult>;
  listToolsets(input: OriaCoreCapabilityHubProfileInput): Promise<OriaCoreToolset[]>;
  setToolsetEnabled(input: OriaCoreToolsetToggleInput): Promise<OriaCoreToolsetToggleResult>;
  getToolsetConfig(input: OriaCoreToolsetNameInput): Promise<OriaCoreToolsetConfig>;
  selectToolsetProvider(
    input: OriaCoreToolsetProviderSelectInput
  ): Promise<OriaCoreToolsetProviderSelectResult>;
  getToolsetModels(input: OriaCoreToolsetModelsInput): Promise<OriaCoreToolsetModels>;
  selectToolsetModel(
    input: OriaCoreToolsetModelSelectInput
  ): Promise<OriaCoreToolsetModelSelectResult>;
  getWorkspaceConfig(input: OriaCoreWorkspaceConfigInput): Promise<OriaCoreWorkspaceConfig>;
  saveWorkspaceConfig(
    input: OriaCoreWorkspaceConfigSaveInput
  ): Promise<OriaCoreWorkspaceConfigSaveResult>;
  getChatConfig(input: OriaCoreChatConfigInput): Promise<OriaCoreChatConfig>;
  saveChatConfig(input: OriaCoreChatConfigSaveInput): Promise<OriaCoreChatConfigSaveResult>;
  getSafetyConfig(input: OriaCoreSafetyConfigInput): Promise<OriaCoreSafetyConfig>;
  saveSafetyConfig(input: OriaCoreSafetyConfigSaveInput): Promise<OriaCoreSafetyConfigSaveResult>;
  getMemoryConfig(input: OriaCoreMemoryConfigInput): Promise<OriaCoreMemoryConfig>;
  saveMemoryConfig(input: OriaCoreMemoryConfigSaveInput): Promise<OriaCoreMemoryConfigSaveResult>;
  getAdvancedConfig(input: OriaCoreAdvancedConfigInput): Promise<OriaCoreAdvancedConfig>;
  saveAdvancedConfig(
    input: OriaCoreAdvancedConfigSaveInput
  ): Promise<OriaCoreAdvancedConfigSaveResult>;
  getStarmapGraph(input: OriaCoreStarmapGraphInput): Promise<OriaCoreStarmapGraphResult>;
  onEvent(listener: (event: OriaCoreHostEvent) => void): () => void;
  onStatus(listener: (status: OriaCoreRuntimeStatus) => void): () => void;
  onStatusChanged(listener: (status: OriaCoreRuntimeStatus) => void): () => void;
  onProfilesChanged(listener: (event: OriaCoreProfilesChangedEvent) => void): () => void;
}

function unwrapRecovery<T>(value: T) {
  if (
    value &&
    typeof value === 'object' &&
    'oriaRecovery' in value &&
    value.oriaRecovery === TRANSPORT_CLOSED_REPLY.oriaRecovery
  ) {
    // Only the renderer knows whether this view still owns the active read.
    throw new Error('ORIA_CORE_TRANSPORT_CLOSED');
  }
  return value;
}

export function createOriaCoreRuntimeApi(ipcRenderer: IpcRenderer): OriaCoreRendererApi {
  const onEvent = sharedSubscription<OriaCoreHostEvent>(ipcRenderer, 'oria-engine:event');
  const onStatus = sharedSubscription<OriaCoreRuntimeStatus>(ipcRenderer, 'oria-engine:status');
  const getAdvancedModelSettings: OriaCoreRendererApi['getAdvancedModelSettings'] = (input) =>
    ipcRenderer.invoke(
      ch('oria-engine:list-advanced-model-settings') satisfies InvokeChannelName,
      input
    );
  const saveAuxiliaryModel: OriaCoreRendererApi['saveAuxiliaryModel'] = (input) =>
    ipcRenderer.invoke(ch('oria-engine:set-auxiliary-model') satisfies InvokeChannelName, input);
  return {
    getIpcProtocol: () =>
      ipcRenderer.invoke(ch('oria-engine:get-ipc-protocol') satisfies InvokeChannelName),
    getAuthority: () =>
      ipcRenderer.invoke(ch('oria-engine:get-authority') satisfies InvokeChannelName),
    getStatus: () => ipcRenderer.invoke(ch('oria-engine:get-status') satisfies InvokeChannelName),
    revalidateConnection: () =>
      ipcRenderer.invoke(ch('oria-engine:revalidate-connection') satisfies InvokeChannelName),
    getCrashForensics: (input = {}) =>
      ipcRenderer.invoke(ch('oria-engine:get-crash-forensics') satisfies InvokeChannelName, input),
    rewriteComposerPrompt: (input) =>
      ipcRenderer.invoke(ch('composer:rewrite-prompt') satisfies InvokeChannelName, input),
    cancelComposerRewrite: (input) =>
      ipcRenderer.invoke(ch('composer:cancel-rewrite') satisfies InvokeChannelName, input),
    listModelOptions: (input) =>
      ipcRenderer.invoke(ch('oria-engine:list-model-options') satisfies InvokeChannelName, input),
    listAdvancedModelSettings: getAdvancedModelSettings,
    getAdvancedModelSettings,
    setModel: (input) =>
      ipcRenderer.invoke(ch('oria-engine:set-model') satisfies InvokeChannelName, input),
    getFallbackModels: (input) =>
      ipcRenderer.invoke(ch('oria-engine:get-fallback-models') satisfies InvokeChannelName, input),
    setFallbackModels: (input) =>
      ipcRenderer.invoke(ch('oria-engine:set-fallback-models') satisfies InvokeChannelName, input),
    setAuxiliaryModel: saveAuxiliaryModel,
    saveAuxiliaryModel,
    setSessionModelCapability: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:set-session-model-capability') satisfies InvokeChannelName,
        input
      ),
    saveModelProviderKey: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:save-model-provider-key') satisfies InvokeChannelName,
        input
      ),
    disconnectModelProvider: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:disconnect-model-provider') satisfies InvokeChannelName,
        input
      ),
    startModelProviderAuth: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:start-model-provider-auth') satisfies InvokeChannelName,
        input
      ),
    getModelProviderAuthStatus: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:get-model-provider-auth-status') satisfies InvokeChannelName,
        input
      ),
    completeModelProviderAuth: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:complete-model-provider-auth') satisfies InvokeChannelName,
        input
      ),
    cancelModelProviderAuth: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:cancel-model-provider-auth') satisfies InvokeChannelName,
        input
      ),
    testModelProvider: (input) =>
      ipcRenderer.invoke(ch('oria-engine:test-model-provider') satisfies InvokeChannelName, input),
    testCustomModelProvider: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:test-custom-model-provider') satisfies InvokeChannelName,
        input
      ),
    upsertCustomModelProvider: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:upsert-custom-model-provider') satisfies InvokeChannelName,
        input
      ),
    preflightDeleteCustomModelProvider: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:preflight-delete-custom-model-provider') satisfies InvokeChannelName,
        input
      ),
    deleteCustomModelProvider: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:delete-custom-model-provider') satisfies InvokeChannelName,
        input
      ),
    preflightCopyProfileModels: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:preflight-copy-profile-models') satisfies InvokeChannelName,
        input
      ),
    copyProfileModels: (input) =>
      ipcRenderer.invoke(ch('oria-engine:copy-profile-models') satisfies InvokeChannelName, input),
    repairSessionModelIdentity: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:repair-session-model-identity') satisfies InvokeChannelName,
        input
      ),
    listSessions: (options = {}) =>
      ipcRenderer.invoke(ch('oria-engine:list-sessions') satisfies InvokeChannelName, options),
    getGroupCapabilities: () =>
      unwrapOriaCoreGroupInvocation(
        ipcRenderer.invoke(ch('oria-engine:groups-capabilities') satisfies InvokeChannelName)
      ),
    listGroups: (input = {}) =>
      unwrapOriaCoreGroupInvocation(
        ipcRenderer.invoke(ch('oria-engine:groups-list') satisfies InvokeChannelName, input)
      ),
    createGroup: (input) =>
      unwrapOriaCoreGroupInvocation(
        ipcRenderer.invoke(ch('oria-engine:groups-create') satisfies InvokeChannelName, input)
      ),
    getGroupState: (input) =>
      unwrapOriaCoreGroupInvocation(
        ipcRenderer.invoke(ch('oria-engine:groups-state') satisfies InvokeChannelName, input)
      ),
    getGroupLog: (input) =>
      unwrapOriaCoreGroupInvocation(
        ipcRenderer.invoke(ch('oria-engine:groups-log') satisfies InvokeChannelName, input)
      ),
    renameGroup: (input) =>
      unwrapOriaCoreGroupInvocation(
        ipcRenderer.invoke(ch('oria-engine:groups-rename') satisfies InvokeChannelName, input)
      ),
    updateGroupMembers: (input) =>
      unwrapOriaCoreGroupInvocation(
        ipcRenderer.invoke(ch('oria-core:groups:update-members') satisfies InvokeChannelName, input)
      ),
    updateGroupContext: (input) =>
      unwrapOriaCoreGroupInvocation(
        ipcRenderer.invoke(ch('oria-engine:groups-context') satisfies InvokeChannelName, input)
      ),
    disbandGroup: (input) =>
      unwrapOriaCoreGroupInvocation(
        ipcRenderer.invoke(ch('oria-engine:groups-disband') satisfies InvokeChannelName, input)
      ),
    sendGroupMessage: (input) =>
      unwrapOriaCoreGroupInvocation(
        ipcRenderer.invoke(ch('oria-engine:groups-send') satisfies InvokeChannelName, input)
      ),
    stopGroup: (input) =>
      unwrapOriaCoreGroupInvocation(
        ipcRenderer.invoke(ch('oria-engine:groups-stop') satisfies InvokeChannelName, input)
      ),
    retryGroupTask: (input) =>
      unwrapOriaCoreGroupInvocation(
        ipcRenderer.invoke(ch('oria-engine:groups-retry') satisfies InvokeChannelName, input)
      ),
    discardGroupTask: (input) =>
      unwrapOriaCoreGroupInvocation(
        ipcRenderer.invoke(ch('oria-engine:groups-discard') satisfies InvokeChannelName, input)
      ),
    approveGroupTask: (input) =>
      unwrapOriaCoreGroupInvocation(
        ipcRenderer.invoke(ch('oria-engine:groups-approve') satisfies InvokeChannelName, input)
      ),
    uploadGroupAttachment: (input) =>
      unwrapOriaCoreGroupInvocation(
        ipcRenderer.invoke(
          ch('oria-engine:groups-attachment-upload') satisfies InvokeChannelName,
          input
        )
      ),
    downloadGroupAttachment: (input) =>
      unwrapOriaCoreGroupInvocation(
        ipcRenderer.invoke(
          ch('oria-engine:groups-attachment-download') satisfies InvokeChannelName,
          input
        )
      ),
    listProfiles: () =>
      ipcRenderer.invoke(ch('oria-engine:list-profiles') satisfies InvokeChannelName),
    getProfileContext: () =>
      ipcRenderer.invoke(ch('oria-engine:get-profile-context') satisfies InvokeChannelName),
    setActiveProfile: (input) =>
      ipcRenderer.invoke(ch('oria-engine:set-active-profile') satisfies InvokeChannelName, input),
    getProfileCatalog: () =>
      profileCatalogInvocation(
        ipcRenderer.invoke(ch('oria-engine:get-profile-catalog') satisfies InvokeChannelName)
      ),
    messagingOnboarding: async (input) => {
      try {
        const parsed = checkOnboardingInput(input);
        return checkOnboardingResult(
          parsed,
          await ipcRenderer.invoke(
            ch('oria-engine:messaging-onboarding') satisfies InvokeChannelName,
            parsed
          )
        );
      } catch {
        throw new Error('Channel setup could not be completed');
      }
    },
    listMessagingPlatforms: async (input) => {
      const parsed = messagingInventoryInput(input);
      return messagingCatalogInvocation(
        ipcRenderer.invoke(
          ch('oria-engine:list-messaging-platforms') satisfies InvokeChannelName,
          parsed
        ),
        parsed.profile
      );
    },
    updateMessagingPlatform: async (input) => {
      const parsed = messagingUpdateInput(input);
      return messagingMutationReceipt(
        await messagingMutationTransport(
          ipcRenderer.invoke(
            ch('oria-engine:update-messaging-platform') satisfies InvokeChannelName,
            parsed
          ),
          'Could not update Agent channel'
        ),
        parsed
      );
    },
    restartMessagingPlatform: async (input) => {
      const parsed = messagingRestartInput(input);
      const receipt = messagingMutationReceipt(
        await messagingMutationTransport(
          ipcRenderer.invoke(
            ch('oria-engine:restart-messaging-platform') satisfies InvokeChannelName,
            parsed
          ),
          'Could not restart Agent channels'
        ),
        parsed
      );
      if (receipt.generation !== parsed.generation) return invalidMessagingResult();
      return receipt;
    },
    testMessagingPlatform: async (input) => {
      const parsed = messagingPlatformTarget(input);
      return messagingTestReceipt(
        await messagingMutationTransport(
          ipcRenderer.invoke(
            ch('oria-engine:test-messaging-platform') satisfies InvokeChannelName,
            parsed
          ),
          'Could not test Agent channel'
        ),
        parsed
      );
    },
    listMessagingPairings: async (input) => {
      const parsed = messagingInventoryInput(input);
      return messagingPairingCatalogResult(
        await messagingMutationTransport(
          ipcRenderer.invoke(
            ch('oria-engine:list-messaging-pairings') satisfies InvokeChannelName,
            parsed
          ),
          'Could not load Agent channel pairings'
        ),
        parsed.profile
      );
    },
    approveMessagingPairing: async (input) => {
      const parsed = messagingPairingRequest(input);
      if (!parsed.requestId) return invalidMessagingResult();
      return pairingApprovalReceipt(
        await messagingMutationTransport(
          ipcRenderer.invoke(
            ch('oria-engine:approve-messaging-pairing') satisfies InvokeChannelName,
            parsed
          ),
          'Could not approve Agent channel pairing'
        ),
        parsed
      );
    },
    revokeMessagingPairing: async (input) => {
      const parsed = messagingPairingRequest(input);
      return pairingRevokeReceipt(
        await messagingMutationTransport(
          ipcRenderer.invoke(
            ch('oria-engine:revoke-messaging-pairing') satisfies InvokeChannelName,
            parsed
          ),
          'Could not revoke Agent channel pairing'
        ),
        parsed
      );
    },
    describeProfile: (input) =>
      ipcRenderer.invoke(ch('oria-engine:describe-profile') satisfies InvokeChannelName, input),
    configureProfile: (input) =>
      ipcRenderer.invoke(ch('oria-engine:configure-profile') satisfies InvokeChannelName, input),
    createProfile: (input) =>
      profileEntryInvocation(
        ipcRenderer.invoke(ch('oria-engine:create-profile') satisfies InvokeChannelName, input),
        input.name
      ),
    renameProfile: (input) =>
      profileEntryInvocation(
        ipcRenderer.invoke(ch('oria-engine:rename-profile') satisfies InvokeChannelName, input),
        input.newName
      ),
    deleteProfile: (input) =>
      deleteProfileInvocation(
        ipcRenderer.invoke(ch('oria-engine:delete-profile') satisfies InvokeChannelName, input),
        input.profile
      ),
    getProfileSoul: (input) =>
      profileSoulInvocation(
        ipcRenderer.invoke(ch('oria-engine:get-profile-soul') satisfies InvokeChannelName, input)
      ),
    setProfileSoul: (input) =>
      setProfileSoulInvocation(
        ipcRenderer.invoke(ch('oria-engine:set-profile-soul') satisfies InvokeChannelName, input)
      ),
    importProfile: () =>
      importProfileInvocation(
        ipcRenderer.invoke(ch('oria-engine:import-profile') satisfies InvokeChannelName)
      ),
    exportProfile: (input) =>
      exportProfileInvocation(
        ipcRenderer.invoke(ch('oria-engine:export-profile') satisfies InvokeChannelName, input)
      ),
    listProjects: (profile) =>
      ipcRenderer.invoke(
        ch('oria-engine:list-projects') satisfies InvokeChannelName,
        profile === undefined ? {} : { profile }
      ),
    upsertProjectPath: (input) =>
      ipcRenderer.invoke(ch('oria-engine:upsert-project-path') satisfies InvokeChannelName, input),
    renameProject: (input) =>
      ipcRenderer.invoke(ch('oria-engine:rename-project') satisfies InvokeChannelName, input),
    removeProject: (ref) =>
      ipcRenderer.invoke(ch('oria-engine:remove-project') satisfies InvokeChannelName, ref),
    resolveProject: (ref) =>
      ipcRenderer.invoke(ch('oria-engine:resolve-project') satisfies InvokeChannelName, ref),
    reassignSessionWorkspace: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:reassign-session-workspace') satisfies InvokeChannelName,
        input
      ),
    openProjectFolder: (ref) =>
      ipcRenderer.invoke(ch('oria-engine:open-project-folder') satisfies InvokeChannelName, ref),
    createSession: (input) =>
      ipcRenderer.invoke(ch('oria-engine:create-session') satisfies InvokeChannelName, input),
    branchSession: (sessionId, anchorRowId) =>
      ipcRenderer.invoke(
        ch('oria-engine:branch-session') satisfies InvokeChannelName,
        anchorRowId === undefined ? sessionId : { sessionId, rowId: anchorRowId }
      ),
    activateSession: (sessionId) =>
      ipcRenderer
        .invoke(
          ch('oria-engine:activate-session') satisfies InvokeChannelName,
          sessionId,
          RECOVERY_REPLY_V1
        )
        .then(unwrapRecovery),
    activateWorkspace: (sessionId) =>
      ipcRenderer.invoke(
        ch('oria-engine:activate-workspace') satisfies InvokeChannelName,
        sessionId
      ),
    resolvePreviewTarget: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:resolve-preview-target') satisfies InvokeChannelName,
        input
      ),
    readWorkspaceChanges: (sessionId) =>
      ipcRenderer.invoke(
        ch('oria-engine:read-workspace-changes') satisfies InvokeChannelName,
        sessionId
      ),
    readWorkspaceFileDiff: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:read-workspace-file-diff') satisfies InvokeChannelName,
        input
      ),
    getHistoryTimeline: (input) =>
      ipcRenderer
        .invoke(
          ch('oria-engine:get-history-timeline') satisfies InvokeChannelName,
          input,
          RECOVERY_REPLY_V1
        )
        .then(unwrapRecovery),
    getAnchoredHistory: (input) =>
      ipcRenderer
        .invoke(
          ch('oria-engine:get-anchored-history') satisfies InvokeChannelName,
          input,
          RECOVERY_REPLY_V1
        )
        .then(unwrapRecovery),
    getHistoryWindow: (input) =>
      ipcRenderer
        .invoke(
          ch('oria-engine:get-history-window') satisfies InvokeChannelName,
          input,
          RECOVERY_REPLY_V1
        )
        .then(unwrapRecovery),
    prefetchHistoryWindow: (input) =>
      ipcRenderer
        .invoke(
          ch('oria-engine:prefetch-history-window') satisfies InvokeChannelName,
          input,
          RECOVERY_REPLY_V1
        )
        .then(unwrapRecovery),
    getHistory: (sessionId) =>
      ipcRenderer
        .invoke(
          ch('oria-engine:get-history') satisfies InvokeChannelName,
          sessionId,
          RECOVERY_REPLY_V1
        )
        .then(unwrapRecovery),
    resolveUnknownPrompt: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:resolve-unknown-prompt') satisfies InvokeChannelName,
        input
      ),
    getPromptReceipt: (input) =>
      ipcRenderer
        .invoke(
          ch('oria-engine:get-prompt-receipt') satisfies InvokeChannelName,
          input,
          RECOVERY_REPLY_V1
        )
        .then(unwrapRecovery),
    submitPrompt: (input) =>
      ipcRenderer.invoke(ch('oria-engine:submit-prompt') satisfies InvokeChannelName, input),
    reviewJsonDraft: (input) =>
      ipcRenderer.invoke(ch('oria-engine:review-json-draft') satisfies InvokeChannelName, input),
    getScopedJsonRecovery: (sessionId) =>
      ipcRenderer.invoke(
        ch('oria-engine:get-scoped-json-recovery') satisfies InvokeChannelName,
        sessionId
      ),
    continueScopedJsonRecovery: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:continue-scoped-json-recovery') satisfies InvokeChannelName,
        input
      ),
    discardScopedJsonRecovery: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:discard-scoped-json-recovery') satisfies InvokeChannelName,
        input
      ),
    getGoalStatus: (input) =>
      ipcRenderer.invoke(ch('oria-engine:get-goal-status') satisfies InvokeChannelName, input),
    setGoal: (input) =>
      ipcRenderer.invoke(ch('oria-engine:set-goal') satisfies InvokeChannelName, input),
    draftGoal: (input) =>
      ipcRenderer.invoke(ch('oria-engine:draft-goal') satisfies InvokeChannelName, input),
    pauseGoal: (input) =>
      ipcRenderer.invoke(ch('oria-engine:pause-goal') satisfies InvokeChannelName, input),
    resumeGoal: (input) =>
      ipcRenderer.invoke(ch('oria-engine:resume-goal') satisfies InvokeChannelName, input),
    clearGoal: (input) =>
      ipcRenderer.invoke(ch('oria-engine:clear-goal') satisfies InvokeChannelName, input),
    getPermissionMode: (input) =>
      ipcRenderer.invoke(ch('oria-engine:get-permission-mode') satisfies InvokeChannelName, input),
    setPermissionMode: (input) =>
      ipcRenderer.invoke(ch('oria-engine:set-permission-mode') satisfies InvokeChannelName, input),
    listTurnQueue: (sessionId) =>
      turnQueueInvocation(
        ipcRenderer
          .invoke(
            ch('oria-engine:list-turn-queue') satisfies InvokeChannelName,
            {
              sessionId,
            },
            RECOVERY_REPLY_V1
          )
          .then(unwrapRecovery)
      ),
    enqueueTurn: (input) =>
      turnQueueInvocation(
        ipcRenderer.invoke(ch('oria-engine:enqueue-turn') satisfies InvokeChannelName, input)
      ),
    editQueuedTurn: (input) =>
      turnQueueInvocation(
        ipcRenderer.invoke(ch('oria-engine:edit-queued-turn') satisfies InvokeChannelName, input)
      ),
    moveQueuedTurn: (input) =>
      turnQueueInvocation(
        ipcRenderer.invoke(ch('oria-engine:move-queued-turn') satisfies InvokeChannelName, input)
      ),
    removeQueuedTurn: (input) =>
      turnQueueInvocation(
        ipcRenderer.invoke(ch('oria-engine:remove-queued-turn') satisfies InvokeChannelName, input)
      ),
    sendQueuedTurnNow: (input) =>
      turnQueueInvocation(
        ipcRenderer.invoke(
          ch('oria-engine:send-queued-turn-now') satisfies InvokeChannelName,
          input
        )
      ),
    pauseTurnQueue: (input) =>
      turnQueueInvocation(
        ipcRenderer.invoke(ch('oria-engine:pause-turn-queue') satisfies InvokeChannelName, input)
      ),
    resumeTurnQueue: (input) =>
      turnQueueInvocation(
        ipcRenderer.invoke(ch('oria-engine:resume-turn-queue') satisfies InvokeChannelName, input)
      ),
    interrupt: (sessionId) =>
      ipcRenderer.invoke(ch('oria-engine:interrupt') satisfies InvokeChannelName, sessionId),
    steer: (input) =>
      ipcRenderer.invoke(ch('oria-engine:steer') satisfies InvokeChannelName, input),
    respond: (input) =>
      ipcRenderer.invoke(ch('oria-engine:respond') satisfies InvokeChannelName, input),
    listApprovals: (sessionId) =>
      ipcRenderer
        .invoke(
          ch('oria-engine:list-approvals') satisfies InvokeChannelName,
          sessionId,
          RECOVERY_REPLY_V1
        )
        .then(unwrapRecovery),
    respondApproval: (input) =>
      ipcRenderer.invoke(ch('oria-engine:respond-approval') satisfies InvokeChannelName, input),
    respondDesktopRead: (input) =>
      ipcRenderer.invoke(ch('oria-engine:respond-desktop-read') satisfies InvokeChannelName, input),
    readWindowBelow: () =>
      ipcRenderer.invoke(ch('oria-engine:read-window-below') satisfies InvokeChannelName),
    closeSession: (sessionId) =>
      ipcRenderer.invoke(ch('oria-engine:close-session') satisfies InvokeChannelName, sessionId),
    setSessionArchived: (sessionId, archived) =>
      ipcRenderer.invoke(ch('oria-engine:set-session-archived') satisfies InvokeChannelName, {
        sessionId,
        archived,
      }),
    updateSessionMetadata: (sessionId, patch) =>
      ipcRenderer.invoke(ch('oria-engine:update-session-metadata') satisfies InvokeChannelName, {
        sessionId,
        patch,
      }),
    exportSession: (sessionId) =>
      ipcRenderer.invoke(ch('oria-engine:export-session') satisfies InvokeChannelName, sessionId),
    searchSemanticArchives: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:search-semantic-archives') satisfies InvokeChannelName,
        input
      ),
    exportArchivedConversations: (sessionIds) =>
      ipcRenderer.invoke(
        ch('oria-engine:export-archived-conversations') satisfies InvokeChannelName,
        sessionIds
      ),
    deleteSession: (sessionId) =>
      ipcRenderer.invoke(ch('oria-engine:delete-session') satisfies InvokeChannelName, sessionId),
    createSemanticArchive: (sessionId) =>
      ipcRenderer.invoke(
        ch('oria-engine:create-semantic-archive') satisfies InvokeChannelName,
        sessionId
      ),
    getSemanticArchive: (input) =>
      ipcRenderer.invoke(ch('oria-engine:get-semantic-archive') satisfies InvokeChannelName, input),
    commitSemanticArchive: (previewToken) =>
      ipcRenderer.invoke(
        ch('oria-engine:commit-semantic-archive') satisfies InvokeChannelName,
        previewToken
      ),
    cancelSemanticArchive: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:cancel-semantic-archive') satisfies InvokeChannelName,
        input
      ),
    retainSemanticArchiveSource: (sessionId, retain) =>
      ipcRenderer.invoke(
        ch('oria-engine:retain-semantic-archive-source') satisfies InvokeChannelName,
        {
          sessionId,
          retain,
        }
      ),
    purgeSemanticArchiveSource: (sessionId) =>
      ipcRenderer.invoke(
        ch('oria-engine:purge-semantic-archive-source') satisfies InvokeChannelName,
        sessionId
      ),
    purgeDueSemanticArchives: (batchSize) =>
      ipcRenderer.invoke(
        ch('oria-engine:purge-due-semantic-archives') satisfies InvokeChannelName,
        {
          ...(batchSize === undefined ? {} : { batchSize }),
        }
      ),
    exportSemanticArchiveSource: (sessionId) =>
      ipcRenderer.invoke(
        ch('oria-engine:export-semantic-archive-source') satisfies InvokeChannelName,
        sessionId
      ),
    continueFromSemanticArchive: (sessionId) =>
      ipcRenderer.invoke(
        ch('oria-engine:continue-from-semantic-archive') satisfies InvokeChannelName,
        sessionId
      ),
    prepareProfileHandoff: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:prepare-profile-handoff') satisfies InvokeChannelName,
        input
      ),
    cancelProfileHandoff: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:cancel-profile-handoff') satisfies InvokeChannelName,
        input
      ),
    commitProfileHandoff: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:commit-profile-handoff') satisfies InvokeChannelName,
        input
      ),
    listProfileHandoffWorkflows: () =>
      ipcRenderer
        .invoke(
          ch('oria-engine:list-profile-handoff-workflows') satisfies InvokeChannelName,
          RECOVERY_REPLY_V1
        )
        .then(unwrapRecovery),
    reconcileProfileHandoffs: () =>
      ipcRenderer.invoke(ch('oria-engine:reconcile-profile-handoffs') satisfies InvokeChannelName),
    renameProfileHandoffWorkflow: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:rename-profile-handoff-workflow') satisfies InvokeChannelName,
        input
      ),
    archiveProfileHandoffWorkflow: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:archive-profile-handoff-workflow') satisfies InvokeChannelName,
        input
      ),
    recordProfileHandoffTombstone: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:record-profile-handoff-tombstone') satisfies InvokeChannelName,
        input
      ),
    listHubSkills: (input) =>
      ipcRenderer.invoke(ch('oria-engine:list-hub-skills') satisfies InvokeChannelName, input),
    getHubSkillDetail: (input) =>
      ipcRenderer.invoke(ch('oria-engine:get-hub-skill-detail') satisfies InvokeChannelName, input),
    listHubCronJobs: (input) =>
      ipcRenderer.invoke(ch('oria-engine:list-hub-cron-jobs') satisfies InvokeChannelName, input),
    getHubCronJob: (input) =>
      ipcRenderer.invoke(ch('oria-engine:get-hub-cron-job') satisfies InvokeChannelName, input),
    getHubMcpCatalog: (input) =>
      ipcRenderer.invoke(ch('oria-engine:get-hub-mcp-catalog') satisfies InvokeChannelName, input),
    getHubMemoryStatus: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:get-hub-memory-status') satisfies InvokeChannelName,
        input
      ),
    getHubMemoryProviderConfig: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:get-hub-memory-provider-config') satisfies InvokeChannelName,
        input
      ),
    listWebhooks: (input) =>
      ipcRenderer.invoke(ch('oria-engine:list-webhooks') satisfies InvokeChannelName, input),
    getWebhookDetail: (input) =>
      ipcRenderer.invoke(ch('oria-engine:get-webhook-detail') satisfies InvokeChannelName, input),
    getKanbanBoard: (input) =>
      ipcRenderer.invoke(ch('oria-engine:get-kanban-board') satisfies InvokeChannelName, input),
    listKanbanBoards: () =>
      ipcRenderer.invoke(ch('oria-engine:list-kanban-boards') satisfies InvokeChannelName),
    getKanbanStats: (input) =>
      ipcRenderer.invoke(ch('oria-engine:get-kanban-stats') satisfies InvokeChannelName, input),
    getAchievements: () =>
      ipcRenderer.invoke(ch('oria-engine:get-achievements') satisfies InvokeChannelName),
    getAchievementScanStatus: () =>
      ipcRenderer.invoke(ch('oria-engine:get-achievement-scan-status') satisfies InvokeChannelName),
    getAchievementRecentUnlocks: () =>
      ipcRenderer.invoke(
        ch('oria-engine:get-achievement-recent-unlocks') satisfies InvokeChannelName
      ),
    rescanAchievements: () =>
      ipcRenderer.invoke(ch('oria-engine:rescan-achievements') satisfies InvokeChannelName),
    listEnvVars: (input) =>
      ipcRenderer.invoke(ch('oria-engine:list-env-vars') satisfies InvokeChannelName, input),
    setEnvVar: (input) =>
      ipcRenderer.invoke(ch('oria-engine:set-env-var') satisfies InvokeChannelName, input),
    deleteEnvVar: (input) =>
      ipcRenderer.invoke(ch('oria-engine:delete-env-var') satisfies InvokeChannelName, input),
    revealEnvVar: (input) =>
      ipcRenderer.invoke(ch('oria-engine:reveal-env-var') satisfies InvokeChannelName, input),
    startHubOp: (input) =>
      ipcRenderer.invoke(ch('oria-engine:start-hub-op') satisfies InvokeChannelName, input),
    getHubOpStatus: (input) =>
      ipcRenderer.invoke(ch('oria-engine:get-hub-op-status') satisfies InvokeChannelName, input),
    getHubUsageAnalytics: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:get-hub-usage-analytics') satisfies InvokeChannelName,
        input
      ),
    listSlashCommands: (input) =>
      ipcRenderer.invoke(ch('oria-engine:list-slash-commands') satisfies InvokeChannelName, input),
    listWorkspaceFiles: (input) =>
      ipcRenderer.invoke(ch('oria-engine:list-workspace-files') satisfies InvokeChannelName, input),
    toggleHubSkill: (input) =>
      ipcRenderer.invoke(ch('oria-engine:toggle-hub-skill') satisfies InvokeChannelName, input),
    deleteLocalSkill: (input) =>
      ipcRenderer.invoke(ch('oria-engine:delete-local-skill') satisfies InvokeChannelName, input),
    localizeSkillDescriptions: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:localize-skill-descriptions') satisfies InvokeChannelName,
        input
      ),
    listHubSkillSources: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:list-hub-skill-sources') satisfies InvokeChannelName,
        input
      ),
    searchSkillsHub: (input) =>
      ipcRenderer.invoke(ch('oria-engine:search-hub-skills') satisfies InvokeChannelName, input),
    previewSkillHub: (input) =>
      ipcRenderer.invoke(ch('oria-engine:preview-hub-skill') satisfies InvokeChannelName, input),
    scanSkillHub: (input) =>
      ipcRenderer.invoke(ch('oria-engine:scan-hub-skill') satisfies InvokeChannelName, input),
    installSkillFromHub: (input) =>
      ipcRenderer.invoke(ch('oria-engine:install-hub-skill') satisfies InvokeChannelName, input),
    uninstallSkillFromHub: (input) =>
      ipcRenderer.invoke(ch('oria-engine:uninstall-hub-skill') satisfies InvokeChannelName, input),
    updateSkillsFromHub: (input) =>
      ipcRenderer.invoke(ch('oria-engine:update-hub-skills') satisfies InvokeChannelName, input),
    getCronDeliveryTargets: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:get-hub-cron-delivery-targets') satisfies InvokeChannelName,
        input
      ),
    createHubCronJob: (input) =>
      ipcRenderer.invoke(ch('oria-engine:create-hub-cron-job') satisfies InvokeChannelName, input),
    updateHubCronJob: (input) =>
      ipcRenderer.invoke(ch('oria-engine:update-hub-cron-job') satisfies InvokeChannelName, input),
    pauseHubCronJob: (input) =>
      ipcRenderer.invoke(ch('oria-engine:pause-hub-cron-job') satisfies InvokeChannelName, input),
    resumeHubCronJob: (input) =>
      ipcRenderer.invoke(ch('oria-engine:resume-hub-cron-job') satisfies InvokeChannelName, input),
    triggerHubCronJob: (input) =>
      ipcRenderer.invoke(ch('oria-engine:trigger-hub-cron-job') satisfies InvokeChannelName, input),
    runOncePausedHubCronJob: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:run-once-paused-hub-cron-job') satisfies InvokeChannelName,
        input
      ),
    redeliverHubCronJob: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:redeliver-hub-cron-job') satisfies InvokeChannelName,
        input
      ),
    deleteHubCronJob: (input) =>
      ipcRenderer.invoke(ch('oria-engine:delete-hub-cron-job') satisfies InvokeChannelName, input),
    getAutomationBlueprints: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:get-hub-automation-blueprints') satisfies InvokeChannelName,
        input
      ),
    instantiateAutomationBlueprint: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:instantiate-hub-automation-blueprint') satisfies InvokeChannelName,
        input
      ),
    addHubMcpServer: (input) =>
      ipcRenderer.invoke(ch('oria-engine:add-hub-mcp-server') satisfies InvokeChannelName, input),
    removeHubMcpServer: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:remove-hub-mcp-server') satisfies InvokeChannelName,
        input
      ),
    testMcpServer: (input) =>
      ipcRenderer.invoke(ch('oria-engine:test-hub-mcp-server') satisfies InvokeChannelName, input),
    setMcpServerEnabled: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:set-hub-mcp-server-enabled') satisfies InvokeChannelName,
        input
      ),
    installHubMcpEntry: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:install-hub-mcp-catalog-entry') satisfies InvokeChannelName,
        input
      ),
    authMcpServer: (input) =>
      ipcRenderer.invoke(ch('oria-engine:auth-hub-mcp-server') satisfies InvokeChannelName, input),
    getMcpOAuthFlow: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:get-hub-mcp-oauth-flow') satisfies InvokeChannelName,
        input
      ),
    resetHubMemory: (input) =>
      ipcRenderer.invoke(ch('oria-engine:reset-hub-memory') satisfies InvokeChannelName, input),
    startMemoryProviderOAuth: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:start-hub-memory-provider-oauth') satisfies InvokeChannelName,
        input
      ),
    getMemoryProviderOAuthStatus: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:get-hub-memory-provider-oauth-status') satisfies InvokeChannelName,
        input
      ),
    enableHubWebhooks: (input) =>
      ipcRenderer.invoke(ch('oria-engine:enable-hub-webhooks') satisfies InvokeChannelName, input),
    createHubWebhook: (input) =>
      ipcRenderer.invoke(ch('oria-engine:create-hub-webhook') satisfies InvokeChannelName, input),
    deleteHubWebhook: (input) =>
      ipcRenderer.invoke(ch('oria-engine:delete-hub-webhook') satisfies InvokeChannelName, input),
    setHubWebhookEnabled: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:set-hub-webhook-enabled') satisfies InvokeChannelName,
        input
      ),
    getCuratorStatus: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:get-hub-curator-status') satisfies InvokeChannelName,
        input
      ),
    setCuratorPaused: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:set-hub-curator-paused') satisfies InvokeChannelName,
        input
      ),
    runCurator: (input) =>
      ipcRenderer.invoke(ch('oria-engine:run-hub-curator') satisfies InvokeChannelName, input),
    getHubActionStatus: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:get-hub-action-status') satisfies InvokeChannelName,
        input
      ),
    restartOriaCoreGateway: () =>
      ipcRenderer.invoke(ch('oria-engine:restart-gateway') satisfies InvokeChannelName),
    getTerminalBackends: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:get-terminal-backends') satisfies InvokeChannelName,
        input
      ),
    selectTerminalBackend: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:select-terminal-backend') satisfies InvokeChannelName,
        input
      ),
    listToolsets: (input) =>
      ipcRenderer.invoke(ch('oria-engine:list-toolsets') satisfies InvokeChannelName, input),
    setToolsetEnabled: (input) =>
      ipcRenderer.invoke(ch('oria-engine:set-toolset-enabled') satisfies InvokeChannelName, input),
    getToolsetConfig: (input) =>
      ipcRenderer.invoke(ch('oria-engine:get-toolset-config') satisfies InvokeChannelName, input),
    selectToolsetProvider: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:select-toolset-provider') satisfies InvokeChannelName,
        input
      ),
    getToolsetModels: (input) =>
      ipcRenderer.invoke(ch('oria-engine:get-toolset-models') satisfies InvokeChannelName, input),
    selectToolsetModel: (input) =>
      ipcRenderer.invoke(ch('oria-engine:select-toolset-model') satisfies InvokeChannelName, input),
    getWorkspaceConfig: (input) =>
      ipcRenderer
        .invoke(
          ch('oria-engine:get-workspace-config') satisfies InvokeChannelName,
          input,
          RECOVERY_REPLY_V1
        )
        .then(unwrapRecovery),
    saveWorkspaceConfig: (input) =>
      ipcRenderer.invoke(
        ch('oria-engine:save-workspace-config') satisfies InvokeChannelName,
        input
      ),
    getChatConfig: (input) =>
      ipcRenderer.invoke(ch('oria-engine:get-chat-config') satisfies InvokeChannelName, input),
    saveChatConfig: (input) =>
      ipcRenderer.invoke(ch('oria-engine:save-chat-config') satisfies InvokeChannelName, input),
    getSafetyConfig: (input) =>
      ipcRenderer.invoke(ch('oria-engine:get-safety-config') satisfies InvokeChannelName, input),
    saveSafetyConfig: (input) =>
      ipcRenderer.invoke(ch('oria-engine:save-safety-config') satisfies InvokeChannelName, input),
    getMemoryConfig: (input) =>
      ipcRenderer.invoke(ch('oria-engine:get-memory-config') satisfies InvokeChannelName, input),
    saveMemoryConfig: (input) =>
      ipcRenderer.invoke(ch('oria-engine:save-memory-config') satisfies InvokeChannelName, input),
    getAdvancedConfig: (input) =>
      ipcRenderer.invoke(ch('oria-engine:get-advanced-config') satisfies InvokeChannelName, input),
    saveAdvancedConfig: (input) =>
      ipcRenderer.invoke(ch('oria-engine:save-advanced-config') satisfies InvokeChannelName, input),
    getStarmapGraph: (input) =>
      ipcRenderer.invoke(ch('oria-engine:get-starmap-graph') satisfies InvokeChannelName, input),
    onEvent,
    onStatus,
    onStatusChanged: onStatus,
    onProfilesChanged: (listener) =>
      subscribe(ipcRenderer, 'oria-engine:profiles-changed' satisfies OnChannelName, listener),
  };
}
