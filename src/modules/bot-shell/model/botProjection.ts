import { formatGatewayTurnError } from '../../../shared/lib/oria-core/gatewayTurnErrors';
import { toolFileChanges } from './botFileChanges';
import { toolArtifactPaths } from '../../../shared/lib/localArtifacts';
import { isBotGroupConversation } from '../../../shared/lib/sessionOwnership';
import { assistantMessageDisplayText } from '../../../shared/utils/assistantMessageDisplayText';
import { botShellVisiblePrompt } from '../hooks/useBotShellPromptContext';
import type {
  BotCardView,
  BotConversationMetadata,
  BotHistoryMessage,
  BotMessage,
  BotProfile,
  BotProjectionInput,
  BotSession,
  BotScope,
  BotToolStep,
} from './types';

export const botProfileKey = (profile: string | null): string =>
  profile === null ? 'default' : `profile:${profile}`;
const time = (value: string | null | undefined): number => {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
};
const recentFirst = (a: BotSession, b: BotSession) =>
  time(b.updatedAt) - time(a.updatedAt) || a.sessionId.localeCompare(b.sessionId);

export const isBotGroup = (value: BotConversationMetadata): boolean =>
  isBotGroupConversation(value);

const isOpenBotSession = (session: BotSession): boolean =>
  session.workspaceKind === 'projectless' &&
  !session.archived &&
  !['tool', 'kanban', 'cron'].includes(session.source ?? '');

/** Backend identity survives renames; legacy profiles retain title-based selection. */
export function selectBotThread(
  sessions: readonly BotSession[],
  profile: string | null,
  groupProfile = false,
  canonicalOnly = false
): BotSession | null {
  const candidates = sessions
    .filter(
      (session) =>
        session.profile === profile &&
        (groupProfile || !isBotGroup(session)) &&
        isOpenBotSession(session)
    )
    .sort(recentFirst);
  if (!groupProfile)
    for (const session of candidates) {
      const { canonicalSessionId, canonicalSessionResolvedId } = session as BotSession & {
        canonicalSessionId?: string;
        canonicalSessionResolvedId?: string;
      };
      const identities = [canonicalSessionId, canonicalSessionResolvedId].filter(Boolean);
      const canonical = candidates.find(
        (candidate) =>
          identities.includes(candidate.sessionId) || identities.includes(candidate.storedSessionId)
      );
      // Compression tips can have a lineage parent while remaining the canonical DM.
      if (canonical) return canonical;
    }
  const eligible = candidates.filter((session) => !session.parentSessionId);
  if (groupProfile) return eligible[0] ?? null;
  const canonical = eligible.find((session) => session.title === 'Bot Chat');
  // Hermes injects native Bot messaging tools only for this exact session title.
  if (canonicalOnly || profile === null || profile.toLowerCase() === 'default')
    return canonical ?? null;
  return canonical ?? eligible[0] ?? null;
}

export function linkedBotProfileSessions(
  sessions: readonly BotSession[],
  profile: BotProfile
): BotSession[] {
  const group = isBotGroup(profile);
  if (!group && (profile.profile === null || profile.profile.toLowerCase() === 'default')) {
    const canonical = selectBotThread(sessions, profile.profile, false);
    return canonical ? [canonical] : [];
  }
  return sessions.filter(
    (session) =>
      session.profile === profile.profile &&
      (group || !isBotGroup(session)) &&
      isOpenBotSession(session)
  );
}

