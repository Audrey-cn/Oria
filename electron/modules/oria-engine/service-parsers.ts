/**
 * Pure payload parsers / normalizers for Oria Core gateway responses.
 * Extracted from service.ts so the runtime factory stays orchestration-only.
 * These are intentionally non-exported from the module public surface except
 * the subset `createOriaCoreRuntimeService` needs.
 */
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { registrationChannels } from './messaging-onboarding-contract';
import type {
  OriaCoreApprovalChoice,
  OriaCoreApprovalRecord,
  OriaCoreApprovalTerminalStatus,
  OriaCoreDesktopReadKind,
  OriaCoreGoalCommandReceipt,
  OriaCoreGoalSetReceipt,
  OriaCoreGoalSnapshot,
  OriaCoreGoalStatus,
  OriaCoreHistoryMessage,
  OriaCoreMessagingCatalog,
  OriaCoreMessagingField,
  OriaCoreMessagingMutationReceipt,
  OriaCoreMessagingPairingCatalog,
  OriaCoreMessagingPlatform,
  OriaCoreMessagingRestartInput,
  OriaCoreMessagingTestReceipt,
  OriaCoreMessagingUpdateInput,
  OriaCoreMessageReaction,
  OriaCorePairingApprovalReceipt,
  OriaCorePairingRequest,
  OriaCorePairingRevokeReceipt,
  OriaCorePermissionModeId,
  OriaCorePermissionModeState,
  OriaCoreModelCatalog,
  OriaCoreModelProvider,
  OriaCoreProjectRef,
  OriaCoreProjectSummary,
  OriaCoreProfileContextState,
  OriaCoreProfileCatalogEntry,
  OriaCoreProfileHandoffCatalog,
  OriaCoreProfileHandoffContext,
  OriaCoreProfileHandoffPreview,
  OriaCoreProfileHandoffReceipt,
  OriaCoreProfileHandoffReconcileResult,
  OriaCoreProfileHandoffStatus,
  OriaCoreProfileHandoffTombstone,
  OriaCoreProfileSessionIdentity,
  OriaCoreAdvancedModelSettings,
  OriaCoreSemanticArchivePreview,
  OriaCoreSemanticArchiveRecord,
  OriaCoreSemanticArchiveSummary,
  OriaCoreSessionSummary,
  OriaCoreSessionExportPayload,
  OriaCoreTurnQueueSnapshot,
  OriaCoreUpstreamProfileSummary,
} from './service-types';
import type { OriaCoreRpcMethod } from './protocol';
import { parseOriaCoreTurnQueueSnapshot } from './turn-queue-contract';
import {
  parseOriaCoreAdvancedModelSettingsPayload,
  parseOriaCoreModelCatalogPayload,
  parseOriaCoreModelProviderPayload,
  parseOriaCoreProfileCopyPayload,
} from './protocol';

export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

export function workspaceKind(value: unknown): 'project' | 'projectless' | null {
  return value === 'project' || value === 'projectless' ? value : null;
}

function timestampString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) {
    const numeric = Number(value);
    const parsed = Number.isFinite(numeric)
      ? new Date(numeric < 1_000_000_000_000 ? numeric * 1000 : numeric)
      : new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const parsed = new Date(value < 1_000_000_000_000 ? value * 1000 : value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  return null;
}

export function profileName(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new Error(`Oria returned an invalid ${field}`);
  return value;
}

export function runtimeProfileName(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Oria returned an invalid ${field}`);
  }
  return value;
}

export function publicProfile(runtimeName: string | null): string | null {
  return runtimeName === 'default' ? null : runtimeName;
}

export function runtimeProfile(publicName: string | null): string {
  return publicName ?? 'default';
}

function publicNamedProfile(value: unknown): value is string {
  return (
    typeof value === 'string' && value !== 'default' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)
  );
}

export function profileCreateInput(value: unknown): {
  name: string;
  cloneFrom: string | null;
  description?: string;
  soul?: string;
  model?: string;
  provider?: string;
} {
  const invalid = () => new Error('Invalid Profile create input');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const input = value as Record<string, unknown>;
  const name = input.name;
  if (
    Object.keys(input).some(
      (key) => !['name', 'cloneSource', 'description', 'soul', 'model', 'provider'].includes(key)
    ) ||
    !Object.prototype.hasOwnProperty.call(input, 'name')
  ) {
    throw invalid();
  }
  if (!publicNamedProfile(name)) throw invalid();
  const optionalFields: { description?: string; soul?: string; model?: string; provider?: string } =
    {};
  for (const key of ['description', 'soul', 'model', 'provider'] as const) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== 'string') throw invalid();
    optionalFields[key] = input[key];
  }
  const source = input.cloneSource === undefined ? { kind: 'none' } : input.cloneSource;
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw invalid();
  const cloneSource = source as Record<string, unknown>;
  if (cloneSource.kind === 'none') {
    if (
      Object.keys(cloneSource).length !== 1 ||
      !Object.prototype.hasOwnProperty.call(cloneSource, 'kind')
    ) {
      throw invalid();
    }
    return { name, cloneFrom: null, ...optionalFields };
  }
  const profile = cloneSource.profile;
  if (
    cloneSource.kind !== 'profile' ||
    Object.keys(cloneSource).length !== 2 ||
    !Object.prototype.hasOwnProperty.call(cloneSource, 'kind') ||
    !Object.prototype.hasOwnProperty.call(cloneSource, 'profile')
  ) {
    throw invalid();
  }
  if (profile !== null && !publicNamedProfile(profile)) throw invalid();
  return { name, cloneFrom: runtimeProfile(profile), ...optionalFields };
}

export function strictObject(
  value: unknown,
  keys: readonly string[],
  field: string
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Oria returned an invalid ${field}`);
  }
  const entry = value as Record<string, unknown>;
  const actual = Object.keys(entry).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new Error(`Oria returned an invalid ${field}`);
  }
  return entry;
}

export function requiredBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`Oria returned an invalid ${field}`);
  return value;
}

function optionalString(value: unknown, field: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') throw new Error(`Oria returned an invalid ${field}`);
  return value;
}

function nonNegativeInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`Oria returned an invalid ${field}`);
  }
  return value;
}

export function profileCatalogEntry(value: unknown): OriaCoreProfileCatalogEntry {
  const row = strictObject(
    value,
    [
      'name',
      'path',
      'is_default',
      'gateway_running',
      'model',
      'provider',
      'skill_count',
      'description',
      'description_auto',
    ],
    'Profile catalog entry'
  );
  const runtimeName = runtimeProfileName(row.name, 'Profile catalog name');
  if (runtimeName !== 'default' && !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(runtimeName)) {
    throw new Error('Oria returned an invalid Profile catalog name');
  }
  const isDefault = requiredBoolean(row.is_default, 'Profile default flag');
  if (isDefault !== (runtimeName === 'default')) {
    throw new Error('Oria returned an invalid Profile catalog entry');
  }
  return {
    name: runtimeName === 'default' ? 'Default' : runtimeName,
    profile: publicProfile(runtimeName),
    isDefault,
    path: requiredString(row.path, 'Profile path'),
    gatewayRunning: requiredBoolean(row.gateway_running, 'Gateway state'),
    model: optionalString(row.model, 'Profile model'),
    provider: optionalString(row.provider, 'Profile provider'),
    skillCount: nonNegativeInteger(row.skill_count, 'Profile skill count'),
    description: stringValue(row.description, 'Profile description'),
    descriptionAuto: requiredBoolean(row.description_auto, 'Profile description flag'),
  };
}

