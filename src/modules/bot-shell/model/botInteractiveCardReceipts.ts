import type { BotDraft, GroupDraft } from './botInteractiveCards';
import type { BotGroupRoom } from './groupTypes';
import type { BotCardView } from './types';

export const BOT_DRAFT_RECEIPTS_STORAGE_KEY = 'oria:bot-draft-receipts:v1';
const MAX_STORED_RECEIPTS = 400;

export type DraftConfirmation =
  | { kind: 'bot'; profile: string | null; name: string; confirmedAt?: number }
  | { kind: 'group'; id: string | null; name: string; confirmedAt?: number };

export interface ReconciledBotReceipt {
  profile: string | null;
  name: string;
  source: 'receipt' | 'live-roster';
  removed: boolean;
}

export interface ReconciledGroupReceipt {
  id: string | null;
  name: string;
  source: 'receipt' | 'live-roster';
  removed: boolean;
}

interface StoredReceiptPayload {
  version: 1;
  entries: Record<string, DraftConfirmation>;
}

function stableHash64(source: string): string {
  let first = 2166136261;
  let second = 5381;
  for (let index = 0; index < source.length; index++) {
    const code = source.charCodeAt(index);
    first = Math.imul(first ^ code, 16777619);
    second = Math.imul(second, 33) ^ code;
  }
  return (first >>> 0).toString(16).padStart(8, '0') + (second >>> 0).toString(16).padStart(8, '0');
}

export function normalizeBotProfileKey(value: string | null | undefined): string {
  return value?.trim().replace(/^@/, '').toLocaleLowerCase() ?? '';
}

function normalizeGroupName(value: string | null | undefined): string {
  return value?.trim().toLocaleLowerCase() ?? '';
}

function normalizeGroupMemberToken(value: string | null | undefined): string {
  return value?.trim().replace(/^@/, '').toLocaleLowerCase() ?? '';
}

export function isDurableReceiptKey(key: string | null | undefined): key is string {
  if (typeof key !== 'string') return false;
  const trimmed = key.trim();
  if (!trimmed) return false;
  return !trimmed.startsWith('undefined:') && !trimmed.startsWith('null:');
}

export function botDraftFingerprintKey(
  sessionId: string | null | undefined,
  draft: BotDraft
): string | undefined {
  const scope = sessionId?.trim();
  if (!scope) return undefined;
  const source = JSON.stringify([
    'bot-draft',
    scope,
    draft.name ?? '',
    draft.displayName ?? '',
    draft.description ?? '',
    draft.soul ?? '',
    draft.model ?? '',
    draft.provider ?? '',
    draft.shape ?? '',
    draft.color ?? '',
  ]);
  return `bot:${scope}:${stableHash64(source)}`;
}

export function groupDraftFingerprintKey(
  sessionId: string | null | undefined,
  draft: GroupDraft
): string | undefined {
  const scope = sessionId?.trim();
  if (!scope) return undefined;
  const source = JSON.stringify([
    'group-draft',
    scope,
    draft.name ?? '',
    draft.purpose ?? '',
    draft.members ?? [],
    draft.routing ?? 'lead',
    draft.lead ?? '',
  ]);
  return `group:${scope}:${stableHash64(source)}`;
}

function resolveStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function parseDraftConfirmation(value: unknown): DraftConfirmation | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  const name = typeof candidate.name === 'string' ? candidate.name.trim() : '';
  if (!name) return null;
  const confirmedAt =
    typeof candidate.confirmedAt === 'number' && Number.isFinite(candidate.confirmedAt)
      ? candidate.confirmedAt
      : undefined;
  if (candidate.kind === 'bot') {
    const profile =
      candidate.profile === null
        ? null
        : typeof candidate.profile === 'string'
          ? candidate.profile.trim() || null
          : undefined;
    if (profile === undefined) return null;
    return { kind: 'bot', profile, name, ...(confirmedAt !== undefined ? { confirmedAt } : {}) };
  }
  if (candidate.kind === 'group') {
    const id =
      candidate.id === null
        ? null
        : typeof candidate.id === 'string'
          ? candidate.id.trim() || null
          : undefined;
    if (id === undefined) return null;
    return { kind: 'group', id, name, ...(confirmedAt !== undefined ? { confirmedAt } : {}) };
  }
  return null;
}

export function readBotDraftReceipts(storage?: Storage | null): Record<string, DraftConfirmation> {
  const target = resolveStorage(storage);
  if (!target) return {};
  try {
    const raw = target.getItem(BOT_DRAFT_RECEIPTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<StoredReceiptPayload> | null;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !parsed.entries ||
      typeof parsed.entries !== 'object'
    )
      return {};
    const result: Record<string, DraftConfirmation> = {};
    for (const [key, entry] of Object.entries(parsed.entries)) {
      if (!isDurableReceiptKey(key)) continue;
      const valid = parseDraftConfirmation(entry);
      if (valid) result[key] = valid;
    }
    return result;
  } catch {
    return {};
  }
}

