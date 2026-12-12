import type { WebContents } from 'electron';
import {
  companionTargetId,
  type CompanionChiefPrompt,
  type CompanionTargetRef,
  type CompanionTurnState,
} from '../../shared/companion';
import { ch } from '../../shared/ipc-channels';
import { OriaCoreJsonRpcError } from '../oria-engine/json-rpc-client';
import type { GatedOriaCoreRuntimeService } from '../oria-engine/service-types';
import { COMPANION_AGENT_SESSION_ID, sendToCompanionWindows } from './window';

const TURN_TIMEOUT_MS = 120_000;

type CompanionSession = { id: string; generation?: number };
type Prompt = CompanionChiefPrompt;
type Turn = {
  controller: AbortController;
  target?: CompanionTargetRef;
  submission?: {
    sessionId: string;
    receipt: ReturnType<GatedOriaCoreRuntimeService['submitPrompt']>;
  };
  cancellation?: Promise<boolean>;
  streamSettled?: boolean;
};

const record = (value: unknown) =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
const phaseEvents = new Set([
  'turn.start',
  'thinking.delta',
  'reasoning.delta',
  'tool.start',
  'tool.call',
  'tool.complete',
  'approval.requested',
  'message.start',
]);

export function quickMessageError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(
    /\bhermes(?:\s+(?:runtime|agent|core))?\b/gi,
    'Oria Engine'
  );
}

function isMissingSession(error: unknown, ownerId: number, sessionId: string): boolean {
  if (error instanceof OriaCoreJsonRpcError) {
    return (
      (error.code === 4001 || error.code === 4007) &&
      (record(error.data).reason === 'not_found' ||
        error.message === 'not_found' ||
        error.message === 'session not found')
    );
  }
  return (
    error instanceof Error &&
    ((error.message.startsWith(`Renderer ${ownerId} does not own `) &&
      error.message.endsWith(` session ${sessionId}`)) ||
      /^session (?:was )?not found\.?$/i.test(error.message))
  );
}

