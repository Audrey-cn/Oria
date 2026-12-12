import type { BotGroupEvent, BotGroupState } from './groupTypes';

export type GroupTurnIntent = 'discussion' | 'task';

const discussionIntent =
  /\b(?:brainstorm|discuss|debate|ideate|opinions?|thoughts|what do you think|how (?:can|could|do|might|should) (?:we|i)|how to|should we|whether to|pros and cons|benefits of|trade-?offs)\b|脑暴|头脑风暴|探讨|讨论|聊聊|看法|觉得|利弊|各抒己见/i;
const explicitDelivery =
  /\b(?:then|and|please|can you|could you|would you)\s+(?:actually\s+)?(?:implement|fix|debug|run|fetch|research|verify|deliver|save|export|edit|update|patch|build|deploy)\b|(?:然后|接着|并且?|之后)\s*(?:请|帮我)?\s*(?:把[^。！？\n]{1,24})?(?:实现|修复|调试|运行|执行|抓取|搜索|生成|产出|交付|保存|导出|写入|修改|更新)/i;
const artifactDelivery =
  /\b(?:prepare|write|create|generate|produce)\s+(?:(?!to\b)[\w-]+\s+){0,4}(?:report|spreadsheet|patch|memo|file|document|script)\b/i;
const taskIntent =
  /\b(?:implement|fix|debug|run|execute|fetch|retrieve|research|verify|inspect|write|rewrite|create|generate|produce|deliver|save|export|edit|update|patch|build|deploy|refactor|install|reproduce|test)\b|\b(?:find|look up|collect)\s+(?:the (?:latest|current)|data|sources|records)\b|实现|修复|排查|调试|运行|执行|抓取|获取|搜集|查一下|生成|产出|交付|保存|导出|写入|写(?:一份|个|一个)|修改|更新|部署|重构|安装|验证/i;

export function classifyGroupTurnIntent(prompt: string): GroupTurnIntent {
  const text = prompt.normalize('NFKC').trim();
  if (explicitDelivery.test(text)) return 'task';
  if (artifactDelivery.test(text) && !/^how (?:do|can|could|should|to)\b/i.test(text))
    return 'task';
  if (discussionIntent.test(text)) return 'discussion';
  return taskIntent.test(text) ? 'task' : 'discussion';
}

export const GROUP_STALL_BUDGET = 2;

export interface GroupConvergenceState {
  readonly intent: GroupTurnIntent;
  readonly phase: 'active' | 'awaiting_user';
  readonly remainingMemberIds: readonly string[];
  readonly consecutiveStallRounds: number;
  readonly toolExecutions: ReadonlySet<string>;
  readonly artifactChanges: ReadonlySet<string>;
  readonly completedItems: ReadonlySet<string>;
  readonly checklist: ReadonlyMap<string, boolean>;
  readonly hasLeadChecklist: boolean;
}

export interface GroupConvergenceRound {
  memberIds?: readonly string[];
  toolExecutions?: readonly string[];
  artifactChanges?: readonly string[];
  checklist?: Readonly<Record<string, boolean>>;
  /** The lead's whole-request checklist, including outstanding work. */
  leadChecklist?: Readonly<Record<string, boolean>>;
}

type ConvergenceReason = 'perspectives_collected' | 'checklist_complete' | 'stall_budget';

export type GroupConvergenceDecision =
  | { action: 'DELEGATE'; memberIds?: readonly string[] }
  | { action: 'CONVERGE_DONE'; reason: ConvergenceReason }
  | { action: 'AWAITING_USER' };

export function createGroupConvergence(
  intent: GroupTurnIntent,
  relevantMemberIds: readonly string[] = []
): GroupConvergenceState {
  return {
    intent,
    phase: 'active',
    remainingMemberIds: [...new Set(relevantMemberIds)],
    consecutiveStallRounds: 0,
    toolExecutions: new Set(),
    artifactChanges: new Set(),
    completedItems: new Set(),
    checklist: new Map(),
    hasLeadChecklist: false,
  };
}