export function profileCatalog(value: unknown): OriaCoreProfileCatalogEntry[] {
  const response = strictObject(value, ['profiles'], 'Profile catalog');
  if (!Array.isArray(response.profiles)) {
    throw new Error('Oria returned an invalid Profile catalog');
  }
  const profiles = response.profiles.map(profileCatalogEntry);
  const names = new Set<string>();
  for (const profile of profiles) {
    const name = runtimeProfile(profile.profile);
    if (names.has(name)) {
      throw new Error(`Oria returned a Profile catalog with duplicate Profile ID ${name}`);
    }
    names.add(name);
  }
  return profiles;
}

function messagingField(value: unknown): OriaCoreMessagingField {
  const entry = strictObject(
    value,
    ['key', 'label', 'description', 'required', 'advanced', 'is_set'],
    'messaging field'
  );
  const key = requiredString(entry.key, 'messaging field key');
  const label = requiredString(entry.label, 'messaging field label');
  const description = stringValue(entry.description, 'messaging field description');
  if (!/^[a-z][a-z0-9_]{0,127}$/.test(key)) {
    throw new Error('Oria returned an invalid messaging field key');
  }
  if (
    /\b[A-Z][A-Z0-9]+_[A-Z0-9_]+\b/.test(label + description) ||
    messagingMetadataPath.test(label + description) ||
    credentialShapedMessagingValue.test(label + description)
  ) {
    throw new Error('Oria returned an invalid messaging field metadata');
  }
  return {
    key,
    label,
    description,
    required: requiredBoolean(entry.required, 'messaging field required flag'),
    advanced: requiredBoolean(entry.advanced, 'messaging field advanced flag'),
    isSet: requiredBoolean(entry.is_set, 'messaging field configured flag'),
  };
}

const messagingMetadataPath =
  /(?:^|[\s(])(?:(?:\/|~\/|\.\.?\/)|[A-Za-z]:\\)|(?:^|[^A-Za-z0-9])\\\\[^\\/\s]+\\|(?:^|[^A-Za-z0-9:])\/\/[^/\s]+\//;
const sensitiveMessagingError =
  /(?:\b(?:authorization|bearer|credential|password|secret|token)\b|[A-Z][A-Z0-9]+_[A-Z0-9_]+|(?:https?|wss?):\/\/|(?:^|[^A-Za-z0-9])\\\\[^\\/\s]+\\|(?:^|[^A-Za-z0-9:])\/\/[^/\s]+\/|(?:^|[^A-Za-z0-9])(?:\/|~\/|\.\.?\/)|(?:^|[^A-Za-z0-9])[A-Za-z]:\\|=)/i;
const credentialShapedMessagingValue =
  /(?:xox[abprs]-[A-Za-z0-9-]{6,}|\d{5,}:[A-Za-z0-9_-]{20,}|(?:sk|pk|rk|ghp|github_pat)[-_][A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}|[A-Za-z0-9+/=_-]{40,})/i;

function messagingError(value: unknown): string | null {
  const parsed = optionalString(value, 'messaging platform error');
  if (
    parsed !== null &&
    (parsed.length > 240 ||
      /[\n\r\0]/.test(parsed) ||
      sensitiveMessagingError.test(parsed) ||
      credentialShapedMessagingValue.test(parsed))
  ) {
    throw new Error('Oria returned an invalid messaging platform error');
  }
  return parsed;
}

function messagingState(value: unknown): string | null {
  const parsed = optionalString(value, 'messaging platform state');
  if (parsed !== null && !/^[a-z][a-z0-9_-]{0,63}$/.test(parsed)) {
    throw new Error('Oria returned an invalid messaging platform state');
  }
  return parsed;
}

function messagingPlatform(value: unknown): OriaCoreMessagingPlatform {
  const raw = object(value);
  const hasQrFlag =
    (raw.id === 'whatsapp' || registrationChannels.some((id) => id === raw.id)) &&
    Object.hasOwn(raw, 'qr_available');
  const entry = strictObject(
    value,
    [
      'id',
      'name',
      'enabled',
      'configured',
      'state',
      'gateway_running',
      'error_message',
      'restart_generation',
      ...(hasQrFlag ? ['qr_available'] : []),
      'fields',
    ],
    'messaging platform'
  );
  const id = requiredString(entry.id, 'messaging platform id');
  if (!/^[a-z0-9][a-z0-9_-]{0,127}$/.test(id) || !Array.isArray(entry.fields)) {
    throw new Error('Oria returned an invalid messaging platform');
  }
  const fields = entry.fields.map(messagingField);
  if (new Set(fields.map((field) => field.key)).size !== fields.length) {
    throw new Error('Oria returned an invalid messaging platform');
  }
  return {
    id,
    name: requiredString(entry.name, 'messaging platform name'),
    enabled: requiredBoolean(entry.enabled, 'messaging platform enabled flag'),
    configured: requiredBoolean(entry.configured, 'messaging platform configured flag'),
    state: messagingState(entry.state),
    gatewayRunning: requiredBoolean(entry.gateway_running, 'messaging gateway state'),
    errorMessage: messagingError(entry.error_message),
    restartGeneration: messagingGeneration(entry.restart_generation),
    ...(hasQrFlag ? { qrAvailable: requiredBoolean(entry.qr_available, 'QR availability') } : {}),
    fields,
  };
}

export function messagingCatalog(
  value: unknown,
  requestedProfile: string
): OriaCoreMessagingCatalog {
  const response = strictObject(
    value,
    ['profile', 'platforms', 'pending_pairing_count'],
    'messaging catalog'
  );
  const profile = runtimeProfileName(response.profile, 'messaging catalog Profile');
  if (profile !== requestedProfile || !Array.isArray(response.platforms)) {
    throw new Error('Oria returned an invalid messaging catalog');
  }
  const platforms = response.platforms.map(messagingPlatform);
  if (new Set(platforms.map((platform) => platform.id)).size !== platforms.length) {
    throw new Error('Oria returned an invalid messaging catalog');
  }
  return {
    profile: publicProfile(profile),
    platforms,
    pendingPairingCount: nonNegativeInteger(
      response.pending_pairing_count,
      'messaging pending pairing count'
    ),
  };
}

const messagingPlatformIdPattern = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const messagingFieldIdPattern = /^[a-z][a-z0-9_]{0,127}$/;
const messagingRequestIdPattern = /^[0-9a-f]{16}$/;

function messagingGeneration(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !messagingRequestIdPattern.test(value)) {
    throw new Error('Oria returned an invalid messaging restart generation');
  }
  return value;
}

function hasMessagingControlCharacter(value: string): boolean {
  return [...value].some((character) => character.charCodeAt(0) < 32);
}

export function messagingInputProfile(value: unknown): string | null {
  if (value === null || publicNamedProfile(value)) return value;
  throw new Error('Invalid messaging mutation input');
}

function messagingInputPlatform(value: unknown): string {
  if (typeof value !== 'string' || !messagingPlatformIdPattern.test(value)) {
    throw new Error('Invalid messaging mutation input');
  }
  return value;
}

export function messagingPlatformTarget(value: unknown): {
  profile: string | null;
  platformId: string;
} {
  const invalid = () => new Error('Invalid messaging mutation input');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const input = value as Record<string, unknown>;
  const expected = ['platformId', 'profile'];
  const actual = Object.keys(input).sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw invalid();
  }
  return {
    profile: messagingInputProfile(input.profile),
    platformId: messagingInputPlatform(input.platformId),
  };
}

