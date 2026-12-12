import type { AgentRunEvent } from '../../../entities/run';
import type { ChatMessage } from '../../../entities/session';
import {
  buildTurnOutcomeIndex,
  type TurnOutcome,
  type TurnOutcomeIndex,
} from '../../../entities/run';

import { isOriaCoreInterruptedTurnText } from './projectOriaCoreProductShell';

export type OriaCoreTurnStatus = import('./types').OriaCoreLiveTurnSnapshot['activeTurnStatus'];

interface BuildOriaCoreTurnOutcomeIndexInput {
  sessionId: string;
  events: AgentRunEvent[];
  turnStatus: OriaCoreTurnStatus;
  messages: Array<
    Pick<ChatMessage, 'role' | 'content' | 'timestamp' | 'midTurnSteer'> & {
      id?: string;
      oriaCoreRowId?: number;
      interim?: boolean;
      runBlocks?: Array<{ id: string }>;
      turnSegments?: ChatMessage['turnSegments'];
    }
  >;
  streamingText: string;
  registeredArtifacts: Array<{
    id: string;
    sessionId: string;
    title: string;
    versions: Array<{ content: string }>;
  }>;
}

export function buildOriaCoreTurnOutcomeIndex({
  sessionId,
  events,
  turnStatus,
  messages,
  streamingText,
  registeredArtifacts,
}: BuildOriaCoreTurnOutcomeIndexInput): TurnOutcomeIndex {
  type Message = (typeof messages)[number];
  type Turn = { user?: Message; answers: Message[]; events: AgentRunEvent[] };
  // Index zero also handles paginated transcripts that start inside a turn.
  const turns: Turn[] = [{ answers: [], events: [] }];
  const toolOwners = new Map<string, Set<Turn>>();
  for (const message of messages) {
    if (message.role === 'user' && !message.midTurnSteer) {
      turns.push({ user: message, answers: [], events: [] });
      continue;
    }
    if (message.role !== 'assistant') continue;
    const turn = turns.at(-1)!;
    turn.answers.push(message);
    for (const id of [
      ...(message.runBlocks ?? []).map((block) => block.id),
      ...(message.turnSegments ?? []).flatMap((seg) => (seg.kind === 'tools' ? seg.toolIds : [])),
    ]) {
      const owners = toolOwners.get(id) ?? new Set<Turn>();
      owners.add(turn);
      toolOwners.set(id, owners);
    }
  }

  const historyPrefix = `oria-core:${sessionId}:history-turn:`;
  const turnsByAnchor = new Map<string, Turn>();
  for (const turn of turns) {
    if (turn.user?.id) turnsByAnchor.set(turn.user.id, turn);
    if (turn.user?.oriaCoreRowId != null)
      turnsByAnchor.set(`history-${sessionId}-row-${turn.user.oriaCoreRowId}`, turn);
  }
  const sessionEvents: AgentRunEvent[] = [];
  for (const event of events) {
    if (event.sessionId !== sessionId) continue;
    const owners = new Set(
      [event.stepId, event.toolUseId, event.id].flatMap((id) =>
        id ? [...(toolOwners.get(id) ?? [])] : []
      )
    );
    let owner: Turn | undefined;
    if (event.anchorMessageId) {
      owner = turnsByAnchor.get(event.anchorMessageId);
      // During pagination the opener may be outside the loaded page. An owned
      // tool can still identify the partial turn at the start of the transcript.
      if (!owner && owners.size === 1 && owners.has(turns[0]!)) owner = turns[0];
    } else if (owners.size === 1) {
      owner = [...owners][0];
    } else if (event.runId?.startsWith(historyPrefix)) {
      const index = Number(event.runId.slice(historyPrefix.length));
      const candidate = turns[index];
      if (candidate && (!owners.size || owners.has(candidate))) owner = candidate;
    } else if (owners.size === 0) {
      const time = event.timestamp.getTime();
      // Live events can predate the final transcript snapshot. A delayed, unclaimed
      // event outside the recorded interval cannot be assigned to a completed answer.
      const candidates = turns.filter((turn, i) => {
        if (!turn.user && !turn.answers.length) return false;
        const start = turn.user?.timestamp.getTime() ?? -Infinity;
        const next = turns[i + 1]?.user?.timestamp.getTime() ?? Infinity;
        const end = turn.answers.findLast((answer) => !answer.interim)?.timestamp.getTime();
        return (
          start <= time &&
          time <= next &&
          ((i === turns.length - 1 && turnStatus === 'running') || end == null || time <= end)
        );
      });
      if (candidates.length === 1) owner = candidates[0];
    }
    (owner?.events ?? sessionEvents).push(event);
  }

  const result: TurnOutcomeIndex = { all: [], byRunId: {} };
  const add = (outcome: TurnOutcome) => {
    result.all.push(outcome);
    result.byRunId[outcome.id] = outcome;
  };
  for (const [ordinal, turn] of turns.entries()) {
    const current = ordinal === turns.length - 1;
    const answer =
      turn.answers.findLast((message) => !message.interim && message.content.trim()) ??
      turn.answers.at(-1);
    const anchor = turn.user ?? turn.answers[0];
    const anchorId = anchor?.id;
    const runId = `oria-core:${sessionId}:turn:${anchorId ?? `${ordinal}:${anchor?.timestamp.getTime() ?? 0}`}`;
    const owned: AgentRunEvent[] = turn.events.map((event) => ({ ...event, runId }));
    const timestamp =
      answer?.timestamp ?? owned.at(-1)?.timestamp ?? anchor?.timestamp ?? new Date(0);
    const legacyContent =
      current && turnStatus === 'running' ? streamingText : (answer?.content ?? '');
    // Idle proves the owner is no longer executing. It cannot turn a missing
    // tool result into a successful outcome on reopen or pagination.
    const interrupted =
      (answer && isOriaCoreInterruptedTurnText(answer.content)) ||
      ((!current || turnStatus === 'idle') &&
        owned.some((event) => event.executionStatus === 'interrupted'));
    const status = interrupted
      ? 'interrupted'
      : current
        ? turnStatus
        : owned.at(-1)?.status === 'error'
          ? 'error'
          : 'complete';
    if (status !== 'running' && status !== 'reconnecting' && (answer || owned.length)) {
      owned.push(terminalEvent(sessionId, runId, status, timestamp));
    } else if (!owned.length && legacyContent.trim()) {
      owned.push({
        id: `${runId}:start`,
        runId,
        sessionId,
        eventType: 'run:start',
        kind: 'run',
        title: 'Oria Core turn',
        status: 'running',
        timestamp,
      });
    }
    const outcome = buildTurnOutcomeIndex({
      sessionId,
      events: owned,
      turnItems: { artifactIndex: [] },
      registeredArtifacts,
      legacyContent,
    }).latest;
    if (outcome) {
      outcome.anchorMessageId = anchorId;
      add(outcome);
      if (current) result.latest = outcome;
    }
  }
  if (sessionEvents.length) {
    const runId = `oria-core:${sessionId}:unassigned`;
    const outcome = buildTurnOutcomeIndex({
      sessionId,
      events: sessionEvents.map((event) => ({ ...event, runId })),
      turnItems: { artifactIndex: [] },
      registeredArtifacts: [],
    }).latest;
    if (outcome?.outputs.length) {
      const unassigned = { ...outcome, scope: 'session' as const };
      add(unassigned);
      // The session can contain tool events before any messages have hydrated.
      if (!messages.length) result.latest = unassigned;
    }
  }
  return result;
}

function terminalEvent(
  sessionId: string,
  runId: string,
  turnStatus: Exclude<OriaCoreTurnStatus, 'running' | 'reconnecting'>,
  timestamp: Date
): AgentRunEvent {
  if (turnStatus === 'interrupted') {
    return {
      id: `${runId}:cancelled`,
      sessionId,
      runId,
      eventType: 'run:cancelled',
      kind: 'complete',
      title: 'Interrupted',
      status: 'complete',
      executionStatus: 'interrupted',
      timestamp,
    };
  }
  if (turnStatus === 'error') {
    return {
      id: `${runId}:error`,
      sessionId,
      runId,
      eventType: 'run:step:error',
      kind: 'complete',
      title: 'Failed',
      status: 'error',
      executionStatus: 'failed',
      timestamp,
    };
  }
  return {
    id: `${runId}:complete`,
    sessionId,
    runId,
    eventType: 'run:complete',
    kind: 'complete',
    title: 'Completed',
    status: 'complete',
    executionStatus: 'completed',
    timestamp,
  };
}