export function evaluateGroupConvergence(state: GroupConvergenceState): GroupConvergenceDecision {
  if (state.phase === 'awaiting_user') return { action: 'AWAITING_USER' };
  if (state.intent === 'discussion') {
    return state.remainingMemberIds.length
      ? { action: 'DELEGATE', memberIds: state.remainingMemberIds }
      : { action: 'CONVERGE_DONE', reason: 'perspectives_collected' };
  }
  if (state.hasLeadChecklist && [...state.checklist.values()].every(Boolean))
    return { action: 'CONVERGE_DONE', reason: 'checklist_complete' };
  if (state.consecutiveStallRounds >= GROUP_STALL_BUDGET)
    return { action: 'CONVERGE_DONE', reason: 'stall_budget' };
  return { action: 'DELEGATE' };
}

export function recordGroupConvergenceRound(
  state: GroupConvergenceState,
  round: GroupConvergenceRound
): GroupConvergenceState {
  if (evaluateGroupConvergence(state).action !== 'DELEGATE') return state;
  if (state.intent === 'discussion') {
    const heard = new Set(round.memberIds);
    return {
      ...state,
      remainingMemberIds: state.remainingMemberIds.filter((id) => !heard.has(id)),
    };
  }
  const toolExecutions = new Set([...state.toolExecutions, ...(round.toolExecutions ?? [])]);
  const artifactChanges = new Set([...state.artifactChanges, ...(round.artifactChanges ?? [])]);
  const checklist = new Map(state.checklist);
  const completedItems = new Set(state.completedItems);
  for (const items of [round.checklist, round.leadChecklist]) {
    for (const [id, complete] of Object.entries(items ?? {})) {
      checklist.set(id, complete);
      if (complete) completedItems.add(id);
    }
  }
  const advanced =
    toolExecutions.size > state.toolExecutions.size ||
    artifactChanges.size > state.artifactChanges.size ||
    completedItems.size > state.completedItems.size;
  return {
    ...state,
    toolExecutions,
    artifactChanges,
    checklist,
    completedItems,
    hasLeadChecklist: state.hasLeadChecklist || Object.keys(round.leadChecklist ?? {}).length > 0,
    consecutiveStallRounds: advanced ? 0 : state.consecutiveStallRounds + 1,
  };
}

export function recordGroupConvergenceSummary(state: GroupConvergenceState): GroupConvergenceState {
  return evaluateGroupConvergence(state).action === 'CONVERGE_DONE'
    ? { ...state, phase: 'awaiting_user' }
    : state;
}

const contextTag = 'oria-bot-delegation-context';
const supervisorMarker = 'Oria group supervisor v1';
const progressMarker = 'ORIA_GROUP_PROGRESS ';
const sourceOpening = `<${contextTag}>\n${supervisorMarker} `;
const sourceClosing = `\n</${contextTag}>`;

const taskGuidance = [
  'For a routing-only turn, use the gateway assignment format. The following rules apply to work turns.',
  'Take the next concrete step toward the original request. Delegate with a teammate handle only when they have a specific next action.',
  `End your reply with one line: ${progressMarker}{"tools":[],"artifacts":[],"checklist":{}}`,
  'Report only fresh tool executions (unique execution IDs or identifiable receipts) and changed artifacts (path plus revision or exact change). Use stable checklist IDs mapped to true for verified complete and false for outstanding. Leave unknown or unchanged evidence empty.',
  'The lead may also include "leadChecklist" with the entire request checklist including outstanding items. Keep it grounded in verified results. The supervisor closes after the checklist is complete or two consecutive batches without fresh evidence.',
].join('\n');

const discussionGuidance = [
  'This is a discussion. Choose only relevant perspectives when routing.',
  'If answering as a participant, give one concise perspective and avoid teammate mentions. The lead will synthesize once after the perspectives.',
].join('\n');