export function messagingRestartInput(value: unknown): OriaCoreMessagingRestartInput {
  const invalid = () => new Error('Invalid messaging mutation input');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const input = value as Record<string, unknown>;
  const expected = ['generation', 'platformId', 'profile'];
  const actual = Object.keys(input).sort();
  if (
    actual.length !== expected.length ||
    actual.some((key, index) => key !== expected[index]) ||
    typeof input.generation !== 'string' ||
    !messagingRequestIdPattern.test(input.generation)
  ) {
    throw invalid();
  }
  return {
    profile: messagingInputProfile(input.profile),
    platformId: messagingInputPlatform(input.platformId),
    generation: input.generation,
  };
}

export function messagingUpdateInput(value: unknown): OriaCoreMessagingUpdateInput {
  const invalid = () => new Error('Invalid messaging mutation input');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const input = value as Record<string, unknown>;
  const expected = ['clearFields', 'enabled', 'fields', 'platformId', 'profile'];
  if (Object.hasOwn(input, 'installDependencies')) {
    expected.push('installDependencies');
    expected.sort();
    if (typeof input.installDependencies !== 'boolean') throw invalid();
  }
  const actual = Object.keys(input).sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw invalid();
  }
  const profile = messagingInputProfile(input.profile);
  const platformId = messagingInputPlatform(input.platformId);
  if (input.enabled !== null && typeof input.enabled !== 'boolean') throw invalid();
  if (!input.fields || typeof input.fields !== 'object' || Array.isArray(input.fields)) {
    throw invalid();
  }
  const fields: Record<string, string> = {};
  for (const [fieldId, fieldValue] of Object.entries(input.fields)) {
    if (
      !messagingFieldIdPattern.test(fieldId) ||
      typeof fieldValue !== 'string' ||
      fieldValue.length > 16_384 ||
      fieldValue.includes('\0')
    ) {
      throw invalid();
    }
    fields[fieldId] = fieldValue;
  }
  if (
    !Array.isArray(input.clearFields) ||
    !input.clearFields.every(
      (fieldId): fieldId is string =>
        typeof fieldId === 'string' && messagingFieldIdPattern.test(fieldId)
    )
  ) {
    throw invalid();
  }
  const clearFields = [...input.clearFields];
  if (
    new Set(clearFields).size !== clearFields.length ||
    clearFields.some((fieldId) => Object.hasOwn(fields, fieldId))
  ) {
    throw invalid();
  }
  return {
    profile,
    platformId,
    enabled: input.enabled,
    fields,
    clearFields,
    ...(Object.hasOwn(input, 'installDependencies')
      ? { installDependencies: input.installDependencies as boolean }
      : {}),
  } as OriaCoreMessagingUpdateInput;
}

export function messagingPairingInput(value: unknown): OriaCorePairingRequest {
  const invalid = () => new Error('Invalid messaging mutation input');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const input = value as Record<string, unknown>;
  const expected = ['platform', 'profile', 'requestId', 'userId', 'userName'];
  const actual = Object.keys(input).sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw invalid();
  }
  const requestId = input.requestId;
  const userId = input.userId;
  const userName = input.userName;
  if (
    typeof requestId !== 'string' ||
    (requestId !== '' && !messagingRequestIdPattern.test(requestId)) ||
    typeof userId !== 'string' ||
    !userId ||
    userId.length > 256 ||
    hasMessagingControlCharacter(userId) ||
    (userName !== null &&
      (typeof userName !== 'string' ||
        userName.length > 160 ||
        hasMessagingControlCharacter(userName)))
  ) {
    throw invalid();
  }
  return {
    profile: messagingInputProfile(input.profile),
    platform: messagingInputPlatform(input.platform),
    requestId,
    userId,
    userName: userName as string | null,
  };
}

export function messagingMutationReceipt(
  value: unknown,
  requestedProfile: string,
  requestedPlatform: string
): OriaCoreMessagingMutationReceipt {
  const entry = strictObject(
    value,
    ['ok', 'profile', 'platform', 'generation'],
    'messaging mutation acknowledgement'
  );
  const profile = runtimeProfileName(entry.profile, 'messaging mutation Profile');
  const platform = requiredString(entry.platform, 'messaging mutation platform');
  const generation = messagingGeneration(entry.generation);
  if (
    entry.ok !== true ||
    profile !== requestedProfile ||
    platform !== requestedPlatform ||
    generation === null
  ) {
    throw new Error('Oria returned an invalid messaging mutation acknowledgement');
  }
  return { ok: true, profile: publicProfile(profile), platformId: platform, generation };
}

export function messagingTestReceipt(
  value: unknown,
  requestedProfile: string,
  requestedPlatform: string
): OriaCoreMessagingTestReceipt {
  const entry = strictObject(
    value,
    ['ok', 'profile', 'platform', 'state', 'message'],
    'messaging test acknowledgement'
  );
  const profile = runtimeProfileName(entry.profile, 'messaging test Profile');
  const platform = requiredString(entry.platform, 'messaging test platform');
  const message = requiredString(entry.message, 'messaging test message');
  if (
    typeof entry.ok !== 'boolean' ||
    profile !== requestedProfile ||
    platform !== requestedPlatform ||
    message.length > 240 ||
    /[\n\r\0]/.test(message) ||
    sensitiveMessagingError.test(message) ||
    credentialShapedMessagingValue.test(message)
  ) {
    throw new Error('Oria returned an invalid messaging test acknowledgement');
  }
  return {
    ok: entry.ok,
    profile: publicProfile(profile),
    platformId: platform,
    state: messagingState(entry.state),
    message,
  };
}

function messagingPairingRow(
  value: unknown,
  profile: string,
  pending: boolean
): OriaCorePairingRequest {
  const entry = strictObject(
    value,
    ['platform', 'request_id', 'user_id', 'user_name'],
    'messaging pairing row'
  );
  const requestId = stringValue(entry.request_id, 'messaging pairing request identity');
  const userId = requiredString(entry.user_id, 'messaging pairing user identity');
  const userName = optionalString(entry.user_name, 'messaging pairing user name');
  if (
    (pending ? !messagingRequestIdPattern.test(requestId) : requestId !== '') ||
    userId.length > 256 ||
    hasMessagingControlCharacter(userId) ||
    (userName !== null && (userName.length > 160 || hasMessagingControlCharacter(userName)))
  ) {
    throw new Error('Oria returned an invalid messaging pairing row');
  }
  return {
    profile: publicProfile(profile),
    platform: messagingInputPlatform(entry.platform),
    requestId,
    userId,
    userName,
  };
}

export function messagingPairingCatalog(
  value: unknown,
  requestedProfile: string
): OriaCoreMessagingPairingCatalog {
  const entry = strictObject(
    value,
    ['profile', 'pending', 'approved'],
    'messaging pairing catalog'
  );
  const profile = runtimeProfileName(entry.profile, 'messaging pairing Profile');
  if (
    profile !== requestedProfile ||
    !Array.isArray(entry.pending) ||
    !Array.isArray(entry.approved)
  ) {
    throw new Error('Oria returned an invalid messaging pairing catalog');
  }
  const pending = entry.pending.map((row) => messagingPairingRow(row, profile, true));
  const approved = entry.approved.map((row) => messagingPairingRow(row, profile, false));
  const identities = [...pending, ...approved].map(
    (row) => `${row.platform}\0${row.requestId}\0${row.userId}`
  );
  if (new Set(identities).size !== identities.length) {
    throw new Error('Oria returned an invalid messaging pairing catalog');
  }
  return { profile: publicProfile(profile), pending, approved };
}

