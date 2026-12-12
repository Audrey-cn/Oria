export interface OriaCoreProfileCapabilities {
  richProfiles: boolean;
  botModeProtocol: boolean;
  uiMeta: boolean;
  profileAssets: boolean;
  preferredSession: boolean;
}

export interface OriaCoreUpstreamProfileSummary {
  id: string;
  path: string;
  isDefault: boolean;
  model: string | null;
  provider: string | null;
  description: string;
  displayName: string;
  skillCount: number;
  hasAvatar: boolean;
  uiMeta: Record<string, unknown>;
  uiMetaRevisions: Record<string, number>;
  lastSessionId: string | null;
  preferredSessionId: string | null;
  preferredSessionResolvedId?: string;
  workerPresent: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalid(field: string, expectation: string): never {
  throw new Error(`Oria Core profiles.list ${field} ${expectation}`);
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function optionalDisplayString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function sessionId(value: unknown, field: 'id' | 'resolved_id' = 'id'): string | null {
  if (!isRecord(value)) return null;
  const id = value[field];
  return typeof id === 'string' && id.length > 0 ? id : null;
}

function revisionMap(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, number] =>
        typeof entry[1] === 'number' && Number.isInteger(entry[1]) && entry[1] >= 0
    )
  );
}

function parseProfileRow(
  value: unknown,
  index: number,
  seenIds: Set<string>
): OriaCoreUpstreamProfileSummary {
  const field = `response.profiles[${index}]`;
  if (!isRecord(value)) invalid(field, 'must be an object');

  if (
    typeof value.name !== 'string' ||
    !/^(?:default|[a-z0-9][a-z0-9_-]{0,63})$/.test(value.name)
  ) {
    invalid(`${field}.name`, 'must be a canonical Profile ID');
  }
  if (seenIds.has(value.name)) {
    invalid(`${field}.name`, `duplicates Profile ID "${value.name}"`);
  }
  seenIds.add(value.name);

  if (typeof value.path !== 'string') invalid(`${field}.path`, 'must be a string');
  if (typeof value.is_default !== 'boolean') {
    invalid(`${field}.is_default`, 'must be a boolean');
  }
  if (value.is_default !== (value.name === 'default')) {
    invalid(`${field}.is_default`, 'must agree with the canonical Profile ID');
  }
  if (
    typeof value.skill_count !== 'number' ||
    !Number.isInteger(value.skill_count) ||
    value.skill_count < 0
  ) {
    invalid(`${field}.skill_count`, 'must be a non-negative integer');
  }
  if (typeof value.has_avatar !== 'boolean') {
    invalid(`${field}.has_avatar`, 'must be a boolean');
  }
  const preferredSession =
    sessionId(value.canonical_session) !== null ? value.canonical_session : value.preferred_session;
  const preferredSessionResolvedId = sessionId(preferredSession, 'resolved_id');

  return {
    id: value.name,
    path: value.path,
    isDefault: value.is_default,
    model: optionalString(value.model),
    provider: optionalString(value.provider),
    description: optionalDisplayString(value.description),
    displayName: optionalDisplayString(value.display_name),
    skillCount: value.skill_count,
    hasAvatar: value.has_avatar,
    uiMeta: isRecord(value.ui_meta) ? { ...value.ui_meta } : {},
    uiMetaRevisions: revisionMap(value.ui_meta_revisions),
    lastSessionId: sessionId(value.last_session),
    preferredSessionId: sessionId(preferredSession),
    ...(preferredSessionResolvedId ? { preferredSessionResolvedId } : {}),
    workerPresent: sessionId(value.worker_session) !== null,
  };
}

export function parseOriaCoreProfilesList(value: unknown): {
  profiles: OriaCoreUpstreamProfileSummary[];
  capabilities: OriaCoreProfileCapabilities;
} {
  if (!isRecord(value)) invalid('response', 'must be an object');
  if (!Array.isArray(value.profiles)) invalid('response.profiles', 'must be an array');

  const rows = value.profiles;
  const seenIds = new Set<string>();
  const profiles = rows.map((row, index) => parseProfileRow(row, index, seenIds));

  return {
    profiles,
    capabilities: {
      richProfiles: true,
      botModeProtocol: value.bot_mode_protocol === true,
      uiMeta: rows.every((row) => isRecord(row) && isRecord(row.ui_meta_revisions)),
      profileAssets: rows.every((row) => isRecord(row) && typeof row.has_avatar === 'boolean'),
      preferredSession: rows.some(
        (row) =>
          isRecord(row) &&
          (Object.prototype.hasOwnProperty.call(row, 'canonical_session') ||
            Object.prototype.hasOwnProperty.call(row, 'preferred_session'))
      ),
    },
  };
}