function pruneReceiptEntries(
  entries: Record<string, DraftConfirmation>
): Record<string, DraftConfirmation> {
  const pairs = Object.entries(entries);
  if (pairs.length <= MAX_STORED_RECEIPTS) return entries;
  pairs.sort(([, a], [, b]) => (b.confirmedAt ?? 0) - (a.confirmedAt ?? 0));
  return Object.fromEntries(pairs.slice(0, MAX_STORED_RECEIPTS));
}

export function saveBotDraftReceipt(
  keys: readonly (string | undefined)[],
  confirmation: DraftConfirmation,
  storage?: Storage | null
): Record<string, DraftConfirmation> {
  const durableKeys = [...new Set(keys.filter(isDurableReceiptKey))];
  const existing = readBotDraftReceipts(storage);
  if (!durableKeys.length) return existing;
  const stamped: DraftConfirmation = {
    ...confirmation,
    confirmedAt: confirmation.confirmedAt ?? Date.now(),
  };
  const next = pruneReceiptEntries({
    ...existing,
    ...Object.fromEntries(durableKeys.map((key) => [key, stamped])),
  });
  const target = resolveStorage(storage);
  if (target) {
    try {
      const payload: StoredReceiptPayload = { version: 1, entries: next };
      target.setItem(BOT_DRAFT_RECEIPTS_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Storage quota or restricted storage must never break confirmation UI.
    }
  }
  return next;
}

export function subscribeBotDraftReceipts(
  listener: (next: Record<string, DraftConfirmation>) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== BOT_DRAFT_RECEIPTS_STORAGE_KEY) return;
    listener(readBotDraftReceipts());
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}

export function lookupDraftConfirmation<K extends DraftConfirmation['kind']>(
  confirmations: Readonly<Record<string, DraftConfirmation>> | undefined,
  keys: readonly (string | undefined)[],
  kind: K
): Extract<DraftConfirmation, { kind: K }> | undefined {
  if (!confirmations) return undefined;
  for (const key of keys) {
    if (!key) continue;
    const entry = confirmations[key];
    if (entry?.kind === kind) return entry as Extract<DraftConfirmation, { kind: K }>;
  }
  return undefined;
}