export function pairingApprovalReceipt(
  value: unknown,
  request: OriaCorePairingRequest
): OriaCorePairingApprovalReceipt {
  const entry = strictObject(
    value,
    ['ok', 'profile', 'platform', 'request_id', 'user_id'],
    'messaging pairing approval acknowledgement'
  );
  const profile = runtimeProfileName(entry.profile, 'messaging pairing Profile');
  if (
    entry.ok !== true ||
    profile !== runtimeProfile(request.profile) ||
    entry.platform !== request.platform ||
    entry.request_id !== request.requestId ||
    entry.user_id !== request.userId
  ) {
    throw new Error('Oria returned an invalid messaging pairing approval acknowledgement');
  }
  return {
    ok: true,
    profile: publicProfile(profile),
    platform: request.platform,
    requestId: request.requestId,
    userId: request.userId,
  };
}

export function pairingRevokeReceipt(
  value: unknown,
  request: OriaCorePairingRequest
): OriaCorePairingRevokeReceipt {
  const entry = strictObject(
    value,
    ['ok', 'profile', 'platform', 'user_id'],
    'messaging pairing revoke acknowledgement'
  );
  const profile = runtimeProfileName(entry.profile, 'messaging pairing Profile');
  if (
    entry.ok !== true ||
    profile !== runtimeProfile(request.profile) ||
    entry.platform !== request.platform ||
    entry.user_id !== request.userId
  ) {
    throw new Error('Oria returned an invalid messaging pairing revoke acknowledgement');
  }
  return {
    ok: true,
    profile: publicProfile(profile),
    platform: request.platform,
    userId: request.userId,
  };
}

export function profileContextState(
  profiles: readonly OriaCoreUpstreamProfileSummary[],
  activeResponse: unknown
): OriaCoreProfileContextState {
  const activeEntry = object(activeResponse);
  const runtimeProfiles = profiles.map((profile) => profile.id);
  const orderedProfiles = [
    ...runtimeProfiles.filter((profile) => profile === 'default'),
    ...runtimeProfiles.filter((profile) => profile !== 'default'),
  ];
  const active = runtimeProfileName(activeEntry.active, 'active profile');
  if (!orderedProfiles.includes(active)) {
    throw new Error('Oria returned an invalid profile context');
  }
  return {
    activeProfile: publicProfile(active),
    profiles: orderedProfiles.map((profile) => ({
      name: profile === 'default' ? 'Default' : profile,
      profile: publicProfile(profile),
      isDefault: profile === 'default',
    })),
  };
}

export function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value) {
    throw new Error(`Oria returned an invalid ${field}`);
  }
  return value;
}

export function stringValue(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new Error(`Oria returned an invalid ${field}`);
  return value;
}

function requiredStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new Error(`Oria returned an invalid ${field}`);
  }
  return [...value];
}

function profileSessionIdentity(value: unknown, field: string): OriaCoreProfileSessionIdentity {
  const entry = object(value);
  const profile = profileName(entry.profile, `${field} profile`);
  return {
    profile: profile === 'default' ? null : profile,
    storedSessionId: requiredString(entry.stored_session_id, `${field} stored session id`),
  };
}

function profileHandoffContext(value: unknown): OriaCoreProfileHandoffContext {
  const entry = object(value);
  if (entry.schema_version !== 1) {
    throw new Error('Oria returned an invalid profile handoff context schema');
  }
  const attachments = Array.isArray(entry.attachments)
    ? entry.attachments.map((item) => {
        const attachment = object(item);
        return {
          id: requiredString(attachment.id, 'profile handoff attachment id'),
          filename: requiredString(attachment.filename, 'profile handoff attachment filename'),
        };
      })
    : null;
  if (!attachments) throw new Error('Oria returned invalid profile handoff attachments');
  return {
    schemaVersion: 1,
    objective: stringValue(entry.objective, 'profile handoff objective'),
    originalRequest: stringValue(entry.original_request, 'profile handoff original request'),
    facts: requiredStringArray(entry.facts, 'profile handoff facts'),
    decisions: requiredStringArray(entry.decisions, 'profile handoff decisions'),
    completed: requiredStringArray(entry.completed, 'profile handoff completed work'),
    remaining: requiredStringArray(entry.remaining, 'profile handoff remaining work'),
    risks: requiredStringArray(entry.risks, 'profile handoff risks'),
    workspace: profileName(entry.workspace, 'profile handoff workspace'),
    attachments,
  };
}

function optionalProfileSessionIdentity(
  value: unknown,
  field: string
): OriaCoreProfileSessionIdentity | undefined {
  if (value === undefined) return undefined;
  if (!Object.hasOwn(object(value), 'profile')) return undefined;
  try {
    return profileSessionIdentity(value, field);
  } catch {
    return undefined;
  }
}

function optionalProfileHandoffContext(value: unknown): OriaCoreProfileHandoffContext | undefined {
  if (value === undefined) return undefined;
  try {
    return profileHandoffContext(value);
  } catch {
    return undefined;
  }
}

const profileHandoffStatuses = new Set<OriaCoreProfileHandoffStatus>([
  'prepared',
  'committing',
  'committed',
  'cancelled',
  'recovery_required',
]);

function profileHandoffReceipt(value: unknown): OriaCoreProfileHandoffReceipt {
  const entry = object(value);
  const status = entry.status;
  const handoffOrdinal = entry.handoff_ordinal;
  if (!profileHandoffStatuses.has(status as OriaCoreProfileHandoffStatus)) {
    throw new Error('Oria returned an invalid profile handoff status');
  }
  if (
    typeof handoffOrdinal !== 'number' ||
    !Number.isInteger(handoffOrdinal) ||
    handoffOrdinal < 1
  ) {
    throw new Error('Oria returned an invalid profile handoff ordinal');
  }
  return {
    handoffId: requiredString(entry.handoff_id, 'profile handoff id'),
    workflowId: requiredString(entry.workflow_id, 'profile handoff workflow id'),
    handoffOrdinal,
    source: profileSessionIdentity(entry.source, 'profile handoff source'),
    targetProfile: profileName(entry.target_profile, 'profile handoff target profile'),
    target:
      entry.target === null ? null : profileSessionIdentity(entry.target, 'profile handoff target'),
    context: profileHandoffContext(entry.package_json),
    packageHash: requiredString(entry.package_hash, 'profile handoff package hash'),
    sourceRevision: requiredString(entry.source_revision, 'profile handoff source revision'),
    title: requiredString(entry.title, 'profile handoff title'),
    status: status as OriaCoreProfileHandoffStatus,
    error: profileName(entry.error, 'profile handoff error'),
    preparedAt: timestampString(entry.prepared_at),
    committingAt: timestampString(entry.committing_at),
    committedAt: timestampString(entry.committed_at),
    cancelledAt: timestampString(entry.cancelled_at),
    recoveryRequiredAt: timestampString(entry.recovery_required_at),
    archived: entry.archived === true,
    sourceTombstoneTitle: profileName(
      entry.source_tombstone_title,
      'profile handoff source tombstone title'
    ),
  };
}

export function profileHandoffTombstone(value: unknown): OriaCoreProfileHandoffTombstone {
  const entry = object(value);
  return {
    profile: profileName(entry.profile, 'profile handoff tombstone profile'),
    storedSessionId: requiredString(
      entry.stored_session_id,
      'profile handoff tombstone stored session id'
    ),
    title: profileName(entry.title, 'profile handoff tombstone title'),
    recordedAt: timestampString(entry.recorded_at),
  };
}

