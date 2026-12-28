import type { CliAgentBotService, CliAgentBotSender } from '../cli-agent-bot/service';
import type { BotCliRunInput } from '../cli-agent-bot/types';
import type { CliAgentEvent } from '../../preload-api/cli-agent-bot';
import type { BotTaskRecord } from '../bot-task-ledger/types';
import type { BotTaskExecutionHandle, BotTaskExecutor, BotTaskExecutorSink } from './types';
import { botTaskProfile, botTaskPrompt, remainingBotTaskDuration } from './adapter-utils';

type CliMode = 'codex-cli' | 'claude-code' | 'worktree';
export interface CliBotTaskExecutorOptions {
  service: Pick<CliAgentBotService, 'run' | 'cancel'> & Partial<Pick<CliAgentBotService, 'stop'>>;
  mode?: CliMode;
  now?: () => number;
}
let nextSenderId = -1_000_000;

/** CLI processes belong to tasks, independently of renderer WebContents. */
export class CliBotTaskExecutor implements BotTaskExecutor {
  readonly mode: CliMode;
  private readonly owners = new Map<string, number>();
  private readonly now: () => number;

  constructor(private readonly options: CliBotTaskExecutorOptions) {
    this.mode = options.mode ?? 'codex-cli';
    this.now = options.now ?? Date.now;
  }

  async start(task: BotTaskRecord, sink: BotTaskExecutorSink): Promise<BotTaskExecutionHandle> {
    const profile = botTaskProfile(task);
    const prompt = botTaskPrompt(task);
    const dispatch = sink.prepareCli ? await sink.prepareCli(prompt) : undefined;
    const senderId = this.owners.get(task.id) ?? nextSenderId--;
    this.owners.set(task.id, senderId);
    const engine =
      this.mode === 'worktree'
        ? task.metadata?.cliKind === 'claude-code'
          ? 'claude-code'
          : 'codex-cli'
        : this.mode;
    const explicitSessionKey =
      typeof task.metadata?.cliSessionKey === 'string' && task.metadata.cliSessionKey.trim()
        ? task.metadata.cliSessionKey.trim()
        : typeof task.sessionId === 'string' && task.sessionId.startsWith('cli-bot:')
          ? task.sessionId
          : undefined;
    const sessionKey = explicitSessionKey ?? `bot-task:${task.id}`;
    let runId: string | undefined;
    let settled = false;
    let cancelled = false;
    let sessionBound = false;
    let summary = '';
    let stderr = '';
    let resolveEnded!: () => void;
    const ended = new Promise<void>((resolve) => {
      resolveEnded = resolve;
    });
    let ownerReleased = false;
    const releaseOwner = () => {
      if (ownerReleased) return;
      ownerReleased = true;
      this.owners.delete(task.id);
    };
    const settle = (result: Parameters<BotTaskExecutorSink['settled']>[0]) => {
      if (settled) return;
      settled = true;
      releaseOwner();
      resolveEnded();
      if (!cancelled) sink.settled(result);
    };
    const sender: CliAgentBotSender = {
      id: senderId,
      isDestroyed: () => false,
      once: () => sender,
      send: (_channel, value: CliAgentEvent) => {
        if (settled || value.sessionKey !== sessionKey || value.engine !== engine) return;
        if (runId && value.runId !== runId) return;
        if (!runId) runId = value.runId;
        if (cancelled) {
          if (value.type === 'done' || value.type === 'error') {
            settled = true;
            resolveEnded();
          }
          return;
        }
        if (!sessionBound) {
          sessionBound = true;
          sink.session?.(runId);
        }
        sink.event?.({ type: `cli.${value.type}`, payload: value });
        if (value.type === 'delta' || value.type === 'stderr') {
          const text = value.text ?? '';
          if (value.type === 'delta') summary = (summary + text).slice(-16_000);
          else stderr = (stderr + text).slice(-16_384);
          sink.output({ text, stream: value.type === 'delta' ? 'assistant' : 'stderr' });
        } else if (value.type === 'done') {
          settle({
            ok: true,
            briefing: {
              summary: summary.trim() || 'CLI task completed.',
              artifacts: [],
            },
          });
        } else {
          const message = value.error ?? `CLI exited with code ${value.exitCode ?? 'unknown'}.`;
          settle({
            ok: false,
            error: new Error(
              `${message}${stderr && !message.includes(stderr.trim()) ? `\n${stderr.trim()}` : ''}`
            ),
          });
        }
      },
    };
    const cwd =
      task.cwd ?? (typeof task.metadata?.cwd === 'string' ? task.metadata.cwd : undefined);
    const botPosture = task.metadata?.botPermissionPosture;
    const permissionPosture =
      botPosture === undefined ? task.metadata?.permissionPosture : undefined;
    const launch = this.options.service
      .run(
        {
          engine,
          profile,
          prompt: dispatch?.text ?? prompt,
          sessionKey,
          ...(cwd !== undefined ? { cwd } : {}),
          permissionMode:
            botPosture !== 'supervised' && task.metadata?.permissionMode === 'workspace-write'
              ? 'workspace-write'
              : 'read-only',
          ...(permissionPosture === 'standard' || permissionPosture === 'autonomous'
            ? { permissionPosture }
            : {}),
          maxDurationMs: remainingBotTaskDuration(task, this.now()),
          detachFromSenderLifecycle: true,
        } satisfies BotCliRunInput,
        sender
      )
      .then(
        (result) => {
          if (!result.ok) {
            const fail = () => settle({ ok: false, error: new Error(result.error) });
            if (
              dispatch &&
              !runId &&
              !result.mayHaveStarted &&
              !cancelled &&
              !settled &&
              sink.cliNotStarted
            )
              return sink
                .cliNotStarted(dispatch.id)
                .then(fail, (error: unknown) => settle({ ok: false, error }));
            fail();
          } else {
            runId = result.runId;
            if (!sessionBound && !cancelled) {
              sessionBound = true;
              sink.session?.(result.runId);
            }
          }
        },
        (error: unknown) => settle({ ok: false, error })
      );
    const cancel = async () => {
      cancelled = true;
      releaseOwner();
      await launch;
      if (!runId) return;
      if (this.options.service.stop) await this.options.service.stop(runId, senderId);
      else {
        this.options.service.cancel(runId, senderId);
        if (!settled) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              ended,
              new Promise<void>((_resolve, reject) => {
                timer = setTimeout(
                  () => reject(new Error('CLI process exit was not confirmed after termination.')),
                  4000
                );
                timer.unref?.();
              }),
            ]);
          } finally {
            if (timer) clearTimeout(timer);
          }
        }
      }
    };
    return { cancel, pause: cancel };
  }

  resume(task: BotTaskRecord, sink: BotTaskExecutorSink): Promise<BotTaskExecutionHandle> {
    return this.start(task, sink);
  }
}
