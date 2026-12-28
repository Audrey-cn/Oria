import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type {
  OriaCoreHostEvent,
  OriaCoreRuntimeService,
  OriaCoreSessionCreateInput,
} from '../oria-engine/service-types';
import { allocateBotOwnerId, registerBotRpeOwner } from '../rpe-workflow/bot-owner';
import { rpeOperationFromToolCompletion } from '../rpe-workflow/mcp-connector';
import type { BotTaskRecord, BotTaskTokenUsage, BotTaskRpeSession } from '../bot-task-ledger/types';
import type { BotTaskExecutionHandle, BotTaskExecutor, BotTaskExecutorSink } from './types';
import { botTaskProfile, botTaskPrompt, remainingBotTaskDuration } from './adapter-utils';

type OriaCoreTaskService = Pick<
  OriaCoreRuntimeService,
  | 'createSession'
  | 'submitPrompt'
  | 'interrupt'
  | 'respondApproval'
  | 'listApprovals'
  | 'onEvent'
  | 'onStatus'
  | 'getStatus'
  | 'initialize'
  | 'upsertProjectPath'
> &
  Partial<Pick<OriaCoreRuntimeService, 'setPermissionMode' | 'activateSession' | 'steer'>> & {
    getOwnedSessionCwd?(ownerId: number, sessionId: string): string | Promise<string>;
    closeSession?(ownerId: number, sessionId: string): Promise<unknown>;
  };

export interface OriaCoreBotTaskExecutorSink extends BotTaskExecutorSink {
  session?(sessionId: string, admissionId?: string): void;
}

export interface OriaCoreBotTaskExecutorOptions {
  service: OriaCoreTaskService;
  ownerId?: number;
  now?: () => number;
}

const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const counter = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

function backendError(payload: Record<string, unknown>, fallback: string): Error {
  if (payload.error instanceof Error) return payload.error;
  const details = object(payload.error);
  const message = text(details.message) || text(payload.error) || text(payload.message) || fallback;
  return Object.assign(new Error(message), payload, details, { message });
}

const ATTACHMENT_ID_PATTERN = /^sha256:[a-f0-9]{64}$/;

function taskAttachmentIds(task: BotTaskRecord): string[] {
  const raw = task.metadata?.attachmentIds;
  if (!Array.isArray(raw)) return [];
  return [
    ...new Set(
      raw.filter(
        (value): value is string => typeof value === 'string' && ATTACHMENT_ID_PATTERN.test(value)
      )
    ),
  ].slice(0, 16);
}

function isProfileMismatchError(error: unknown): boolean {
  return error instanceof Error && /profile|mismatch|listed owner/i.test(error.message);
}

/** Owns native runtime sessions without tying their lifetime to a window. */
export class OriaCoreBotTaskExecutor implements BotTaskExecutor {
  readonly mode = 'oriaCore' as const;
  private readonly now: () => number;

  constructor(private readonly options: OriaCoreBotTaskExecutorOptions) {
    this.now = options.now ?? Date.now;
  }

  async start(
    task: BotTaskRecord,
    sink: OriaCoreBotTaskExecutorSink,
    model?: { provider: string; model: string }
  ): Promise<BotTaskExecutionHandle> {
    return this.execute(task, sink, model, false);
  }