export function profileHandoffCatalog(value: unknown): OriaCoreProfileHandoffCatalog {
  const response = object(value);
  if (
    !Array.isArray(response.workflows) ||
    !Array.isArray(response.handoffs) ||
    !Array.isArray(response.tombstones)
  ) {
    throw new Error('Oria returned an invalid profile handoff catalog');
  }
  return {
    workflows: response.workflows.map(profileHandoffReceipt),
    handoffs: response.handoffs.map(profileHandoffReceipt),
    tombstones: response.tombstones.map(profileHandoffTombstone),
  };
}

export function profileHandoffReconcileResult(
  value: unknown
): OriaCoreProfileHandoffReconcileResult {
  const response = object(value);
  if (!Array.isArray(response.repaired) || !Array.isArray(response.recovery_required)) {
    throw new Error('Oria returned an invalid profile handoff reconciliation');
  }
  return {
    repaired: response.repaired.map(profileHandoffReceipt),
    recoveryRequired: response.recovery_required.map(profileHandoffReceipt),
  };
}

export function profileHandoffPreview(value: unknown): OriaCoreProfileHandoffPreview {
  const response = object(value);
  const entry = object(response.preview);
  const capabilities = object(entry.capabilities);
  const expiresAt = timestampString(entry.expires_at);
  if (
    typeof capabilities.profile_available !== 'boolean' ||
    typeof capabilities.same_workspace !== 'boolean' ||
    !expiresAt
  ) {
    throw new Error('Oria returned an invalid profile handoff preview');
  }
  return {
    previewToken: requiredString(entry.preview_token, 'profile handoff preview token'),
    workflowId: requiredString(entry.workflow_id, 'profile handoff workflow id'),
    source: profileSessionIdentity(entry.source, 'profile handoff source'),
    targetProfile: profileName(entry.target_profile, 'profile handoff target profile'),
    packageHash: requiredString(entry.package_hash, 'profile handoff package hash'),
    sourceRevision: requiredString(entry.source_revision, 'profile handoff source revision'),
    context: profileHandoffContext(entry.package),
    capabilities: {
      profileAvailable: capabilities.profile_available,
      sameWorkspace: capabilities.same_workspace,
    },
    expiresAt,
  };
}

function isOriaCoreMessageReaction(value: unknown): value is OriaCoreMessageReaction {
  const reaction = object(value);
  return (
    typeof reaction.emoji === 'string' &&
    reaction.emoji.trim().length > 0 &&
    (reaction.author === 'agent' || reaction.author === 'user') &&
    typeof reaction.at === 'number' &&
    Number.isFinite(reaction.at)
  );
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : [];
}

const approvalChoices = new Set<OriaCoreApprovalChoice>(['once', 'session', 'always', 'deny']);

export function approvalRecord(value: unknown): OriaCoreApprovalRecord | null {
  const entry = object(value);
  if (
    typeof entry.approval_id !== 'string' ||
    typeof entry.command !== 'string' ||
    typeof entry.description !== 'string' ||
    entry.status !== 'pending' ||
    typeof entry.created_at !== 'number' ||
    typeof entry.expires_at !== 'number' ||
    !Array.isArray(entry.choices) ||
    !entry.choices.every((choice): choice is OriaCoreApprovalChoice =>
      approvalChoices.has(choice as OriaCoreApprovalChoice)
    )
  )
    return null;
  return {
    approvalId: entry.approval_id,
    command: entry.command,
    description: entry.description,
    choices: entry.choices,
    createdAt: entry.created_at,
    expiresAt: entry.expires_at,
    status: 'pending',
    ...(typeof entry.tool_id === 'string' ? { toolId: entry.tool_id } : {}),
    ...(typeof entry.tool_name === 'string' ? { toolName: entry.tool_name } : {}),
    ...(typeof entry.cwd === 'string' ? { cwd: entry.cwd } : {}),
  };
}

export function approvalEventPayload(
  value: unknown,
  resolved: boolean
): Record<string, unknown> | null {
  const entry = object(value);
  const record = approvalRecord({ ...entry, status: 'pending' });
  if (!record) return null;
  const payload: Record<string, unknown> = {
    approval_id: record.approvalId,
    command: record.command,
    description: record.description,
    choices: record.choices,
    created_at: record.createdAt,
    expires_at: record.expiresAt,
    status: resolved ? entry.status : 'pending',
    ...(record.toolId ? { tool_id: record.toolId } : {}),
    ...(record.toolName ? { tool_name: record.toolName } : {}),
    ...(record.cwd ? { cwd: record.cwd } : {}),
  };
  if (!resolved) return payload;
  const terminalStatuses = new Set<OriaCoreApprovalTerminalStatus>([
    'approved_once',
    'approved_session',
    'approved_always',
    'denied',
    'timed_out',
    'interrupted',
    'cancelled',
  ]);
  if (!terminalStatuses.has(entry.status as OriaCoreApprovalTerminalStatus)) return null;
  const expectedChoice: Partial<Record<OriaCoreApprovalTerminalStatus, OriaCoreApprovalChoice>> = {
    approved_once: 'once',
    approved_session: 'session',
    approved_always: 'always',
    denied: 'deny',
  };
  const expected = expectedChoice[entry.status as OriaCoreApprovalTerminalStatus];
  if (expected) {
    if (entry.choice !== expected || !record.choices.includes(expected)) return null;
    payload.choice = expected;
  } else if (entry.choice !== null && entry.choice !== undefined) {
    return null;
  }
  return payload;
}

function semanticSummary(value: unknown): OriaCoreSemanticArchiveSummary | null {
  const entry = object(value);
  const state = entry.state;
  if (state !== 'committed' && state !== 'semantic_only' && state !== 'stale') return null;
  if (typeof entry.archive_id !== 'string') return null;
  return {
    state,
    archiveId: entry.archive_id,
    generatedAt: timestampString(entry.generated_at),
    purgeAfter: timestampString(entry.purge_after),
    retainSource: entry.retain_source === true,
    sourcePurgedAt: timestampString(entry.source_purged_at),
    staleReason: nullableString(entry.stale_reason),
    sourceMessageCount:
      typeof entry.source_message_count === 'number' ? entry.source_message_count : 0,
    cleanupError: nullableString(entry.cleanup_error ?? entry.source_cleanup_error),
    memorySyncState:
      typeof entry.memory_sync_state === 'string' ? entry.memory_sync_state : 'not_attempted',
    memorySyncError: nullableString(entry.memory_sync_error),
  };
}

export function semanticPreview(value: unknown): OriaCoreSemanticArchivePreview {
  const entry = object(value);
  if (typeof entry.preview_token !== 'string' || typeof entry.logical_session_id !== 'string') {
    throw new Error('Oria returned an invalid semantic archive preview');
  }
  return {
    previewToken: entry.preview_token,
    logicalSessionId: entry.logical_session_id,
    sourceSessionIds: stringArray(entry.source_session_ids),
    sourceMessageCount:
      typeof entry.source_message_count === 'number' ? entry.source_message_count : 0,
    content: object(entry.content),
    createdAt: timestampString(entry.created_at),
    expiresAt: timestampString(entry.expires_at),
    generatorProvider: nullableString(entry.generator_provider),
    generatorModel: nullableString(entry.generator_model),
    memorySyncState:
      typeof entry.memory_sync_state === 'string' ? entry.memory_sync_state : 'not_attempted',
    memorySyncError: nullableString(entry.memory_sync_error),
  };
}