export function isBotAlreadyExistsError(cause: unknown, formattedMessage?: string): boolean {
  const raw = cause instanceof Error ? cause.message : String(cause ?? '');
  if (/\b(?:name|profile(?: (?:named )?['"][a-z0-9_-]+['"])?) already exists\b/i.test(raw)) {
    return true;
  }
  const formatted = formattedMessage ?? '';
  return (
    formatted.includes('此 Bot ID 已被使用') || formatted.includes('This Bot ID is already in use')
  );
}

export function reconcileBotDraftCard({
  persistedReceipt,
  localCreated,
  everSeenLive,
  allCards,
  loading,
  initialName,
  initialSlug,
  isEdited,
}: {
  persistedReceipt?: Extract<DraftConfirmation, { kind: 'bot' }>;
  localCreated: { profile: string | null; name: string } | null;
  everSeenLive: boolean;
  allCards?: readonly BotCardView[];
  loading?: boolean;
  initialName: string;
  initialSlug: string;
  isEdited: boolean;
}): ReconciledBotReceipt | null {
  const hasRoster = Array.isArray(allCards);
  const directBots = hasRoster
    ? allCards.filter(
        (card) =>
          card.kind === 'direct' &&
          !card.sessionId &&
          typeof card.profile === 'string' &&
          card.profile.trim().length > 0
      )
    : [];
  // Chief ('default') is always present once the live Bot catalog has loaded.
  const rosterHydrated = hasRoster && !loading && allCards.length > 0;
  const activeReceipt = localCreated ?? persistedReceipt;

  if (activeReceipt) {
    const targetKey = normalizeBotProfileKey(activeReceipt.profile);
    const liveMatch = targetKey
      ? directBots.find((card) => normalizeBotProfileKey(card.profile) === targetKey)
      : undefined;
    if (liveMatch) {
      return {
        profile: liveMatch.profile,
        name: liveMatch.displayName?.trim() || activeReceipt.name,
        source: 'receipt',
        removed: false,
      };
    }
    const removed = Boolean(targetKey) && rosterHydrated && (!localCreated || everSeenLive);
    return {
      profile: activeReceipt.profile,
      name: activeReceipt.name,
      source: 'receipt',
      removed,
    };
  }

  if (!isEdited && hasRoster && allCards.length > 0 && initialSlug) {
    const targetKey = normalizeBotProfileKey(initialSlug);
    const liveMatch = directBots.find((card) => normalizeBotProfileKey(card.profile) === targetKey);
    if (liveMatch) {
      return {
        profile: liveMatch.profile,
        name: liveMatch.displayName?.trim() || initialName || initialSlug,
        source: 'live-roster',
        removed: false,
      };
    }
  }

  return null;
}

function roomMemberMatchesTarget(room: BotGroupRoom, target: string): boolean {
  const normalizedTarget = normalizeGroupMemberToken(target);
  if (!normalizedTarget) return false;
  return (room.members ?? []).some((member) => {
    const tokens = [member.profile, member.handle, member.display_name, member.member_id]
      .map((value) => normalizeGroupMemberToken(value))
      .filter(Boolean);
    if (tokens.includes(normalizedTarget)) return true;
    const isChiefMember = tokens.includes('default') || tokens.includes('chief');
    if (isChiefMember && (normalizedTarget === 'chief' || normalizedTarget === 'default')) {
      return true;
    }
    return false;
  });
}

function matchLiveGroupForDraft(
  liveRooms: readonly BotGroupRoom[],
  draft: GroupDraft
): BotGroupRoom | undefined {
  const targetName = normalizeGroupName(draft.name);
  if (!targetName) return undefined;
  const sameNameRooms = liveRooms.filter((room) => normalizeGroupName(room.name) === targetName);
  if (!sameNameRooms.length) return undefined;

  const draftTargets = [
    ...new Set(
      (draft.members ?? []).map((member) => normalizeGroupMemberToken(member)).filter(Boolean)
    ),
  ];
  if (!draftTargets.length) {
    return sameNameRooms.length === 1 ? sameNameRooms[0] : undefined;
  }

  const exactMemberMatches = sameNameRooms.filter((room) =>
    draftTargets.every((target) => roomMemberMatchesTarget(room, target))
  );
  if (exactMemberMatches.length === 1) return exactMemberMatches[0];
  if (exactMemberMatches.length > 1) {
    return [...exactMemberMatches].sort(
      (a, b) => (b.updated_at || b.created_at || 0) - (a.updated_at || a.created_at || 0)
    )[0];
  }

  if (sameNameRooms.length === 1) {
    const room = sameNameRooms[0];
    const matchedCount = draftTargets.filter((target) =>
      roomMemberMatchesTarget(room, target)
    ).length;
    if (matchedCount >= Math.min(2, draftTargets.length)) return room;
  }

  return undefined;
}

export function reconcileGroupDraftCard({
  persistedReceipt,
  localCreated,
  everSeenLive,
  groups,
  available,
  loading,
  draft,
  isEdited,
}: {
  persistedReceipt?: Extract<DraftConfirmation, { kind: 'group' }>;
  localCreated: { id: string | null; name: string } | null;
  everSeenLive: boolean;
  groups?: readonly BotGroupRoom[];
  available?: boolean;
  loading?: boolean;
  draft: GroupDraft;
  isEdited: boolean;
}): ReconciledGroupReceipt | null {
  const hasGroups = Array.isArray(groups);
  const liveRooms = hasGroups ? groups.filter((room) => !room.disbanded_at) : [];
  const rosterHydrated = hasGroups && available !== false && !loading;
  const activeReceipt = localCreated ?? persistedReceipt;

  if (activeReceipt) {
    if (activeReceipt.id && hasGroups) {
      const exactRoom = groups.find((room) => room.room_id === activeReceipt.id);
      if (exactRoom && !exactRoom.disbanded_at) {
        return {
          id: exactRoom.room_id,
          name: exactRoom.name?.trim() || activeReceipt.name,
          source: 'receipt',
          removed: false,
        };
      }
      if (exactRoom?.disbanded_at) {
        return {
          id: exactRoom.room_id,
          name: exactRoom.name?.trim() || activeReceipt.name,
          source: 'receipt',
          removed: true,
        };
      }
    }
    const removed = Boolean(activeReceipt.id) && rosterHydrated && (!localCreated || everSeenLive);
    return {
      id: activeReceipt.id,
      name: activeReceipt.name,
      source: 'receipt',
      removed,
    };
  }

  if (!isEdited && liveRooms.length > 0) {
    const matched = matchLiveGroupForDraft(liveRooms, draft);
    if (matched) {
      return {
        id: matched.room_id,
        name: matched.name?.trim() || draft.name?.trim() || '',
        source: 'live-roster',
        removed: false,
      };
    }
  }

  return null;
}
