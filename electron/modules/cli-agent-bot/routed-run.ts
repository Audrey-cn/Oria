import type { CliAgentEvent } from '../../preload-api/cli-agent-bot';
import type { CliAgentBotSender, CliAgentBotService } from './service';
import type { BotCliRunInput } from './types';

export type RoutedCliService = Pick<CliAgentBotService, 'resolveTaskRoute' | 'run' | 'stop'>;
let nextSenderId = -3_000_000;

/**
 * Buffer the external result until the process succeeds. On failure, confirm
 * termination before the caller can move the same task to Oria Core.
 */
export async function runRoutedCli(
  service: Pick<RoutedCliService, 'run' | 'stop'>,
  input: BotCliRunInput,
  signal: AbortSignal,
  options?: { isolatedWorkspace?: boolean },
  onNotStarted?: () => void
): Promise<{ runId: string; text: string } | undefined> {
  if (signal.aborted) return;
  let runId: string | undefined;
  let text = '';
  let terminal!: (ok: boolean) => void;
  const completed = new Promise<boolean>((resolve) => {
    terminal = resolve;
  });
  const abort = () => terminal(false);
  const sender: CliAgentBotSender = {
    id: nextSenderId--,
    isDestroyed: () => false,
    once: () => sender,
    send: (_channel, event: CliAgentEvent) => {
      if (event.sessionKey !== input.sessionKey || event.engine !== input.engine) return;
      if (runId !== undefined && runId !== event.runId) return;
      runId = event.runId;
      if (event.type === 'delta') text += event.text ?? '';
      if (event.type === 'done' || event.type === 'error') terminal(event.type === 'done');
    },
  };

  signal.addEventListener('abort', abort, { once: true });
  try {
    const started = await service.run(
      { ...input, detachFromSenderLifecycle: true },
      sender,
      options
    );
    if (started.ok) runId = started.runId;
    else if (!started.mayHaveStarted && !runId) onNotStarted?.();
    if (started.ok && (await completed) && !signal.aborted && text.trim()) {
      return { runId: started.runId, text: text.trim() };
    }
    if (runId) await service.stop(runId, sender.id);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
