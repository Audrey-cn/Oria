import { toolArtifactPaths } from '../../../shared/lib/localArtifacts';
import { reduceBotStreamDraft, reduceBotToolSteps, type BotStreamDraft } from './botTimeline';
import type { BotHostEvent, BotMessage, BotThread } from './types';

type StreamThread = BotStreamDraft & Pick<BotThread, 'messages' | 'running' | 'activeToolIds'>;
type Epoch = string | number;
export interface BotReplayState {
  cursor?: { seq: number; epoch?: Epoch };
  retiredEpochs?: Epoch[];
  retiredTurns?: string[];
}

export function retireBotTurn(state: BotReplayState, id?: string) {
  if (id && !state.retiredTurns?.includes(id))
    state.retiredTurns = [...(state.retiredTurns ?? []).slice(-63), id];
}

export function advanceBotReplay(
  state: BotReplayState,
  event: BotHostEvent & { seq?: number; replay_epoch?: Epoch }
) {
  if (event.type === 'session.replay_gap') {
    state.cursor = undefined;
    return 'gap';
  }
  const { seq, replay_epoch: epoch } = event;
  if (epoch !== undefined && state.retiredEpochs?.includes(epoch)) return 'duplicate';
  if (typeof seq !== 'number' || !Number.isFinite(seq)) return 'accept';
  const previous = state.cursor;
  const changed = epoch !== undefined && previous?.epoch !== undefined && epoch !== previous.epoch;
  if (previous && !changed && seq <= previous.seq) return 'duplicate';
  if (changed && previous.epoch !== undefined)
    state.retiredEpochs = [...(state.retiredEpochs ?? []).slice(-7), previous.epoch];
  state.cursor = { seq, epoch: epoch ?? previous?.epoch };
  return changed || (previous && seq > previous.seq + 1) ? 'gap' : 'accept';
}

const terminal = new Set([
  'message.complete',
  'turn.completed',
  'turn.failed',
  'turn.error',
  'turn.interrupted',
  'error',
]);
const turnEvents = new Set([
  ...terminal,
  'message.start',
  'message.delta',
  'message.interim',
  'reasoning.delta',
  'thinking.delta',
  'reasoning.available',
  'tool.start',
  'tool.progress',
  'tool.complete',
]);

function identity(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

export function botEventTurn(payload: Record<string, unknown>) {
  return identity(payload.turn_id ?? payload.turnId);
}

export function startBotStreamDraft<T extends StreamThread>(
  thread: T,
  payload: Record<string, unknown>
) {
  const stream = reduceBotStreamDraft(thread, 'message.start', payload);
  return thread.draftTurnId && thread.draftTurnId !== stream.draftTurnId
    ? { ...stream, activeToolIds: [], activeToolLabel: undefined }
    : stream;
}

export function botToolArtifacts(type: string, payload: Record<string, unknown>) {
  return type === 'tool.complete' && !payload.is_error && payload.status !== 'error'
    ? toolArtifactPaths(payload)
    : [];
}

/** Sequence orders delivery, not turns. Only a fresh start can supersede a known live turn.
 * A delayed receipt may enrich its own row, never the current draft or activity indicators. */
export function routeBotTurnEvent(
  state: BotReplayState,
  thread: StreamThread,
  type: string,
  payload: Record<string, unknown>
): { target: 'live' | 'ignore' | 'interactive' | 'history'; messages?: BotMessage[] } {
  if (!turnEvents.has(type)) return { target: 'live' };
  const turn = botEventTurn(payload);
  const active = thread.draftTurnId;
  const different = turn && active && turn !== active;
  const olderSegment =
    !different &&
    typeof payload.segment === 'number' &&
    thread.draftSegment !== undefined &&
    payload.segment < thread.draftSegment;
  const retired =
    turn &&
    (state.retiredTurns?.includes(turn) ||
      (turn !== active &&
        thread.messages.some((m) => m.role === 'assistant' && m.turnId === turn)));
  const tool =
    type.startsWith('tool.') &&
    identity(payload.tool_uid ?? payload.tool_id ?? payload.tool_call_id);
  const current = tool && thread.draftToolSteps?.find((step) => step.id === tool);
  // An interim seals the visible steps while their active IDs may still be running.
  const activeTool = tool && (current || thread.activeToolIds?.includes(tool));
  if (tool && type !== 'tool.start' && (!activeTool || different || olderSegment || retired)) {
    const owner = thread.messages.findLastIndex(
      (m) =>
        m.role === 'assistant' &&
        (!turn || m.turnId === turn) &&
        m.toolSteps?.some((step) => step.id === tool)
    );
    if (owner >= 0) {
      if (type !== 'tool.complete') return { target: 'ignore' };
      const message = thread.messages[owner];
      const old = message.toolSteps?.find((step) => step.id === tool);
      if (old?.status === 'error' && !payload.is_error && payload.status !== 'error')
        return { target: 'ignore' };
      const paths = botToolArtifacts(type, payload);
      const messages = [...thread.messages];
      messages[owner] = {
        ...message,
        toolSteps: reduceBotToolSteps(message.toolSteps, type, payload),
        ...(paths.length
          ? { artifactPaths: [...new Set([...(message.artifactPaths ?? []), ...paths])] }
          : {}),
      };
      return { target: 'history', messages };
    }
  }
  if (
    retired ||
    (different && type !== 'message.start') ||
    (olderSegment && type !== 'message.interim')
  ) {
    return {
      target: type === 'message.complete' || type === 'tool.complete' ? 'history' : 'ignore',
    };
  }
  // Standalone task notices can still update recovery cards. They cannot open a turn.
  if ((type === 'tool.complete' || type === 'tool.progress') && !thread.running)
    return { target: 'interactive' };
  if (type === 'tool.progress' && current && current.status !== 'running')
    return { target: 'ignore' };
  if (terminal.has(type)) retireBotTurn(state, turn ?? active);
  if (different) retireBotTurn(state, active);
  return { target: 'live' };
}