  private async execute(
    task: BotTaskRecord,
    sink: OriaCoreBotTaskExecutorSink,
    model: { provider: string; model: string } | undefined,
    isResume: boolean
  ): Promise<BotTaskExecutionHandle> {
    const service = this.options.service;
    const ownerId = this.options.ownerId ?? allocateBotOwnerId();
    let releaseOwner: (() => void) | undefined;
    let rpeSession: BotTaskRpeSession | undefined;
    const abort = new AbortController();
    let sessionId: string | undefined;
    let settled = false;
    let backendSettled = false;
    let promptSubmitted = false;
    const preSubmitSteers: string[] = [];
    let resolveBackendEnded!: () => void;
    const backendEnded = new Promise<void>((resolve) => {
      resolveBackendEnded = resolve;
    });
    let cancelled = false;
    let generation: number | undefined;
    let phase = task.checkpoint?.phase ?? 0;
    let summary = '';
    const artifacts = new Set<string>();
    const usage: BotTaskTokenUsage = { input: 0, output: 0, total: 0 };
    const approvals = new Set<string>();
    const resolvedApprovals = new Set<string>();
    let unsubscribe: (() => void) | undefined;
    const settle = (result: Parameters<BotTaskExecutorSink['settled']>[0]) => {
      if (settled) return;
      settled = true;
      if (backendSettled) unsubscribe?.();
      const reportResult = !cancelled;
      // The runner also cancels settled handles. Share the cleanup so the
      // session is released once, after any required interruption confirmation.
      void cancel().catch(() => {});
      if (reportResult) sink.settled(result);
    };
    const reportUsage = (payload: Record<string, unknown>) => {
      const nested = object(payload.usage);
      const source = Object.keys(nested).length ? nested : payload;
      const input = counter(source.input ?? source.input_tokens ?? source.prompt_tokens);
      const output = counter(source.output ?? source.output_tokens ?? source.completion_tokens);
      const total =
        counter(source.total ?? source.total_tokens) ??
        (input !== undefined && output !== undefined ? input + output : undefined);
      const delta: Partial<BotTaskTokenUsage> = {};
      // session.usage and message.complete.usage are session-cumulative. An explicit
      // delta frame is supported without interpreting ordinary snapshots as deltas.
      const isDelta = payload.delta === true || source.delta === true;
      for (const [key, value] of Object.entries({ input, output, total })) {
        if (value === undefined) continue;
        const name = key as keyof BotTaskTokenUsage;
        const change = isDelta ? value : Math.max(0, value - usage[name]);
        usage[name] = isDelta ? usage[name] + value : Math.max(usage[name], value);
        delta[name] = change;
      }
      if (Object.values(delta).some((value) => value > 0)) sink.usage(delta);
    };
    const requestApproval = (
      approvalId: string,
      command: string,
      description: string,
      toolName: string
    ) => {
      if (
        !approvalId ||
        approvals.has(approvalId) ||
        resolvedApprovals.has(approvalId) ||
        settled ||
        cancelled
      )
        return;
      approvals.add(approvalId);
      const approvalGeneration = generation;
      void sink
        .approval({
          id: approvalId,
          kind: toolName || 'command',
          summary: description || command || 'Oria requests approval.',
          ...(command ? { operation: command } : {}),
          risk: 'high',
        })
        .then(async (decision) => {
          if (
            settled ||
            cancelled ||
            resolvedApprovals.has(approvalId) ||
            generation !== approvalGeneration ||
            !sessionId
          )
            return;
          await service.respondApproval(ownerId, {
            sessionId,
            approvalId,
            choice: decision === 'approved' ? 'once' : 'deny',
          });
        })
        .catch((error: unknown) => {
          if (!resolvedApprovals.has(approvalId)) settle({ ok: false, error });
        });
    };
    const receive = (event: OriaCoreHostEvent) => {
      if (event.ownerId !== ownerId || !sessionId || event.session_id !== sessionId) return;
      const payload =
        typeof event.payload === 'string' ? { error: event.payload } : object(event.payload);
      const eventGeneration = counter(
        (event as OriaCoreHostEvent & { execution_generation?: number }).execution_generation ??
          payload.execution_generation
      );
      if (event.type === 'message.start' && eventGeneration !== undefined) {
        if (
          generation !== undefined &&
          (eventGeneration < generation ||
            ((cancelled || settled) && eventGeneration !== generation))
        )
          return;
        generation = eventGeneration;
      } else if (
        generation !== undefined &&
        eventGeneration !== undefined &&
        generation !== eventGeneration
      )
        return;
      if (
        [
          'host.runtime-exit',
          'message.complete',
          'turn.completed',
          'turn.failed',
          'turn.interrupted',
        ].includes(event.type)
      ) {
        backendSettled = true;
        resolveBackendEnded();
        if (cancelled || settled) {
          unsubscribe?.();
          return;
        }
      }
      if (cancelled || settled) return;
      sink.event?.({ type: event.type, payload: event.payload });
      if (event.type === 'host.runtime-exit') {
        settle({
          ok: false,
          error: Object.assign(
            new Error(event.transportFailure?.message ?? 'Oria Engine connection interrupted.'),
            { code: 'ECONNRESET', cause: event.transportFailure }
          ),
        });
      } else if (event.type === 'session.usage') {
        reportUsage(payload);
      } else if (event.type === 'message.delta') {
        const chunk = text(payload.text);
        summary = (summary + chunk).slice(-16_000);
        sink.output({ text: chunk, stream: 'assistant' });
      } else if (event.type === 'message.interim') {
        const chunk = text(payload.text);
        if (chunk && !summary.endsWith(chunk)) sink.output({ text: chunk, stream: 'assistant' });
        summary = (summary + '\n' + chunk).slice(-16_000);
      } else if (event.type.startsWith('tool.')) {
        const name = text(payload.tool_name ?? payload.name) || 'tool';
        if (event.type === 'tool.complete') {
          if (rpeSession) {
            const hint = rpeOperationFromToolCompletion(payload);
            if (
              hint &&
              !rpeSession.operationHints.includes(hint) &&
              rpeSession.operationHints.length < 17
            ) {
              rpeSession.operationHints.push(hint);
              sink.rpeSession?.(structuredClone(rpeSession));
            }
          }
          const paths = payload.artifact_paths ?? payload.artifacts;
          if (!payload.is_error && Array.isArray(paths))
            for (const path of paths) {
              const artifact = typeof path === 'string' ? path : text(object(path).path);
              if (artifact) artifacts.add(artifact);
            }
          sink.checkpoint({
            phase: ++phase,
            summary: `${name} ${payload.is_error ? 'failed' : 'completed'}`,
            attemptedPaths: task.checkpoint?.attemptedPaths ?? [],
            lastTool: { name, ...(text(payload.tool_id) ? { callId: text(payload.tool_id) } : {}) },
            ...(artifacts.size ? { lastArtifact: [...artifacts].at(-1) } : {}),
          });
        }
      } else if (event.type === 'approval.resolved') {
        const approvalId = text(payload.approval_id);
        if (approvalId && !resolvedApprovals.has(approvalId)) {
          resolvedApprovals.add(approvalId);
          const status = text(payload.status);
          const approved =
            status.startsWith('approved') ||
            ['once', 'session', 'always'].includes(text(payload.choice));
          sink.approvalResolved?.(
            approvalId,
            approved ? 'approved' : 'rejected',
            `Oria approval ${status || text(payload.choice) || 'resolved'}.`
          );
        }
      } else if (event.type === 'approval.request') {
        requestApproval(
          text(payload.approval_id),
          text(payload.command),
          text(payload.description),
          text(payload.tool_name)
        );
      } else if (event.type === 'approval.snapshot.changed') {
        const snapshotGeneration = generation;
        const snapshotSession = sessionId;
        void service
          .listApprovals(ownerId, snapshotSession)
          .then((pending) => {
            if (
              settled ||
              cancelled ||
              generation !== snapshotGeneration ||
              sessionId !== snapshotSession
            )
              return;
            for (const approval of pending)
              requestApproval(
                approval.approvalId,
                approval.command,
                approval.description,
                approval.toolName ?? ''
              );
          })
          .catch((error: unknown) => {
            if (!settled && !cancelled && generation === snapshotGeneration)
              settle({ ok: false, error });
          });
      } else if (event.type === 'message.complete' || event.type === 'turn.completed') {
        if (payload.usage) reportUsage(payload);
        const finalText = text(payload.text) || text(payload.rendered) || summary;
        if (
          payload.status === 'error' ||
          payload.status === 'failed' ||
          payload.status === 'interrupted' ||
          payload.error
        ) {
          settle({
            ok: false,
            error: backendError(payload, `Oria Engine turn ${text(payload.status) || 'failed'}.`),
          });
        } else
          settle({
            ok: true,
            briefing: {
              summary: finalText.trim() || 'Oria task completed.',
              artifacts: [...artifacts],
            },
          });
      } else if (
        event.type === 'turn.error' ||
        event.type === 'turn.failed' ||
        event.type === 'turn.interrupted' ||
        event.type === 'error'
      ) {
        settle({
          ok: false,
          error: backendError(
            payload,
            event.type === 'turn.interrupted'
              ? 'Oria Engine turn interrupted.'
              : 'Oria Engine turn failed.'
          ),
        });
      }
    };
    // Register before submit: native events may arrive before the RPC acknowledgement.
    unsubscribe = service.onEvent(receive);
    const launch = (async () => {
      await this.waitForReady(abort.signal, remainingBotTaskDuration(task, this.now()));
      if (cancelled || settled) return;
      const profile = botTaskProfile(task);
      const requestedCwd =
        task.cwd ?? (typeof task.metadata?.cwd === 'string' ? task.metadata.cwd : undefined);
      let resolvedCwd: string | null = null;
      let workspace: OriaCoreSessionCreateInput = { workspaceKind: 'projectless' };
      if (requestedCwd !== undefined) {
        if (!isAbsolute(requestedCwd))
          throw new Error('Oria session cwd must be an existing absolute directory');
        const cwd = await realpath(requestedCwd);
        if (!(await stat(cwd)).isDirectory())
          throw new Error('Oria session cwd must be an existing absolute directory');
        if (cancelled || settled) return;
        resolvedCwd = cwd;
      }
      const sharedSessionId =
        typeof task.sessionId === 'string' &&
        task.sessionId.trim() &&
        (task.metadata?.isolatedSession !== true || task.nativePrompt?.state === 'absent')
          ? task.sessionId.trim()
          : undefined;
      let attachedSharedSession = false;
      const bindRpeOwner = (target: {
        sessionId: string;
        profile: string | null;
        cwd: string | null;
      }) =>
        registerBotRpeOwner(
          ownerId,
          task.id,
          target,
          (scope) => {
            if (cancelled || settled || rpeSession) return;
            rpeSession = scope;
            sink.rpeSession?.(structuredClone(scope));
          },
          task.prompt
        );
      if (sharedSessionId && service.activateSession) {
        try {
          await service.activateSession(ownerId, sharedSessionId, {
            expectedProfile: profile,
            ...(resolvedCwd ? { expectedCwd: resolvedCwd } : {}),
          });
          if (cancelled || settled) return;
          const ownedCwd =
            typeof service.getOwnedSessionCwd === 'function'
              ? await Promise.resolve()
                  .then(() => service.getOwnedSessionCwd!(ownerId, sharedSessionId))
                  .catch(() => null)
              : null;
          if (resolvedCwd && ownedCwd && ownedCwd !== resolvedCwd) {
            await service.closeSession?.(ownerId, sharedSessionId).catch(() => undefined);
            throw new Error('Oria session workspace does not match expected task cwd');
          }
          sessionId = sharedSessionId;
          attachedSharedSession = true;
          releaseOwner = bindRpeOwner({
            sessionId: sharedSessionId,
            profile,
            cwd: ownedCwd ?? resolvedCwd,
          });
        } catch (error) {
          if (isProfileMismatchError(error) || task.nativePrompt?.state === 'absent') throw error;
          // Session was deleted, moved to a different workspace, or cannot be resumed;
          // fall through to creating a fresh session bound strictly to resolvedCwd.
        }
      }
      if (!attachedSharedSession) {
        if (task.nativePrompt?.state === 'absent')
          throw new Error('Resume requires the original task session.');
        if (resolvedCwd !== null) {
          const project = await service.upsertProjectPath(ownerId, {
            path: resolvedCwd,
            profile,
          });
          workspace = { workspaceKind: 'project', projectId: project.id, cwd: resolvedCwd };
        }
        if (cancelled || settled) return;
        const session = await service.createSession(ownerId, {
          ...workspace,
          title: task.title,
          ...model,
          ...(profile ? { profile } : {}),
        });
        sessionId = session.sessionId;
        if (cancelled || settled) return;
        if (session.workspaceKind) {
          if (
            profile !== session.profile ||
            session.workspaceKind !== workspace.workspaceKind ||
            (workspace.workspaceKind === 'project' && session.cwd !== workspace.cwd)
          )
            throw new Error('Background session profile or workspace changed during creation.');
          releaseOwner = bindRpeOwner(session);
        }
      }
      if (!sessionId) throw new Error('Oria did not bind a session for this task.');
      sink.session?.(sessionId);
      const posture = task.metadata?.botPermissionPosture;
      if (posture === 'supervised' || posture === 'autonomous') {
        await service.setPermissionMode?.(ownerId, {
          sessionId,
          ...(posture === 'supervised'
            ? { modeId: 'default', executionPolicy: 'strict' }
            : { modeId: 'accept_edits', executionPolicy: 'balanced' }),
        });
      }
      if (cancelled || settled) return;
      const isInitialAttempt =
        task.nativePrompt?.state === 'ready'
          ? task.nativePrompt.includeAttachments
          : !isResume && !task.checkpoint && task.retryCount === 0 && !task.resumeReason;
      const attachmentIds = isInitialAttempt ? taskAttachmentIds(task) : [];
      // Durable notes are appended once at the ledger's dispatch boundary.
      const basePrompt = botTaskPrompt(
        sink.preparePrompt ? { ...task, resumeHint: undefined } : task
      );
      const effectivePrompt = preSubmitSteers.length
        ? `${basePrompt}\n\nAdditional user guidance:\n${preSubmitSteers.join('\n')}`
        : basePrompt;
      const prepared = sink.preparePrompt
        ? await sink.preparePrompt(sessionId, effectivePrompt, attachmentIds)
        : undefined;
      if (cancelled || settled) return;
      const files = prepared?.attachmentIds ?? attachmentIds;
      promptSubmitted = true;
      const receipt = await service.submitPrompt(ownerId, {
        sessionId,
        text: prepared?.text ?? effectivePrompt,
        ...(prepared && { submissionId: prepared.submissionId }),
        ...(files.length ? { attachmentIds: files } : {}),
      });
      if (cancelled || settled) return;
      const admissionId = text(object(receipt).admissionId).trim() || undefined;
      if (prepared && sink.acceptPrompt) sink.acceptPrompt(prepared.submissionId, admissionId);
      else if (admissionId) sink.session?.(sessionId, admissionId);
      // An exact retry can return the terminal receipt without another completion event.
      const outcome = object(object(receipt).receipt);
      if (admissionId && outcome.status === 'terminal' && outcome.outcome === 'completed') {
        backendSettled = true;
        resolveBackendEnded();
        settle({
          ok: true,
          briefing: {
            summary:
              summary.trim() ||
              'Oria Core reports the task finished. Open the session to review its result.',
            artifacts: [...artifacts],
          },
        });
      }
    })().catch((error: unknown) => {
      if (!cancelled && !settled) {
        // A rejected RPC does not identify a live turn that we may interrupt.
        if (promptSubmitted) backendSettled = true;
        settle({ ok: false, error });
      }
    });
    const stop = async () => {
      await launch;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (!sessionId || !promptSubmitted || backendSettled) return;
        const receipt = await service.interrupt(ownerId, sessionId);
        if (!receipt.accepted && !backendSettled)
          throw new Error(receipt.reason || 'Oria rejected task interruption.');
        await Promise.race([
          backendEnded,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(new Error('Oria termination was not confirmed after interruption.')),
              4000
            );
            timer.unref?.();
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
        releaseOwner?.();
        unsubscribe?.();
        if (sessionId) void service.closeSession?.(ownerId, sessionId).catch(() => {});
      }
    };
    let stopping: Promise<void> | undefined;
    const cancel = () => {
      cancelled = true;
      abort.abort();
      return (stopping ??= stop());
    };
    const steer = async (guidance: string): Promise<boolean> => {
      const trimmed = guidance.trim();
      if (!trimmed || cancelled || settled || !service.steer) return false;
      // Never block IPC on `await launch` (gateway cold-boot/waitForReady can take minutes).
      // The ledger includes pending guidance at dispatch. Only a standalone sink needs a buffer.
      if (!sessionId || !promptSubmitted) {
        if (!sink.preparePrompt && preSubmitSteers.length < 32) preSubmitSteers.push(trimmed);
        return false;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const receipt = await Promise.race([
          service.steer(ownerId, { sessionId, text: trimmed }),
          new Promise<{ accepted: false }>((resolve) => {
            timer = setTimeout(() => resolve({ accepted: false }), 5_000);
            timer.unref?.();
          }),
        ]);
        return receipt.accepted;
      } catch {
        return false;
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    return { cancel, pause: cancel, steer };
  }

  resume(task: BotTaskRecord, sink: BotTaskExecutorSink): Promise<BotTaskExecutionHandle> {
    return this.execute(task, sink, undefined, true);
  }

  private waitForReady(signal: AbortSignal, maxDurationMs: number): Promise<void> {
    const service = this.options.service;
    if (signal.aborted) return Promise.reject(new Error('Task cancelled.'));
    if (service.getStatus().state === 'ready') return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      let unsubscribe: (() => void) | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (error?: unknown) => {
        unsubscribe?.();
        if (timer) clearTimeout(timer);
        signal.removeEventListener('abort', aborted);
        if (error) reject(error);
        else resolve();
      };
      const aborted = () => finish(new Error('Task cancelled.'));
      signal.addEventListener('abort', aborted, { once: true });
      unsubscribe = service.onStatus((status) => {
        if (status.state === 'ready') finish();
        else if (status.state === 'invalid')
          finish(new Error(status.failure?.message ?? 'Oria Engine is invalid.'));
      });
      timer = setTimeout(
        () =>
          finish(
            Object.assign(new Error('Timed out waiting for Oria Engine readiness.'), {
              code: 'ETIMEDOUT',
            })
          ),
        maxDurationMs
      );
      timer.unref?.();
      const status = service.getStatus();
      if (status.state === 'ready') finish();
      else if (status.state === 'invalid')
        finish(new Error(status.failure?.message ?? 'Oria Engine is invalid.'));
      else if (status.state === 'stopped')
        void service.initialize().then((ready) => {
          if (ready.state === 'ready') finish();
          else if (ready.state === 'invalid')
            finish(new Error(ready.failure?.message ?? 'Oria Engine is invalid.'));
        }, finish);
    });
  }
}