export function semanticRecord(value: unknown, stateHint?: unknown): OriaCoreSemanticArchiveRecord {
  const entry = object(value);
  const summary = semanticSummary({ ...entry, state: stateHint ?? entry.state });
  if (!summary || typeof entry.logical_session_id !== 'string') {
    throw new Error('Oria returned an invalid semantic archive record');
  }
  return {
    ...summary,
    logicalSessionId: entry.logical_session_id,
    sourceSessionIds: stringArray(entry.source_session_ids),
    content: object(entry.content),
    generatorProvider: nullableString(entry.generator_provider),
    generatorModel: nullableString(entry.generator_model),
  };
}

export type OriaCorePublicSessionScope =
  | { workspaceKind: 'project'; projectId: string; cwd: string }
  | { workspaceKind: 'projectless'; projectId: null; cwd: null };

export function publicSessionScope(value: unknown, context: string): OriaCorePublicSessionScope {
  const entry = object(value);
  const kind = workspaceKind(entry.workspace_kind);
  const projectId = nullableString(entry.project_id);
  const cwd = nullableString(entry.cwd);
  const invalid = (reason: string): never => {
    throw new Error(
      `Oria ${context} has invalid desktop session scope (${reason}); the backend is out of date and requires repair`
    );
  };
  if (kind === 'project') {
    if (!cwd || !projectId) return invalid('invalid project workspace');
    return { workspaceKind: kind, projectId, cwd };
  }
  if (kind === 'projectless') {
    if (cwd || projectId) return invalid('invalid projectless workspace');
    return { workspaceKind: kind, projectId: null, cwd: null };
  }
  return invalid('missing workspace_kind');
}

export function sessionSummary(value: unknown): OriaCoreSessionSummary | null {
  const entry = object(value);
  const sessionId = entry.session_id ?? entry.id;
  const storedSessionId = entry.stored_session_id ?? entry.id ?? entry.session_id;
  if (typeof sessionId !== 'string' || typeof storedSessionId !== 'string') return null;
  const scope = publicSessionScope(entry, 'session list row');
  const handoffFrom = optionalProfileSessionIdentity(entry.handoff_from, 'profile handoff source');
  const handoffContext = optionalProfileHandoffContext(entry.handoff_context);
  return {
    sessionId,
    storedSessionId,
    parentSessionId: nullableString(entry.parent_session_id),
    title: nullableString(entry.title),
    ...scope,
    profile: nullableString(entry.profile) === 'default' ? null : nullableString(entry.profile),
    updatedAt: timestampString(entry.updated_at ?? entry.last_active ?? entry.started_at),
    pinned: entry.pinned === true,
    source: nullableString(entry.source),
    archived: entry.archived === true,
    semanticArchive: semanticSummary(entry.semantic_archive),
    ...(typeof entry.running === 'boolean' ? { running: entry.running } : {}),
    ...(typeof entry.workflow_id === 'string' && entry.workflow_id
      ? { workflowId: entry.workflow_id }
      : {}),
    ...(typeof entry.handoff_id === 'string' && entry.handoff_id
      ? { handoffId: entry.handoff_id }
      : {}),
    ...(handoffFrom ? { handoffFrom } : {}),
    ...(typeof entry.handoff_ordinal === 'number' &&
    Number.isInteger(entry.handoff_ordinal) &&
    entry.handoff_ordinal >= 0
      ? { handoffOrdinal: entry.handoff_ordinal }
      : {}),
    ...(handoffContext ? { handoffContext } : {}),
  };
}

export function createdSessionProfile(value: unknown, requestedProfile?: string): string | null {
  const profileName = object(object(value).info).profile_name;
  return typeof profileName === 'string' && profileName.trim()
    ? profileName.trim()
    : (requestedProfile ?? null);
}

const turnQueueSnapshotKeyMap: Readonly<Record<string, string>> = {
  stored_session_id: 'storedSessionId',
  pause_reason: 'pauseReason',
};
const turnQueueItemKeyMap: Readonly<Record<string, string>> = {
  queue_item_id: 'queueItemId',
  dispatch_token: 'dispatchToken',
  turn_id: 'turnId',
  created_at: 'createdAt',
  updated_at: 'updatedAt',
};

function mapTurnQueueKeys(
  value: unknown,
  keys: Readonly<Record<string, string>>,
  mapItems = false
): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  const mapped: Record<string, unknown> = {};
  for (const [key, entryValue] of Object.entries(value)) {
    const mappedKey = keys[key] ?? key;
    const mappedValue =
      mapItems && key === 'items' && Array.isArray(entryValue)
        ? entryValue.map((item) => mapTurnQueueKeys(item, turnQueueItemKeyMap))
        : entryValue;
    if (Object.hasOwn(mapped, mappedKey)) {
      mapped[`__duplicate_${key}`] = mappedValue;
    } else {
      mapped[mappedKey] = mappedValue;
    }
  }
  return mapped;
}

export function turnQueueSnapshot(value: unknown): OriaCoreTurnQueueSnapshot {
  return parseOriaCoreTurnQueueSnapshot(mapTurnQueueKeys(value, turnQueueSnapshotKeyMap, true));
}

export function projectRef(
  value: unknown,
  fallback?: OriaCoreProjectRef
): OriaCoreProjectRef | null {
  const entry = object(value);
  const id = typeof entry.id === 'string' ? entry.id : fallback?.id;
  const projectPath =
    typeof entry.path === 'string'
      ? entry.path
      : typeof entry.primary_path === 'string'
        ? entry.primary_path
        : fallback?.path;
  if (!id || !projectPath) return null;
  return {
    id,
    path: projectPath,
    profile: 'profile' in entry ? nullableString(entry.profile) : (fallback?.profile ?? null),
    isAuto:
      typeof entry.isAuto === 'boolean'
        ? entry.isAuto
        : typeof entry.is_auto === 'boolean'
          ? entry.is_auto
          : (fallback?.isAuto ?? false),
  };
}

export function projectSummary(value: unknown): OriaCoreProjectSummary | null {
  const ref = projectRef(value);
  const entry = object(value);
  const name = typeof entry.label === 'string' ? entry.label : entry.name;
  if (!ref || typeof name !== 'string') return null;
  return {
    ...ref,
    name,
    sessionCount:
      typeof entry.sessionCount === 'number'
        ? entry.sessionCount
        : typeof entry.session_count === 'number'
          ? entry.session_count
          : 0,
    lastActive: timestampString(entry.lastActive ?? entry.last_active),
  };
}

export function projectParams(ref: OriaCoreProjectRef): Record<string, unknown> {
  return {
    id: ref.id,
    path: ref.path,
    profile: ref.profile,
    is_auto: ref.isAuto,
  };
}

function exportMessage(value: unknown): Record<string, unknown> | null {
  const message = historyMessage(value);
  return message ? { ...message } : null;
}

export function sessionExportPayload(value: unknown): OriaCoreSessionExportPayload {
  const response = object(value);
  const entry = object(response.export);
  const session = object(entry.session);
  if (entry.schema_version !== 1 || typeof session.id !== 'string') {
    throw new Error('Oria returned an invalid session export');
  }
  const exportedAt = timestampString(entry.exported_at);
  if (!exportedAt) throw new Error('Oria returned an invalid session export timestamp');
  return {
    schemaVersion: 1,
    exportedAt,
    session: {
      id: session.id,
      title: nullableString(session.title),
      cwd: nullableString(session.cwd),
      profile: nullableString(session.profile),
      source: nullableString(session.source),
      startedAt: timestampString(session.started_at),
      updatedAt: timestampString(session.updated_at),
      archived: session.archived === true,
      pinned: session.pinned === true,
    },
    messages: Array.isArray(entry.messages)
      ? entry.messages
          .map(exportMessage)
          .filter((message): message is Record<string, unknown> => message !== null)
      : [],
  };
}

