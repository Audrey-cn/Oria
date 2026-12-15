import { useEffect, useRef, useState } from 'react';
import type { BotTaskRecord } from '../../../../electron/modules/bot-task-ledger/types';
import {
  buildHandoffReturnNotice,
  isHandoffReturnStatus,
  isHandoffReturned,
  markHandoffReturned,
  readTaskHandoff,
  type HandoffClaimStorage,
} from '../../../shared/lib/botHandoff';
import type { BotCardView, BotLanguage } from '../model/types';

const RETRY_MS = 15_000;

function defaultStorage(): HandoffClaimStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * A handed-over task that finished (or failed) returns a short attributed message to the
 * conversation it came from. The handoff id is the idempotency key three ways: a local claim
 * list shared by windows, an in-flight set, and a fixed engine submission id.
 */
export function useBotHandoffReturns({
  tasks,
  cards,
  language,
  send,
  storage = defaultStorage(),
}: {
  tasks: readonly BotTaskRecord[];
  cards: readonly BotCardView[];
  language: BotLanguage;
  send?: (
    botId: string,
    text: string,
    submissionId: string,
    sessionId: string
  ) => Promise<boolean>;
  storage?: HandoffClaimStorage | null;
}) {
  const inFlight = useRef(new Set<string>());
  const [tick, setTick] = useState(0);
  const waiting = useRef(false);

  useEffect(() => {
    if (!send || !storage) return;
    waiting.current = false;
    for (const task of tasks) {
      if (!isHandoffReturnStatus(task.status)) continue;
      const { envelope, returnTo } = readTaskHandoff(task);
      if (!envelope || !returnTo) continue;
      const id = envelope.handoffId;
      if (isHandoffReturned(storage, id) || inFlight.current.has(id)) continue;
      const origin = cards.find(
        (card) =>
          card.kind === 'direct' && (card.profile ?? card.id) === returnTo.profileId
      );
      const target = cards.find(
        (card) => card.kind === 'direct' && (card.profile ?? card.id) === task.botId
      );
      if (!origin) continue;
      const notice = buildHandoffReturnNotice({
        ref: {
          handoffId: id,
          taskId: task.id,
          targetProfileId: task.botId,
          status: task.status as 'completed' | 'failed',
        },
        botName: target?.displayName ?? task.botId,
        title: task.title,
        language,
      });
      inFlight.current.add(id);
      void send(origin.id, notice.text, notice.submissionId, returnTo.sessionId)
        .then((accepted) => {
          if (accepted) markHandoffReturned(storage, id);
          else waiting.current = true;
        })
        .catch((error: unknown) => {
          // The engine already admitted this submission id with other text (for
          // example after a language switch): the return was delivered once.
          if (String((error as { code?: string })?.code ?? error).includes('ADMISSION_MISMATCH')) {
            markHandoffReturned(storage, id);
            return;
          }
          waiting.current = true;
        })
        .finally(() => {
          inFlight.current.delete(id);
        });
    }
  }, [tasks, cards, language, send, storage, tick]);

  // A busy origin refuses the prompt; try again later rather than dropping the result.
  useEffect(() => {
    const timer = setInterval(() => {
      if (waiting.current) setTick((value) => value + 1);
    }, RETRY_MS);
    return () => clearInterval(timer);
  }, []);
}