export function projectBotCards({
  profiles,
  sessions,
  routines = [],
  runningSessionIds = [],
  previews = {},
}: BotProjectionInput): BotCardView[] {
  const running = new Set(runningSessionIds);
  const profileCards: BotCardView[] = profiles.map((profile) => {
    const linked = linkedBotProfileSessions(sessions, profile).sort(recentFirst);
    const latest = linked[0];
    const jobs = routines
      .filter((routine) => routine.profile === profile.profile)
      .sort((a, b) => time(b.updatedAt) - time(a.updatedAt) || a.id.localeCompare(b.id));
    const latestRoutine = jobs[0];
    const timestamps = [
      ...linked.map((session) => session.updatedAt),
      ...jobs.map((job) => job.updatedAt ?? null),
    ].filter((value): value is string => !!value && time(value) > 0);
    return {
      id: botProfileKey(profile.profile),
      kind: isBotGroup(profile) ? 'group' : 'direct',
      profile: profile.profile,
      displayName:
        (profile.profile === null || profile.profile === 'default') &&
        (!profile.name.trim() || profile.name.trim().toLowerCase() === 'default')
          ? 'Oria'
          : profile.name,
      subtitle:
        (time(latestRoutine?.updatedAt) > time(latest?.updatedAt) ? latestRoutine?.name : '') ||
        (latest && previews[latest.sessionId]) ||
        (latest?.title && latest.title.trim() !== 'Bot Chat' ? latest.title : '') ||
        latestRoutine?.name ||
        profile.description ||
        '',
      updatedAt: timestamps.sort((a, b) => time(b) - time(a))[0] ?? null,
      running: linked.some((session) => running.has(session.sessionId)),
      linkedSessionCount: linked.length,
      linkedRoutineCount: jobs.length,
    };
  });
  const groupCards: BotCardView[] = sessions
    .filter(
      (session) =>
        isBotGroup(session) &&
        isOpenBotSession(session) &&
        !session.parentSessionId &&
        !profiles.some((profile) => profile.profile === session.profile && isBotGroup(profile))
    )
    .map((session) => ({
      id: `group:${session.sessionId}`,
      kind: 'group',
      sessionId: session.sessionId,
      profile: session.profile,
      displayName: session.title || session.participants?.join(', ') || session.sessionId,
      subtitle: previews[session.sessionId] || '',
      updatedAt: session.updatedAt,
      running: running.has(session.sessionId),
      linkedSessionCount: 1,
      linkedRoutineCount: 0,
    }));
  return [...profileCards, ...groupCards].sort(
    (a, b) =>
      time(b.updatedAt) - time(a.updatedAt) ||
      a.displayName.localeCompare(b.displayName) ||
      a.id.localeCompare(b.id)
  );
}

export function filterBotCards(
  cards: readonly BotCardView[],
  query: string,
  scope: BotScope = 'all'
): BotCardView[] {
  const search = query.trim().toLocaleLowerCase();
  return cards.filter(
    (card) =>
      (scope === 'all' || card.kind === (scope === 'groups' ? 'group' : 'direct')) &&
      (!search || `${card.displayName}\n${card.subtitle}`.toLocaleLowerCase().includes(search))
  );
}

const isRoutineDigest = (message: { source?: string; kind?: string }): boolean =>
  /^(routine|cron|scheduled|digest)([.:_-]|$)/i.test(`${message.kind ?? ''}`) ||
  /^(routine|cron|scheduled)([.:_-]|$)/i.test(message.source ?? '');

export const isBotDigest = (message: { role?: string; source?: string; kind?: string }): boolean =>
  message.role === 'system' || isRoutineDigest(message);

export function botMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string')
          return part.text;
        return '';
      })
      .filter(Boolean)
      .join('\n');
  return '';
}