export function historyMessage(value: unknown): OriaCoreHistoryMessage | null {
  const entry = object(value);
  const role = entry.role;
  if (role !== 'user' && role !== 'assistant' && role !== 'system' && role !== 'tool') return null;
  const content = entry.content ?? entry.text ?? entry.context ?? '';
  const toolArgs =
    entry.args && typeof entry.args === 'object' && !Array.isArray(entry.args)
      ? (entry.args as Record<string, unknown>)
      : null;
  const metadata = object(entry.display_metadata);
  const reactions = Array.isArray(metadata.reactions)
    ? metadata.reactions.filter(isOriaCoreMessageReaction)
    : [];
  const turnId = typeof entry.turn_id === 'string' ? entry.turn_id : entry.turnId;
  return {
    role,
    content,
    ...(typeof entry.message_uid === 'string' ? { messageUid: entry.message_uid } : {}),
    ...(Array.isArray(entry.absorbed_message_uids)
      ? {
          absorbedMessageUids: entry.absorbed_message_uids.filter(
            (uid): uid is string => typeof uid === 'string'
          ),
        }
      : {}),
    ...(Array.isArray(entry.tool_call_uids)
      ? {
          toolCallUids: entry.tool_call_uids.filter(
            (uid): uid is string => typeof uid === 'string'
          ),
        }
      : {}),
    ...(typeof turnId === 'string' ? { turnId } : {}),
    ...(Number.isInteger(entry.segment) && Number(entry.segment) >= 0
      ? { segment: Number(entry.segment) }
      : {}),
    ...(typeof entry.source === 'string' ? { source: entry.source } : {}),
    ...(typeof entry.kind === 'string' ? { kind: entry.kind } : {}),
    ...(timestampString(entry.timestamp) ? { timestamp: timestampString(entry.timestamp)! } : {}),
    ...(typeof entry.tool_call_id === 'string' ? { tool_call_id: entry.tool_call_id } : {}),
    ...(typeof entry.tool_id === 'string' ? { toolId: entry.tool_id } : {}),
    ...(typeof entry.name === 'string' ? { toolName: entry.name } : {}),
    ...(typeof entry.context === 'string' ? { toolContext: entry.context } : {}),
    ...(toolArgs ? { toolArgs } : {}),
    ...('result' in entry ? { toolResult: entry.result } : {}),
    ...(entry.status === 'running' || entry.status === 'complete' || entry.status === 'error'
      ? { toolStatus: entry.status }
      : {}),
    ...(entry.is_error === true ? { is_error: true } : {}),
    ...('thinking' in entry ? { thinking: entry.thinking } : {}),
    ...('reasoning' in entry ? { reasoning: entry.reasoning } : {}),
    ...('reasoning_content' in entry ? { reasoning_content: entry.reasoning_content } : {}),
    ...('reasoning_details' in entry ? { reasoning_details: entry.reasoning_details } : {}),
    ...(Array.isArray(entry.toolCalls) ? { toolCalls: entry.toolCalls } : {}),
    ...(Array.isArray(entry.tool_calls) ? { tool_calls: entry.tool_calls } : {}),
    ...(Number.isInteger(entry.row_id) ? { rowId: Number(entry.row_id) } : {}),
    ...(typeof entry.display_kind === 'string' ? { display_kind: entry.display_kind } : {}),
    ...(reactions.length ? { reactions } : {}),
  };
}

const goalStatuses = new Set<OriaCoreGoalStatus>(['active', 'paused', 'done', 'cleared']);

function goalSnapshot(
  value: unknown,
  expectedLiveSessionId: string,
  publicSessionId: string,
  sessionAliases: readonly string[]
): OriaCoreGoalSnapshot {
  const entry = object(value);
  if (
    typeof entry.session_id !== 'string' ||
    ![expectedLiveSessionId, publicSessionId, ...sessionAliases].includes(entry.session_id) ||
    !goalStatuses.has(entry.status as OriaCoreGoalStatus)
  ) {
    throw new Error('Oria returned a malformed goal snapshot');
  }
  if (
    typeof entry.objective !== 'string' ||
    typeof entry.turns_used !== 'number' ||
    !Number.isInteger(entry.turns_used) ||
    entry.turns_used < 0 ||
    typeof entry.max_turns !== 'number' ||
    !Number.isInteger(entry.max_turns) ||
    entry.max_turns < 1 ||
    (entry.paused_reason != null && typeof entry.paused_reason !== 'string')
  ) {
    throw new Error('Oria returned a malformed goal snapshot');
  }
  return {
    sessionId: publicSessionId,
    objective: entry.objective,
    status: entry.status as OriaCoreGoalStatus,
    turnsUsed: entry.turns_used,
    maxTurns: entry.max_turns,
    pausedReason: (entry.paused_reason as string | null | undefined) ?? null,
  };
}

export function goalCommandReceipt(
  value: unknown,
  expectedLiveSessionId: string,
  publicSessionId: string,
  sessionAliases: readonly string[] = []
): OriaCoreGoalCommandReceipt {
  const response = object(value);
  return {
    goal:
      response.goal === null
        ? null
        : goalSnapshot(response.goal, expectedLiveSessionId, publicSessionId, sessionAliases),
    notice:
      typeof response.notice === 'string'
        ? response.notice
        : typeof response.output === 'string'
          ? response.output
          : '',
  };
}

export function goalSetReceipt(
  value: unknown,
  expectedLiveSessionId: string,
  publicSessionId: string,
  sessionAliases: readonly string[] = []
): OriaCoreGoalSetReceipt {
  const response = object(value);
  // Canonical busy refusals are exec receipts and leave the old goal intact.
  // A new/drafted goal is accepted only with its send directive and kickoff.
  if (
    response.type !== 'send' ||
    typeof response.message !== 'string' ||
    !response.message.trim()
  ) {
    throw new Error(
      typeof response.output === 'string' && response.output.trim()
        ? response.output
        : 'Oria returned a malformed goal kickoff prompt'
    );
  }
  const receipt = goalCommandReceipt(
    response,
    expectedLiveSessionId,
    publicSessionId,
    sessionAliases
  );
  if (!receipt.goal) throw new Error('Oria returned a malformed goal snapshot');
  return {
    ...receipt,
    goal: receipt.goal,
    kickoffPrompt: typeof response.message === 'string' ? response.message : '',
  };
}

const permissionModeIds = new Set<OriaCorePermissionModeId>([
  'default',
  'accept_edits',
  'dont_ask',
]);

function permissionModeId(value: unknown): OriaCorePermissionModeId | null {
  return typeof value === 'string' && permissionModeIds.has(value as OriaCorePermissionModeId)
    ? (value as OriaCorePermissionModeId)
    : null;
}