async function streamPrompt(
  runtime: GatedOriaCoreRuntimeService,
  sender: WebContents,
  session: CompanionSession,
  prompt: Prompt,
  turn: Turn,
  abandonSession: () => void,
  send: (channel: string, payload: unknown) => void
): Promise<void> {
  const { signal } = turn.controller;
  const sessionId = session.id;
  const previousGeneration = session.generation;
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  let accumulated = '';
  let settled = false;
  const tools = new Map<string, string>();
  let phase: CompanionTurnState | undefined;
  function showStatus(next: CompanionTurnState) {
    if (phase?.status === next.status && phase?.activeTool === next.activeTool) return;
    phase = next;
    send(ch('companion:turn-status'), next);
  }
  showStatus({ status: 'thinking' });
  const unsubscribe = runtime.onEvent((event) => {
    if (settled || event.ownerId !== sender.id) return;
    if (event.type === 'host.runtime-exit') {
      abandonSession();
      fail(event.transportFailure?.message ?? 'Oria Engine connection interrupted.');
      return;
    }
    if (event.session_id !== sessionId) return;
    const complete = event.type === 'message.complete' || event.type === 'turn.completed';
    const failed =
      event.type === 'error' ||
      event.type === 'turn.error' ||
      event.type === 'turn.failed' ||
      event.type === 'turn.interrupted';
    const delta = event.type === 'message.delta';
    if (!complete && !failed && !delta && !phaseEvents.has(event.type)) return;

    // A trailing completion from the previous turn must not settle a new prompt.
    const generation = event.execution_generation;
    if (generation !== undefined) {
      if (previousGeneration !== undefined && generation <= previousGeneration) return;
      if (session.generation !== previousGeneration && generation !== session.generation) return;
      session.generation = generation;
    }

    const payload = record(event.payload);
    if (delta) {
      const content = text(payload.text);
      if (content && !sender.isDestroyed()) {
        accumulated += content;
        showStatus({ status: 'streaming' });
        send(ch('agent:delta'), {
          sessionId,
          content,
          delta: content,
          accumulated,
        });
      }
      return;
    }
    if (phaseEvents.has(event.type)) {
      const name = text(
        payload.display_name ?? payload.name ?? payload.tool_name ?? payload.toolName
      );
      const id = text(payload.tool_id ?? payload.tool_call_id ?? payload.tool_uid) ?? name ?? '';
      if (event.type === 'tool.start' || event.type === 'tool.call')
        tools.set(id, name ?? tools.get(id) ?? '');
      if (event.type === 'tool.complete') tools.delete(id);
      if (tools.size || event.type === 'approval.requested')
        showStatus({ status: 'tool', activeTool: [...tools.values()].at(-1) || undefined });
      else if (event.type === 'message.start') showStatus({ status: 'streaming' });
      else if (phase?.status !== 'streaming') showStatus({ status: 'thinking' });
      return;
    }
    const status = text(payload.status) ?? text(payload.outcome);
    if (
      turn.cancellation &&
      (event.type === 'turn.interrupted' || status === 'interrupted' || status === 'cancelled')
    ) {
      cleanup();
      showStatus({ status: 'idle' });
      return;
    }
    const failedCompletion =
      complete &&
      (payload.error ||
        status === 'error' ||
        status === 'failed' ||
        status === 'interrupted' ||
        status === 'cancelled');
    if (failed || failedCompletion) {
      fail(
        text(record(payload.error).message) ??
          text(payload.error) ??
          text(payload.message) ??
          text(event.payload) ??
          text(payload.text) ??
          'Oria Engine turn failed.'
      );
    } else if (complete) {
      cleanup();
      if (!sender.isDestroyed()) {
        const content = text(payload.text) ?? text(payload.rendered) ?? accumulated;
        send(ch('agent:finish'), { sessionId, content });
        showStatus({ status: 'idle' });
      }
    }
  });
  const timer = setTimeout(() => {
    abandonSession();
    fail('Oria Engine 响应超时，请重试。');
  }, TURN_TIMEOUT_MS);
  timer.unref();
  signal.addEventListener('abort', cleanup, { once: true });

  function cleanup() {
    if (settled) return;
    settled = true;
    turn.streamSettled = true;
    clearTimeout(timer);
    unsubscribe();
    signal.removeEventListener('abort', cleanup);
    resolveDone();
  }

  function fail(error: string) {
    cleanup();
    if (!sender.isDestroyed()) {
      const message = quickMessageError(error);
      send(ch('agent:error'), { sessionId, error: message });
      showStatus({ status: 'error', error: message });
    }
  }

  try {
    const receipt = runtime.submitPrompt(sender.id, {
      sessionId,
      text: prompt.text,
      attachmentIds: prompt.attachmentIds,
    });
    turn.submission = { sessionId, receipt };
    await Promise.race([done, receipt.then(() => done)]);
  } finally {
    cleanup();
  }
}