const INTERNAL_CALLBACK_ENVELOPE_RE =
  /^\[(?:IMPORTANT:\s*Background process|ASYNC DELEGATION (?:BATCH COMPLETE|TASK FAILED|COMPLETE)|BACKGROUND (?:TASK|PROCESS) COMPLETE|DELEGATION (?:COMPLETE|RESULT)|MESSAGE_AGENT REPLY)\b/i;
const BACKGROUND_HEARTBEAT_RE = /^\[Background process\s+\S+\s+heartbeat\s+#\d+/i;

function isInterBotDirectMessage(message: BotHistoryMessage): boolean {
  const text = botMessageText(message.content).trim();
  return /^Message from\s+(?:🤖\s*)?\S+/i.test(text);
}

function internalHistoryMessage(message: BotHistoryMessage): boolean {
  const typed = message as BotHistoryMessage & { displayKind?: string; display_kind?: string };
  const kinds = [typed.displayKind, typed.display_kind].filter(
    (kind): kind is string => typeof kind === 'string'
  );
  // Keep Bot-to-Bot DMs visible when opening a teammate's private conversation.
  if (
    kinds.some((kind) => /^internal_notification$/i.test(kind)) &&
    isInterBotDirectMessage(message)
  ) {
    return false;
  }
  return kinds.some((kind) =>
    /^(?:hidden|internal(?:[._:-].*)?|(?:async[._:-])?callback(?:[._:-].*)?|async_delegation_complete|process_complete)$/i.test(
      kind
    )
  );
}

function historyRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Only display textual sidecars; opaque provider state is not useful process evidence. */
function processText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(processText).filter(Boolean).join('\n\n');
  const entry = historyRecord(value);
  if (typeof entry.text === 'string') return entry.text;
  if (typeof entry.thinking === 'string') return entry.thinking;
  return entry.summary ? processText(entry.summary) : '';
}

function joinedReasoning(values: readonly string[]): string {
  const texts = values.filter((text) => text.trim());
  return texts
    .filter(
      (text, index) =>
        !texts.some(
          (other, otherIndex) =>
            other.includes(text) &&
            (other.length > text.length || (other === text && otherIndex < index))
        )
    )
    .join('\n\n');
}

function toolStatus(value: unknown, error = false): BotToolStep['status'] {
  if (error || value === 'error' || value === 'failed') return 'error';
  return value === 'running' ? 'running' : 'complete';
}

function assistantToolSteps(message: BotHistoryMessage, index: number): BotToolStep[] {
  return [...(message.tool_calls ?? []), ...(message.toolCalls ?? [])].flatMap(
    (value, callIndex) => {
      const call = historyRecord(value);
      const fn = historyRecord(call.function);
      const name = fn.name ?? call.name ?? call.toolName;
      if (typeof name !== 'string' || !name.trim()) return [];
      const identity =
        call.id ?? call.toolCallId ?? call.tool_call_id ?? message.toolCallUids?.[callIndex];
      const id =
        typeof identity === 'string' && identity.trim()
          ? identity
          : `history:call:${message.rowId ?? index}:${callIndex}`;
      const summary = processText(call.summary).trim();
      const changes = toolFileChanges(name, fn.arguments ?? call.arguments ?? call.args);
      return [
        {
          id,
          name,
          ...(changes ? { changes } : {}),
          status: toolStatus(call.status, call.is_error === true),
          ...(summary ? { summary } : {}),
        },
      ];
    }
  );
}

export function projectBotHistory(history: readonly BotHistoryMessage[]): BotMessage[] {
  const projected: BotMessage[] = [];
  let pendingPaths: string[] = [];
  let pendingReasoning: string[] = [];
  const pendingTools = new Map<string, BotToolStep>();
  const turnTools = new Map<string, BotToolStep>();
  let lastAssistant: BotMessage | undefined;
  let turnId: string | undefined;

  const addTool = (step: BotToolStep) => {
    const known = turnTools.get(step.id);
    if (known) {
      if (step.name !== 'tool') known.name = step.name;
      if (step.changes) known.changes = step.changes;
      if (step.summary) known.summary = step.summary;
      if (step.status === 'error' || (known.status !== 'error' && step.status === 'complete'))
        known.status = step.status;
    } else turnTools.set(step.id, step);
    pendingTools.set(step.id, turnTools.get(step.id)!);
  };
  const attachPending = (assistant: BotMessage | undefined) => {
    if (assistant) {
      if (pendingPaths.length)
        assistant.artifactPaths = [
          ...new Set([...(assistant.artifactPaths ?? []), ...pendingPaths]),
        ];
      const reasoning = joinedReasoning([assistant.reasoning ?? '', ...pendingReasoning]);
      if (reasoning) assistant.reasoning = reasoning;
      if (pendingTools.size)
        assistant.toolSteps = [
          ...new Map([
            ...(assistant.toolSteps ?? []).map((step) => [step.id, step] as const),
            ...pendingTools,
          ]).values(),
        ];
    }
    pendingPaths = [];
    pendingReasoning = [];
    pendingTools.clear();
  };
  const endTurn = (endOfHistory = false) => {
    // A confirmed output can be the only assistant-side record in a turn.
    // Keep unscoped intermediate tool receipts out of neighbouring replies.
    if (
      !lastAssistant &&
      ((turnId && pendingPaths.length) ||
        (endOfHistory &&
          (pendingPaths.length ||
            pendingTools.size ||
            pendingReasoning.some((value) => value.trim()))))
    ) {
      lastAssistant = {
        id: turnId ? `history:output:${turnId}` : `history:in-progress:${history.length}`,
        ...(turnId ? { turnId } : {}),
        role: 'assistant',
        text: '',
        kind: 'chat',
      };
      projected.push(lastAssistant);
    }
    attachPending(lastAssistant);
    lastAssistant = undefined;
    turnTools.clear();
    turnId = undefined;
  };

  for (const [index, message] of history.entries()) {
    if (internalHistoryMessage(message)) continue;
    const content = botMessageText(message.content);
    let text = content;
    if (message.role === 'user') {
      text = botShellVisiblePrompt(content);
      const body = text.trimStart();
      if (INTERNAL_CALLBACK_ENVELOPE_RE.test(body) || BACKGROUND_HEARTBEAT_RE.test(body)) continue;
    } else if (message.role === 'assistant') {
      text = assistantMessageDisplayText(content);
    }
    if (message.role === 'user' || (message.turnId && turnId && message.turnId !== turnId))
      endTurn();
    if (message.turnId) turnId = message.turnId;
    if (message.role === 'tool') {
      const id =
        message.toolId ||
        message.tool_call_id ||
        message.toolCallUids?.[0] ||
        `history:tool:${message.rowId ?? index}`;
      const result = historyRecord(message.toolResult);
      const status = toolStatus(
        message.toolStatus ?? result.status,
        message.is_error === true || result.is_error === true || !!result.error
      );
      const name = message.toolName || turnTools.get(id)?.name;
      const summary = (
        message.toolContext || processText(message.toolResult ?? message.content)
      ).trim();
      const changes = toolFileChanges(
        name || '',
        message.toolArgs,
        message.toolResult ?? message.content
      );
      addTool({
        id,
        name: name || 'tool',
        status,
        ...(summary ? { summary } : {}),
        ...(changes ? { changes } : {}),
      });
      if (turnTools.get(id)?.status === 'complete')
        pendingPaths.push(
          ...toolArtifactPaths({
            name,
            args: message.toolArgs,
            result: message.toolResult ?? message.content,
          })
        );
      continue;
    }
    if (message.role === 'assistant') {
      pendingReasoning.push(
        ...[
          message.thinking,
          message.reasoning,
          message.reasoning_content,
          message.reasoning_details,
        ].map(processText)
      );
      assistantToolSteps(message, index).forEach(addTool);
    }
    if (!text.trim() && (message.role !== 'assistant' || !pendingPaths.length)) continue;
    const projectedMessage: BotMessage = {
      id: `history:${message.rowId ?? index}`,
      ...(message.messageUid !== undefined ? { messageUid: message.messageUid } : {}),
      ...(message.absorbedMessageUids !== undefined
        ? { absorbedMessageUids: [...message.absorbedMessageUids] }
        : {}),
      ...(message.turnId !== undefined ? { turnId: message.turnId } : {}),
      ...(message.segment !== undefined ? { segment: message.segment } : {}),
      role: message.role,
      text,
      timestamp: message.timestamp,
      kind: isBotDigest(message) ? 'digest' : 'chat',
      ...(isBotDigest(message)
        ? { digestSource: isRoutineDigest(message) ? 'routine' : 'system' }
        : {}),
    };
    if (message.role === 'assistant') {
      attachPending(projectedMessage);
      lastAssistant = projectedMessage;
    }
    projected.push(projectedMessage);
  }
  endTurn(true);
  return projected;
}

/** Keep transport rows intact for reconciliation, per-card identities and local deletion. */
export function coalesceBotTurns(messages: readonly BotMessage[]) {
  const groups: BotMessage[][] = [];
  let turnId: string | undefined;
  for (const message of messages) {
    const group = groups.at(-1);
    const previous = group?.at(-1);
    if (
      group &&
      previous?.role === 'assistant' &&
      message.role === 'assistant' &&
      (previous.kind ?? 'chat') === 'chat' &&
      (message.kind ?? 'chat') === 'chat' &&
      !(
        message.id === 'streaming' &&
        !message.text.trim() &&
        !message.toolSteps?.length &&
        !message.reasoning
      ) &&
      !(turnId && message.turnId && turnId !== message.turnId)
    ) {
      group.push(message);
      turnId ??= message.turnId;
    } else {
      groups.push([message]);
      turnId = message.turnId;
    }
  }
  return groups.map((parts) => {
    const first = parts[0];
    if (parts.length === 1) return { message: first, parts };
    const tools = new Map<string, BotToolStep>();
    for (const part of parts) {
      for (const step of part.toolSteps ?? []) {
        const previous = tools.get(step.id);
        // A later status-only update can refer to an earlier write with a diff.
        tools.set(step.id, previous ? { ...previous, ...step } : step);
      }
    }
    return {
      parts,
      message: {
        ...first,
        text: parts
          .map((part) => part.text)
          .filter(Boolean)
          .join('\n\n'),
        reasoning: joinedReasoning(parts.map((part) => part.reasoning ?? '')),
        toolSteps: [...tools.values()],
        artifactPaths: [...new Set(parts.flatMap((part) => part.artifactPaths ?? []))],
        timestamp: parts.at(-1)?.timestamp ?? first.timestamp,
        pending: parts.some((part) => part.pending),
      },
    };
  });
}

type AssistantPart = Pick<BotMessage, 'text' | 'toolSteps'>;

// Older history has no explicit narration marker. Only suppress short, standalone
// tool introductions. Position alone cannot distinguish an update from a result.
function isToolIntroduction(text: string) {
  const line = text.trim();
  if (line.length > 58 || !/[:：]$/u.test(line)) return false;
  if (/失败|错误|异常|风险|警告|无法|未能|尚未|拒绝|超时|阻塞|缺少|需要|不能|不可|注意/u.test(line))
    return false;
  return /^(?:我)?(?:先|再|接下来)(?:查|看|检查|核对|读取|检索|搜索|探测|补|运行|验证|确认)[\p{L}\p{N} ]*[:：]$/u.test(
    line
  );
}

/** Keep stable indexes for interactive cards, copy, preview deduplication and speech. */
export function botAssistantDisplayParts(parts: readonly AssistantPart[], language: string) {
  const texts = parts.map(
    ({ text }) => formatGatewayTurnError(text, language) ?? assistantMessageDisplayText(text)
  );
  if (texts.length < 2 || !parts.some((part) => part.toolSteps?.length)) return texts;
  const last = texts.findLastIndex((text) => text.trim());
  for (let i = 0; i < last; i++) {
    if (parts[i].toolSteps?.some((step) => step.status === 'error')) continue;
    if (isToolIntroduction(texts[i])) texts[i] = '';
  }
  return texts;
}

export function visibleBotAssistantText(parts: readonly AssistantPart[], language = 'zh'): string {
  return botAssistantDisplayParts(parts, language)
    .filter((text) => text.trim())
    .join('\n\n');
}
