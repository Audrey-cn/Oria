import type { CliRoutingSelection, CliRoutingSlot } from '../../../src/types/electron-api-features';
import {
  defaultRoutingSelection,
  parseApiRoutingTarget,
  routingSlots,
} from '../../shared/cli-routing';
import type { BotTaskRecord } from '../bot-task-ledger/types';
import { runRoutedCli, type RoutedCliService } from '../cli-agent-bot/routed-run';
import { loggerService } from '../logger/service';
import { getVaultConfig } from '../memory/vault';
import { createRsiRouteRecorder } from '../rsi/route-outcome';
import { readAcceptedSlotWorkflowRules } from '../rsi/vault-review';
import { botTaskProfile, botTaskPrompt, remainingBotTaskDuration } from './adapter-utils';
import type { OriaCoreBotTaskExecutor } from './oria-core-adapter';
import type { BotTaskExecutionHandle, BotTaskExecutor, BotTaskExecutorSink } from './types';

function routingSlot(task: BotTaskRecord): CliRoutingSlot {
  const explicit = routingSlots.find((slot) => slot === task.metadata?.routingSlot);
  if (explicit) return explicit;
  const text = `${task.title}\n${task.prompt.slice(0, 1200)}`;
  if (
    /\b(architecture|architectural|system design|design review|security audit|threat model)\b|架构|系统设计|安全审查/iu.test(
      text
    )
  )
    return 'architecture';
  if (
    /\b(documentation|readme|technical writing|write (?:a |the )?report|research)\b|写作|文档|调研|研究报告/iu.test(
      text
    )
  )
    return 'docs';
  if (
    /\b(front[ -]?end|ui|ux|css|react|vue|svelte|screenshot|visual design)\b|前端|界面|交互|截图|视觉/iu.test(
      text
    )
  )
    return 'frontend';
  return 'coding';
}

async function withSlotPreflight(
  task: BotTaskRecord,
  slot: CliRoutingSlot
): Promise<BotTaskRecord> {
  try {
    const { vaultPath } = await getVaultConfig();
    const rules = await readAcceptedSlotWorkflowRules(vaultPath, slot);
    if (rules.length === 0) return task;
    const guidance = rules.slice(-3).map(
      ({ rationale }) =>
        `- ${rationale
          .replace(/[\s\p{Cc}]+/gu, ' ')
          .trim()
          .slice(0, 400)}`
    );
    return {
      ...task,
      prompt: [
        task.prompt,
        'User-reviewed workflow preflight. Apply these checks where consistent with the task and its permissions:',
        ...guidance,
      ].join('\n\n'),
    };
  } catch (error) {
    loggerService.log('warn', 'Could not load accepted workflow rules', 'rsi', {
      slot,
      error: error instanceof Error ? error.name : typeof error,
    });
    return task;
  }
}

/** Applies task routing at the desktop runner boundary, including resumed tasks. */
export class RoutedBotTaskExecutor implements BotTaskExecutor {
  readonly mode = 'oriaCore' as const;
  constructor(
    private readonly core: Pick<OriaCoreBotTaskExecutor, 'start'>,
    private readonly cli: RoutedCliService,
    private readonly now: () => number = Date.now
  ) {}

  async start(task: BotTaskRecord, sink: BotTaskExecutorSink): Promise<BotTaskExecutionHandle> {
    const slot = routingSlot(task);
    let route;
    try {
      route = this.cli.resolveTaskRoute(slot);
    } catch {
      route = { ...defaultRoutingSelection };
    }
    const executionTask = await withSlotPreflight(task, slot);
    const trackRoute = createRsiRouteRecorder(slot, this.now);
    const startCore = async (selection: CliRoutingSelection, retried: boolean) => {
      const record = trackRoute(selection, retried);
      try {
        return await this.core.start(
          executionTask,
          {
            ...sink,
            settled(result) {
              record(result.ok);
              sink.settled(result);
            },
          },
          parseApiRoutingTarget(selection.model)
        );
      } catch (error) {
        record(false);
        throw error;
      }
    };
    const retried = task.retryCount > 0;
    if (route.engine === 'oria-core') return startCore(route, retried);
    if (task.nativePrompt?.state === 'absent')
      throw new Error('Retry requires the original Oria Core route.');

    const abort = new AbortController();
    const profile = botTaskProfile(task);
    const botPosture = task.metadata?.botPermissionPosture;
    const permissionPosture =
      botPosture === undefined ? task.metadata?.permissionPosture : undefined;
    const budget = remainingBotTaskDuration(task, this.now());
    // Keep time available for the native attempt if the CLI stalls.
    const maxDurationMs = Math.min(30 * 60_000, budget - Math.min(30_000, Math.floor(budget / 2)));
    let coreHandle: BotTaskExecutionHandle | undefined;
    const recordCli = trackRoute(route, retried);
    const prompt = botTaskPrompt(executionTask);
    const dispatch = sink.prepareCli ? await sink.prepareCli(prompt) : undefined;
    let notStarted = false;
    const work = runRoutedCli(
      this.cli,
      {
        engine: route.engine,
        model: route.model,
        profile,
        sessionKey: `bot-task:${task.id}`,
        prompt: dispatch?.text ?? prompt,
        cwd: task.cwd ?? (typeof task.metadata?.cwd === 'string' ? task.metadata.cwd : undefined),
        permissionMode:
          botPosture !== 'supervised' && task.metadata?.permissionMode === 'workspace-write'
            ? 'workspace-write'
            : 'read-only',
        ...(permissionPosture === 'standard' || permissionPosture === 'autonomous'
          ? { permissionPosture }
          : {}),
        maxDurationMs,
      },
      abort.signal,
      undefined,
      () => {
        notStarted = true;
      }
    )
      .then(async (result) => {
        if (abort.signal.aborted) return;
        recordCli(Boolean(result));
        if (result) {
          sink.session?.(result.runId);
          sink.output({ stream: 'assistant', text: result.text });
          sink.settled({
            ok: true,
            briefing: { summary: result.text.slice(-16_000), artifacts: [] },
          });
          return;
        }
        if (dispatch) {
          if (!notStarted || !sink.cliNotStarted) {
            sink.settled({ ok: false, error: new Error('CLI execution could not be confirmed.') });
            return;
          }
          await sink.cliNotStarted(dispatch.id);
          if (abort.signal.aborted) return;
        }
        const fallback =
          route.fallback?.engine === 'oria-core' ? route.fallback : defaultRoutingSelection;
        coreHandle = await startCore(fallback, true);
      })
      .catch((error: unknown) => {
        if (abort.signal.aborted) throw error;
        recordCli(false);
        sink.settled({ ok: false, error });
      });
    // The task runner can await the same operation when cancelling or pausing.
    void work.catch(() => {});
    const cancel = async () => {
      abort.abort();
      await work;
      await coreHandle?.cancel();
    };
    const pause = async () => {
      abort.abort();
      await work;
      if (coreHandle?.pause) await coreHandle.pause();
      else await coreHandle?.cancel();
    };
    return { cancel, pause };
  }

  resume(task: BotTaskRecord, sink: BotTaskExecutorSink): Promise<BotTaskExecutionHandle> {
    return this.start(task, sink);
  }
}