function supervisionContext(kind: string, instructions: string) {
  return `${sourceOpening}${kind}\n${instructions}${sourceClosing}`;
}

type SupervisorSource =
  | { kind: GroupTurnIntent }
  | { kind: 'work' | 'close'; rootSeq: number; previousToolObserved: boolean };

function readSource(event: BotGroupEvent): SupervisorSource | null {
  if (event.kind !== 'message.user' || event.actor.kind !== 'user' || event.actor.id !== 'desktop')
    return null;
  const text = event.payload.text;
  if (typeof text !== 'string' || !text.endsWith(sourceClosing)) return null;
  const start = text.lastIndexOf(sourceOpening);
  if (start < 0) return null;
  const headerStart = start + sourceOpening.length;
  const headerEnd = text.indexOf('\n', headerStart);
  const header = text.slice(headerStart, headerEnd);
  if (start > 0 && text.slice(start - 2, start) === '\n\n') {
    return header === 'discussion' || header === 'task' ? { kind: header } : null;
  }
  if (start !== 0) return null;
  const match = /^(work|close) (\d+)( tool-observed)?$/.exec(header);
  if (!match) return null;
  const rootSeq = Number(match[2]);
  if (!Number.isSafeInteger(rootSeq) || rootSeq < 1 || rootSeq >= event.seq) return null;
  return {
    kind: match[1] === 'work' ? 'work' : 'close',
    rootSeq,
    previousToolObserved: !!match[3],
  };
}

export function isGroupSupervisorDispatch(event: BotGroupEvent): boolean {
  const source = readSource(event);
  return source?.kind === 'work' || source?.kind === 'close';
}

function supervisorLead(state: BotGroupState | null | undefined) {
  const context = state?.context;
  if (!state || context?.routing !== 'lead') return undefined;
  return state.room.members.find(
    (member) =>
      member.member_id === context.lead_member_id &&
      /^[a-z0-9][a-z0-9._:-]*$/i.test(member.handle ?? '')
  );
}

export function groupConvergencePrompt(text: string, state: BotGroupState | null | undefined) {
  if (!supervisorLead(state)) return text;
  const intent = classifyGroupTurnIntent(text);
  const guided = `${text}\n\n${supervisionContext(intent, intent === 'task' ? taskGuidance : discussionGuidance)}`;
  // Preserve the gateway's existing message size limit.
  return new TextEncoder().encode(guided).length <= 64 * 1024 ? guided : text;
}