export function createCompanionOriaCoreRoute(
  runtime: GatedOriaCoreRuntimeService,
  sender: WebContents,
  classic = false
) {
  const ownerId = sender.id;
  let disposed = false;
  let activeTurn: Turn | undefined;
  const sessions = new Map<string, CompanionSession>();
  let pending: Promise<void> | undefined;

  const send = (channel: string, payload: unknown) => {
    if (classic) sender.send(channel, payload);
    else sendToCompanionWindows(channel, payload);
  };
  const reportError = (error: unknown) => {
    if (disposed || sender.isDestroyed()) return;
    const message = quickMessageError(error);
    send(ch('agent:error'), {
      sessionId:
        sessions.get(companionTargetId(activeTurn?.target))?.id ?? COMPANION_AGENT_SESSION_ID,
      error: message,
    });
    send(ch('companion:turn-status'), { status: 'error', error: message });
  };

  async function run(prompt: Prompt, turn: Turn) {
    if (prompt.target?.kind === 'group')
      throw new Error('Group messages require an available main window.');
    const { signal } = turn.controller;
    const targetId = companionTargetId(prompt.target);
    const profile = prompt.target?.kind === 'bot' ? prompt.target.profileId : 'default';
    let session = sessions.get(targetId);
    const abandonSession = () => {
      sessions.delete(targetId);
      session = undefined;
    };
    async function submit(excludedId?: string) {
      if (!session) {
        const listed = await runtime.listSessions(ownerId, { profile });
        if (signal.aborted) return;
        const candidates = listed
          .filter(
            (row) =>
              row.sessionId !== excludedId &&
              row.workspaceKind === 'projectless' &&
              (row.profile || 'default').toLowerCase() === profile.toLowerCase() &&
              !row.archived &&
              !['group', 'multi-bot', 'tool', 'kanban', 'cron'].includes(row.source ?? '')
          )
          .sort(
            (a, b) => (Date.parse(b.updatedAt ?? '') || 0) - (Date.parse(a.updatedAt ?? '') || 0)
          );
        const canonical = candidates.find(
          (
            row: (typeof candidates)[number] & {
              canonicalSessionId?: string;
              canonicalSessionResolvedId?: string;
            }
          ) =>
            [row.canonicalSessionId, row.canonicalSessionResolvedId].some(
              (id) => id && (id === row.sessionId || id === row.storedSessionId)
            )
        );
        const existing =
          canonical ?? candidates.find((row) => row.title === 'Bot Chat') ?? candidates[0];
        if (existing) {
          if ((existing as typeof existing & { running?: boolean }).running)
            throw new Error('Oria is already responding.');
          session = { id: existing.sessionId };
          await runtime.activateSession(ownerId, existing.sessionId);
        } else {
          const created = await runtime.createSession(ownerId, {
            workspaceKind: 'projectless',
            profile,
            title: 'Bot Chat',
          });
          if (signal.aborted) return;
          session = { id: created.sessionId };
        }
      }
      if (signal.aborted || sender.isDestroyed()) return;
      sessions.set(targetId, session);
      turn.streamSettled = false;
      await streamPrompt(runtime, sender, session, prompt, turn, abandonSession, send);
    }

    try {
      await submit();
    } catch (error) {
      if (turn.cancellation || !session || !isMissingSession(error, ownerId, session.id))
        throw error;
      const missingId = session.id;
      abandonSession();
      if (!signal.aborted) await submit(missingId);
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    activeTurn?.controller.abort();
    sender.removeListener('destroyed', dispose);
    // A session created during teardown must also be released.
    void Promise.resolve(pending)
      .then(() => runtime.releaseOwner(ownerId))
      .catch((error: unknown) => {
        console.warn(
          '[DesktopCompanion] Could not release Oria Engine session:',
          quickMessageError(error)
        );
      });
  }

  sender.once('destroyed', dispose);
  return {
    runtime,
    sender,
    get busy() {
      return pending !== undefined;
    },
    send(prompt: Prompt) {
      if (disposed || sender.isDestroyed()) return;
      if (pending) {
        reportError(new Error('A companion message is already running.'));
        return;
      }
      const turn: Turn = { controller: new AbortController(), target: prompt.target };
      activeTurn = turn;
      pending = run(prompt, turn)
        .catch((error: unknown) => {
          if (!turn.controller.signal.aborted) reportError(error);
        })
        .finally(async () => {
          await turn.cancellation;
          activeTurn = undefined;
          pending = undefined;
        });
    },
    cancel(target?: CompanionTargetRef): Promise<boolean> {
      const turn = activeTurn;
      if (
        !turn ||
        disposed ||
        (target && companionTargetId(turn.target) !== companionTargetId(target))
      )
        return Promise.resolve(false);
      if (turn.cancellation) return turn.cancellation;
      turn.cancellation = (async () => {
        try {
          if (turn.submission) {
            const { sessionId, receipt } = turn.submission;
            // The engine may still be preparing attachments before it admits the prompt.
            await receipt;
            if (disposed) return false;
            if (turn.streamSettled) return true;
            const stopped = await runtime.interrupt(ownerId, sessionId);
            if (turn.streamSettled) return true;
            if (!stopped.accepted) return false;
          }
          turn.controller.abort();
          send(ch('companion:turn-status'), { status: 'idle' });
          return true;
        } catch {
          return false;
        }
      })();
      const cancellation = turn.cancellation;
      void cancellation.then((cancelled) => {
        if (!cancelled) turn.cancellation = undefined;
      });
      return cancellation;
    },
    dispose,
  };
}