export function permissionModeState(value: unknown): OriaCorePermissionModeState {
  const response = object(value);
  const currentModeId = permissionModeId(response.current_mode_id ?? response.currentModeId);
  const rawRows = response.available_modes ?? response.availableModes;
  if (!currentModeId || !Array.isArray(rawRows)) {
    throw new Error('Oria returned a malformed permission mode state');
  }
  const availableModes = rawRows.map((row) => {
    const entry = object(row);
    const id = permissionModeId(entry.id);
    if (!id || typeof entry.name !== 'string' || typeof entry.description !== 'string') {
      throw new Error('Oria returned a malformed permission mode state');
    }
    return { id, name: entry.name, description: entry.description };
  });
  if (!availableModes.some((mode) => mode.id === currentModeId)) {
    throw new Error('Oria returned a malformed permission mode state');
  }
  const executionPolicy = response.execution_policy ?? response.executionPolicy;
  if (
    executionPolicy !== undefined &&
    executionPolicy !== null &&
    !['strict', 'balanced', 'trusted', 'full-auto'].includes(String(executionPolicy))
  ) {
    throw new Error('Oria returned a malformed execution policy');
  }
  return {
    currentModeId,
    availableModes,
    ...(typeof executionPolicy === 'string'
      ? {
          executionPolicy: executionPolicy as NonNullable<
            OriaCorePermissionModeState['executionPolicy']
          >,
        }
      : {}),
  };
}

export function modelProvider(
  payload: ReturnType<typeof parseOriaCoreModelProviderPayload>
): OriaCoreModelProvider {
  return {
    slug: payload.slug,
    name: payload.name,
    source: payload.source,
    configured: payload.configured,
    authenticated: payload.authenticated,
    available: payload.available,
    current: payload.current,
    userDefined: payload.user_defined,
    authKind: payload.auth_kind,
    warning: payload.warning,
    ...(payload.custom_config
      ? {
          customConfig: {
            baseUrl: payload.custom_config.base_url,
            apiMode: payload.custom_config.api_mode,
            defaultModel: payload.custom_config.default_model,
            models: [...payload.custom_config.models],
            discovery: payload.custom_config.discovery,
          },
        }
      : {}),
    models: payload.models.map((model) => ({
      provider: model.provider,
      model: model.model,
      name: model.name,
      featured: model.featured,
      supportsFast: model.supports_fast,
      supportsReasoning: model.supports_reasoning,
      ...(model.reasoning_efforts ? { reasoningEfforts: model.reasoning_efforts } : {}),
      contextWindow: model.context_window,
      inputPrice: model.input_price,
      outputPrice: model.output_price,
      warning: model.warning,
    })),
  };
}

export function modelCatalog(
  payload: ReturnType<typeof parseOriaCoreModelCatalogPayload> & { session_fast?: unknown }
): OriaCoreModelCatalog & { sessionFast?: boolean } {
  return {
    profile: publicProfile(payload.profile),
    current: payload.current ? { ...payload.current } : null,
    ...(payload.session_reasoning_effort
      ? { sessionReasoningEffort: payload.session_reasoning_effort }
      : {}),
    ...(typeof payload.session_fast === 'boolean' ? { sessionFast: payload.session_fast } : {}),
    sessionCurrent: payload.session_current ? { ...payload.session_current } : null,
    deferred: payload.deferred ? { ...payload.deferred } : null,
    providers: payload.providers.map(modelProvider),
    refreshedAt: payload.refreshed_at,
  };
}

export function advancedModelSettings(
  payload: ReturnType<typeof parseOriaCoreAdvancedModelSettingsPayload>
): OriaCoreAdvancedModelSettings {
  return {
    profile: publicProfile(payload.profile),
    auxiliary: {
      main: { ...payload.auxiliary.main },
      tasks: payload.auxiliary.tasks.map((task) => ({
        task: task.task,
        provider: task.provider,
        model: task.model,
        baseUrl: task.base_url,
      })),
    },
    moa: {
      defaultPreset: payload.moa.default_preset,
      activePreset: payload.moa.active_preset,
      presetCount: payload.moa.preset_count,
      enabledPresetCount: payload.moa.enabled_preset_count,
      defaultPresetComplete: payload.moa.default_preset_complete,
      enabled: payload.moa.enabled,
      aggregator: { ...payload.moa.aggregator },
      referenceModelCount: payload.moa.reference_model_count,
    },
  };
}

export function profileCopyResult(
  payload: ReturnType<typeof parseOriaCoreProfileCopyPayload>,
  requestedProviders: string[]
) {
  const expected = new Set(requestedProviders);
  const returned = new Set(payload.providers.map(({ provider }) => provider));
  if (
    expected.size !== requestedProviders.length ||
    returned.size !== payload.providers.length ||
    expected.size !== returned.size ||
    [...returned].some((provider) => !expected.has(provider))
  ) {
    throw new Error('Oria returned mismatched Profile model copy providers');
  }
  return {
    providers: payload.providers.map((provider) => ({
      provider: provider.provider,
      ok: provider.ok,
      credentialEffect: provider.credential_effect,
      ...(provider.error ? { error: provider.error } : {}),
    })),
    continuousSync: payload.continuous_sync,
  };
}

export const desktopReadMethod = {
  terminal: 'terminal.read.respond',
  preview: 'preview.read.respond',
  previewAct: 'preview.act.respond',
  window: 'window.read.respond',
} as const satisfies Record<OriaCoreDesktopReadKind, OriaCoreRpcMethod>;

const WORKSPACE_FILE_SCAN_MAX_ENTRIES = 500;
const WORKSPACE_FILE_SCAN_HIDDEN = /^\./;

/**
 * Read-only directory listing for the composer's `@file` reference popover.
 *
 * Scoped to the session's native cwd; `prefix` selects a subfolder to browse
 * (`''` = workspace root) and filters children when it carries a partial name
 * tail. Never follows `..`, symlinks-to-outside stay unexpanded (entries are
 * reported as leaves), and dotfiles stay hidden — this mirrors the gateway's
 * own `@file:` resolution which is workspace-relative.
 */
export async function listSessionWorkspaceFiles(
  root: string,
  prefix: string
): Promise<Array<{ relativePath: string; isDirectory: boolean }>> {
  const normalizedPrefix = prefix.replace(/\\/g, '/').replace(/^\/+/, '');
  const segments = normalizedPrefix.split('/').filter((segment) => segment.length > 0);
  if (segments.some((segment) => segment === '..')) return [];

  // A trailing `/` means "list this folder"; otherwise the last segment is a
  // partial name filter against its parent's children.
  const browsing = normalizedPrefix.endsWith('/') || segments.length === 0;
  const filterSegment = browsing ? null : (segments.pop() as string);
  const dirSegments = segments;

  const resolvedRoot = path.resolve(root);
  const targetDir = path.resolve(resolvedRoot, ...dirSegments);
  if (targetDir !== resolvedRoot && !targetDir.startsWith(`${resolvedRoot}${path.sep}`)) {
    return [];
  }

  let entries: Array<{ name: string; isDirectory: boolean }>;
  try {
    entries = (await readdir(targetDir, { withFileTypes: true })).map((entry) => ({
      name: entry.name,
      isDirectory: entry.isDirectory(),
    }));
  } catch {
    return [];
  }

  const results: Array<{ relativePath: string; isDirectory: boolean }> = [];
  const lowerFilter = filterSegment?.toLowerCase() ?? null;
  for (const entry of entries) {
    if (WORKSPACE_FILE_SCAN_HIDDEN.test(entry.name)) continue;
    if (lowerFilter && !entry.name.toLowerCase().includes(lowerFilter)) continue;
    results.push({
      relativePath: [...dirSegments, entry.name].join('/'),
      isDirectory: entry.isDirectory,
    });
    if (results.length >= WORKSPACE_FILE_SCAN_MAX_ENTRIES) break;
  }
  results.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.relativePath.localeCompare(b.relativePath);
  });
  return results.slice(0, WORKSPACE_FILE_SCAN_MAX_ENTRIES);
}