function readProgress(text: string): Record<string, unknown> {
  const line = text.trimEnd().split('\n').at(-1);
  if (!line?.startsWith(progressMarker) || line.length > 16_384) return {};
  try {
    const value: unknown = JSON.parse(line.slice(progressMarker.length));
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function checklistEntries(value: unknown): [string, boolean][] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.entries(value).filter(
    (entry): entry is [string, boolean] => !!entry[0].trim() && typeof entry[1] === 'boolean'
  );
}

function evidenceIds(value: unknown): string[] {
  return Array.isArray(value)
    ? value.flatMap((id) => (typeof id === 'string' && id.trim() ? [id.trim()] : []))
    : [];
}

export function groupMemberDisplayText(text: string): string {
  const trimmed = text.trimEnd();
  const start = trimmed.lastIndexOf('\n') + 1;
  const progress = readProgress(text);
  return ['tools', 'artifacts', 'checklist', 'leadChecklist'].some((key) => key in progress)
    ? trimmed.slice(0, start).trimEnd()
    : text;
}

function latestRoomInput(events: readonly BotGroupEvent[]) {
  return events.findLast(
    (event) => event.kind === 'message.user' || event.kind === 'room.stop_requested'
  );
}

export function groupSupervisorIsOpen(
  state: BotGroupState | null,
  events: readonly BotGroupEvent[]
) {
  const latest = latestRoomInput(events);
  const source = latest && readSource(latest);
  return !!source && source.kind !== 'close' && !!supervisorLead(state);
}

/** A live tool sample is positive evidence. Short executions can fall between polls. */
export function observedGroupToolSource(
  state: BotGroupState | null,
  events: readonly BotGroupEvent[]
): string | undefined {
  const latest = latestRoomInput(events);
  const source = latest && readSource(latest);
  if (!latest || (source?.kind !== 'task' && source?.kind !== 'work')) return undefined;
  const hasTool = state?.driver_status?.member_activity?.some(
    (activity) =>
      !!activity.tool &&
      activity.status === 'running' &&
      activity.thread_id === latest.payload.thread_id &&
      typeof activity.started_at === 'number' &&
      activity.started_at >= latest.created_at
  );
  return hasTool ? latest.event_id : undefined;
}

function settledRound(
  events: readonly BotGroupEvent[],
  messages: ReadonlyMap<string, BotGroupEvent>,
  leadId: string
): GroupConvergenceRound {
  const members = new Set<string>();
  const tools: string[] = [];
  const artifacts: string[] = [];
  const checklist = new Map<string, boolean>();
  let leadChecklist: Record<string, boolean> | undefined;
  const assignment = events.find((event) => event.kind === 'room.assignment');
  for (const event of events) {
    const member = event.payload.member_id;
    if (
      typeof member !== 'string' ||
      (assignment && event.payload.task_id === assignment.payload.task_id)
    )
      continue;
    if (['turn.settled', 'turn.failed', 'turn.cancelled'].includes(event.kind)) members.add(member);
    if (event.kind !== 'turn.settled' || event.payload.passed === true) continue;
    const message = messages.get(String(event.payload.message_event_id ?? ''));
    if (
      message?.actor.kind !== 'member' ||
      message.seq >= event.seq ||
      message.payload.discussion_event_id !== event.payload.discussion_event_id ||
      message?.payload.member_id !== member ||
      typeof message.payload.text !== 'string'
    )
      continue;
    const progress = readProgress(message.payload.text);
    tools.push(...evidenceIds(progress.tools));
    artifacts.push(...evidenceIds(progress.artifacts));
    for (const [id, complete] of checklistEntries(progress.checklist)) checklist.set(id, complete);
    if (member === leadId && progress.leadChecklist) {
      const entries = checklistEntries(progress.leadChecklist);
      if (entries.length) leadChecklist = Object.fromEntries(entries);
    }
  }
  return {
    memberIds: [...members],
    toolExecutions: tools,
    artifactChanges: artifacts,
    checklist: Object.fromEntries(checklist),
    leadChecklist,
  };
}

const summaryGuidance: Record<ConvergenceReason, string> = {
  perspectives_collected: 'Synthesize the distinct perspectives, agreement and any open question.',
  checklist_complete: 'Summarize the completed deliverables and how they were verified.',
  stall_budget:
    'Summarize the verified work, the concrete blocker or gap, and the input needed to resume.',
};

export interface GroupSupervisorDispatch {
  room_id: string;
  event_id: string;
  payload: { text: string; thread_id: string };
}

/** Replay only committed batches. Each follow-up uses the prior durable event
 * as its idempotency key so overlapping polls cannot open duplicate turns. */
export function nextGroupSupervisorDispatch(
  state: BotGroupState | null,
  events: readonly BotGroupEvent[],
  observedToolSourceId?: string
): GroupSupervisorDispatch | null {
  const lead = supervisorLead(state);
  const driver = state?.driver_status;
  if (!state || !lead?.member_id || !driver || driver.working || driver.blocked) return null;
  const latest = latestRoomInput(events);
  const source = latest && readSource(latest);
  if (!latest || !source || source.kind === 'close') return null;
  const thread = latest.payload.thread_id;
  if (typeof thread !== 'string' || !thread) return null;
  if (driver.pending_actions.some((action) => !action.thread_id || action.thread_id === thread))
    return null;

  const root =
    source.kind === 'work' ? events.find((event) => event.seq === source.rootSeq) : latest;
  const intent = root && readSource(root)?.kind;
  if (!root || (intent !== 'discussion' && intent !== 'task') || root.payload.thread_id !== thread)
    return null;
  if (root.authority_epoch != null && root.authority_epoch !== state.room.authority_epoch)
    return null;

  const batches = new Map<string, BotGroupEvent[]>();
  const messages = new Map<string, BotGroupEvent>();
  for (const event of events) {
    if (event.seq <= root.seq) continue;
    if (
      event.seq < latest.seq &&
      (event.kind === 'room.stop_requested' ||
        (event.kind === 'message.user' && !isGroupSupervisorDispatch(event)))
    )
      return null;
    const discussion = event.payload.discussion_event_id;
    if (typeof discussion !== 'string' || event.payload.thread_id !== thread) continue;
    const batch = batches.get(discussion) ?? [];
    batch.push(event);
    batches.set(discussion, batch);
    if (event.kind === 'message.member') messages.set(event.event_id, event);
  }
  const initial = batches.get(root.event_id) ?? [];
  const firstRound = settledRound(initial, messages, lead.member_id);
  const assigned = initial.find((event) => event.kind === 'room.assignment')?.payload.member_ids;
  const eligible = state.room.members.filter((member) => !!member.handle);
  const relevant = Array.isArray(assigned) ? evidenceIds(assigned) : firstRound.memberIds;
  let convergence = createGroupConvergence(
    intent,
    eligible.flatMap((member) =>
      member.member_id && relevant?.includes(member.member_id) ? [member.member_id] : []
    )
  );
  const sources = [
    root,
    ...events.filter((event) => {
      if (event.seq <= root.seq || event.seq > latest.seq || event.payload.thread_id !== thread)
        return false;
      const marker = readSource(event);
      return marker?.kind === 'work' && marker.rootSeq === root.seq;
    }),
  ];
  for (const [index, event] of sources.entries()) {
    const batch = batches.get(event.event_id);
    const end = batch?.find(
      (entry) =>
        entry.kind === 'room.activity' &&
        entry.actor.kind === 'gateway' &&
        ['settled', 'bounded'].includes(String(entry.payload.status))
    );
    if (!batch || !end) return null;
    const round = settledRound(
      batch.filter((entry) => entry.seq < end.seq),
      messages,
      lead.member_id
    );
    // Persist a positive live sample in the subsequent dispatch for replay.
    const next = sources[index + 1];
    const nextSource = next && readSource(next);
    if (
      event.event_id === observedToolSourceId ||
      (nextSource?.kind === 'work' && nextSource.previousToolObserved)
    )
      round.toolExecutions = [...(round.toolExecutions ?? []), `observed:${event.event_id}`];
    convergence = recordGroupConvergenceRound(convergence, round);
  }
  const decision = evaluateGroupConvergence(convergence);
  if (decision.action === 'AWAITING_USER') return null;
  const closing = decision.action === 'CONVERGE_DONE';
  const workEvidence = !closing && latest.event_id === observedToolSourceId ? ' tool-observed' : '';
  const instructions = closing
    ? `@${lead.handle} Give one concise closing summary in the language of the original request. ${summaryGuidance[decision.reason]} Use the results already in the thread. End your reply and wait for the user. Avoid tools, delegation and teammate mentions.`
    : decision.memberIds?.length
      ? `${eligible
          .filter((member) => decision.memberIds?.includes(member.member_id ?? ''))
          .map((member) => `@${member.handle}`)
          .join(
            ' '
          )} Give your one concise perspective on the original question. Avoid teammate mentions.`
      : `@${lead.handle} Continue the original task from the results in this thread.\n${taskGuidance}`;
  return {
    room_id: state.room.room_id,
    event_id: `oria-supervisor:${latest.event_id}`,
    payload: {
      text: supervisionContext(
        `${closing ? 'close' : 'work'} ${root.seq}${workEvidence}`,
        instructions
      ),
      thread_id: thread,
    },
  };
}
