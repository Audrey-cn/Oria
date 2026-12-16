import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type MutableRefObject,
} from 'react';
import { createHandoffEnvelope, handoffTaskMetadata } from '../../../shared/lib/botHandoff';
import { prepareBotPrompt, type BotAttachment } from '../model/botAttachments';
import { readBotBackendConfig } from '../model/botBackendConfig';
import {
  buildCustodyTaskPrompt,
  type CustodyLaunchDecision,
  type PendingCustodyLaunch,
} from '../model/botCustodyMode';
import { resolveBotCustodyMaxRetries } from '../model/botCustodySettings';
import { getBotPermissionPolicy } from '../model/botPermissionPolicy';
import type { BotPendingPrompt } from '../model/botInteractiveCards';
import {
  detectBotCustodyIntent,
  resolveBotPromptDispatch,
  type BotComposerDispatchMode,
} from '../model/botPromptRouter';
import type { BotCardView, BotLanguage } from '../model/types';
import {
  BOT_QUEUE_LIMIT,
  enqueueBotMessage,
  popNextQueuedBotMessage,
} from '../model/botQueueState';
import {
  botComposerQueues,
  emptyBotQueue,
  nextQueueSequence,
  queueDispatching,
  queueFailed,
  queueReady,
  queueRunning,
  readBotQueues,
  subscribeToQueues,
  useBotComposerMode,
  writeBotComposerMode,
  writeBotQueues,
} from './botComposerStores';
import type { BotShellController } from './useBotShell';
import type { BotTasksController } from './useBotTasks';

type TaskNotice = { kind: 'ok' | 'error'; text: string; openTasks?: boolean };

const SUBMISSIONS_PREFIX = 'bot:hosted-submission:';
const inFlightSubmissions = new Set<string>();

async function submissionFingerprint(input: object) {
  const bytes = new TextEncoder().encode(JSON.stringify(input));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join(
    ''
  );
}

const pendingIds = new Map<string, string>();

function readStoredSubmission(key: string): string | undefined {
  try {
    return typeof localStorage === 'undefined'
      ? undefined
      : (localStorage.getItem(SUBMISSIONS_PREFIX + key) ?? pendingIds.get(key));
  } catch {
    return pendingIds.get(key);
  }
}

function writeStoredSubmission(key: string, submissionId: string | undefined): void {
  try {
    if (submissionId) pendingIds.set(key, submissionId);
    else pendingIds.delete(key);
    if (typeof localStorage === 'undefined') return;
    if (submissionId) localStorage.setItem(SUBMISSIONS_PREFIX + key, submissionId);
    else localStorage.removeItem(SUBMISSIONS_PREFIX + key);
  } catch {
    /* storage is best-effort */
  }
}

export function clearBotHostedSubmission(fingerprint: string, submissionId: string): void {
  if (readStoredSubmission(fingerprint) === submissionId) {
    writeStoredSubmission(fingerprint, undefined);
    inFlightSubmissions.delete(submissionId);
  }
}

type HostedReceipt = { id: string; status?: string };
export async function resolveBotHostedSubmission(input: {
  fingerprint: string;
  create: (id: string) => Promise<HostedReceipt | undefined>;
  lookup?: (id: string) => Promise<HostedReceipt | undefined>;
}) {
  const key = input.fingerprint;
  const reserve = () => {
    const pending = readStoredSubmission(key);
    const submissionId = pending || crypto.randomUUID();
    if (inFlightSubmissions.has(submissionId)) return;
    inFlightSubmissions.add(submissionId);
    writeStoredSubmission(key, submissionId);
    return { submissionId, pending };
  };
  const reservation = navigator.locks
    ? await navigator.locks.request(SUBMISSIONS_PREFIX + key, reserve)
    : reserve();
  if (!reservation) return;
  const { submissionId, pending } = reservation;
  try {
    if (pending && input.lookup) {
      const found = await input.lookup(submissionId);
      if (found) return { submissionId, task: found, recovered: true };
    }
    const task = await input.create(submissionId).catch(() => undefined);
    if (task) return { submissionId, task, recovered: false };
    return { submissionId, task: await input.lookup?.(submissionId), recovered: true };
  } catch {
    return { submissionId, task: undefined, recovered: false };
  } finally {
    inFlightSubmissions.delete(submissionId);
  }
}

export interface UseBotQueueAndSubmitOptions {
  controller: BotShellController;
  taskLedger: BotTasksController;
  language: BotLanguage;
  /** Draft/conversation key: the explicit dispatch choice follows this draft. */
  modeKey: string;
  notifyComposer: (text: string) => void;
  aliveRef: MutableRefObject<boolean>;
  draft: string;
  setDraft: (update: string | ((value: string) => string)) => void;
  attachments: BotAttachment[];
  attachmentsRef: MutableRefObject<BotAttachment[]>;
  setAttachments: (update: BotAttachment[] | ((value: BotAttachment[]) => BotAttachment[])) => void;
  sendAttachedPrompt: (text: string) => Promise<boolean>;
  responding: boolean;
  composerDisabled: boolean;
  clearContextDisabled: boolean;
  collecting: number;
  voice: { listening: boolean; finishing: boolean; cancel: () => void };
  pendingPrompt: BotPendingPrompt | null;
  currentApprovalsCount: number;
  hasActiveCustodyTask?: boolean;
  onCustodyIntentDetected?: (launch: PendingCustodyLaunch) => void;
}

export function useBotQueueAndSubmit({
  controller: c,
  taskLedger,
  language,
  modeKey,
  notifyComposer: _notifyComposer,
  aliveRef,
  draft,
  setDraft,
  attachments,
  attachmentsRef,
  setAttachments,
  sendAttachedPrompt,
  responding,
  composerDisabled,
  clearContextDisabled,
  collecting,
  voice,
  pendingPrompt,
  currentApprovalsCount,
  hasActiveCustodyTask = false,
  onCustodyIntentDetected,
}: UseBotQueueAndSubmitOptions) {
  // Bot identity remains stable when the first send creates its session.
  const queueKey = JSON.stringify(['bot', c.selectedBot?.id ?? c.activeSessionId]);
  const composerMode = useBotComposerMode(modeKey);
  const setMode = useCallback(
    (next: BotComposerDispatchMode) => writeBotComposerMode(modeKey, next),
    [modeKey]
  );
  const [taskStates, setTaskStates] = useState<Record<string, TaskNotice | 'submitting'>>({});
  const taskState = taskStates[queueKey];
  const submittingTask = taskState === 'submitting';
  const taskNotice = taskState && taskState !== 'submitting' ? taskState : null;
  const setTaskNotice = useCallback(
    (notice: TaskNotice | null) => {
      setTaskStates((previous) => {
        const next = { ...previous };
        if (notice) next[queueKey] = notice;
        else delete next[queueKey];
        return next;
      });
    },
    [queueKey]
  );
  const queuedItems = useSyncExternalStore(
    subscribeToQueues,
    () => botComposerQueues.get(queueKey) ?? emptyBotQueue
  );
  const onCustodyIntentDetectedRef = useRef(onCustodyIntentDetected);
  onCustodyIntentDetectedRef.current = onCustodyIntentDetected;

  const { createTask } = taskLedger;
  const resolveSessionIdForBot = c.resolveSessionIdForBot;
  const submitHostedTask = useCallback(
    async (
      tier: 'long-running' | 'overnight',
      prompt: string,
      options: {
        attachments?: readonly BotAttachment[];
        custodyMode?: boolean;
        acceptanceCriteria?: string;
        targetBot?: BotCardView;
      } = {}
    ) => {
      const originBot = c.selectedBot;
      const targetBot = options.targetBot ?? originBot;
      if (!targetBot || !originBot || submittingTask) return false;
      setTaskStates((previous) => ({ ...previous, [queueKey]: 'submitting' }));
      const delegated = targetBot.id !== originBot.id;
      const backend = readBotBackendConfig(targetBot.profile);
      const { posture } = getBotPermissionPolicy(targetBot.id);
      const taskAttachments = options.attachments ?? [];
      if (backend.engine !== 'oriaCore' && taskAttachments.length > 0) {
        setTaskNotice({
          kind: 'error',
          text:
            language === 'zh'
              ? 'CLI Bot 暂不支持附件，请移除附件后重试。'
              : 'Attachments are not supported for CLI Bots yet.',
        });
        return false;
      }
      const promptBody = options.acceptanceCriteria
        ? buildCustodyTaskPrompt(prompt, options.acceptanceCriteria, language)
        : prompt;
      let preparedText = promptBody;
      let attachmentIds: string[] = [];
      if (taskAttachments.length > 0) {
        try {
          const prepared = await prepareBotPrompt(
            promptBody,
            taskAttachments,
            language,
            () => aliveRef.current
          );
          preparedText = prepared.text;
          attachmentIds = prepared.attachmentIds;
        } catch (cause) {
          setTaskNotice({
            kind: 'error',
            text:
              cause instanceof Error && cause.message
                ? cause.message
                : language === 'zh'
                  ? '无法准备附件，请重试。'
                  : 'Could not prepare attachments. Try again.',
          });
          return false;
        }
      }
      const activeSessionId = delegated
        ? (resolveSessionIdForBot?.(targetBot) ?? targetBot.sessionId ?? '')
        : (c.activeSessionId ?? '');
      const isCliSession = activeSessionId.startsWith('cli-bot:');
      const sessionId =
        backend.engine === 'oriaCore'
          ? !isCliSession
            ? activeSessionId
            : ''
          : isCliSession
            ? activeSessionId
            : '';
      const customMaxRetries = resolveBotCustodyMaxRetries(targetBot.id);
      const fingerprint = await submissionFingerprint({
        cwd: backend.cwd,
        permissionMode: backend.permissionMode,
        bot: targetBot.id,
        profile: targetBot.profile ?? '',
        session: sessionId,
        backend: backend.engine,
        posture,
        tier,
        ...(customMaxRetries !== undefined ? { maxRetries: customMaxRetries } : {}),
        prompt: preparedText,
        attachmentIds,
      }).catch(() => null);
      if (!fingerprint) {
        setTaskNotice({
          kind: 'error',
          text:
            language === 'zh'
              ? '无法保存提交凭据，尚未派发。'
              : 'Could not prepare a receipt. Nothing was submitted.',
        });
        return false;
      }
      const outcome = await resolveBotHostedSubmission({
        fingerprint,
        lookup: async (id) => {
          const list = window.electronAPI?.botTaskLedger?.list;
          if (!list) throw new Error('Task ledger unavailable');
          const tasks = await list();
          return tasks.find(
            (task) =>
              task.metadata?.submissionId === id &&
              task.botId === (targetBot.profile ?? targetBot.id) &&
              task.backend === backend.engine &&
              task.metadata?.profileId === targetBot.profile &&
              task.prompt === preparedText &&
              task.tier === tier &&
              !task.groupId
          );
        },
        create: (submissionId) =>
          createTask({
            botId: targetBot.profile ?? targetBot.id,
            backend: backend.engine,
            title: prompt.trim().split('\n')[0].slice(0, 80),
            prompt: preparedText,
            tier,
            overnight: tier === 'overnight',
            ...(customMaxRetries !== undefined ? { budget: { maxRetries: customMaxRetries } } : {}),
            ...(backend.cwd ? { cwd: backend.cwd } : {}),
            ...(sessionId ? { sessionId } : {}),
            metadata: {
              profileId: targetBot.profile,
              submissionId,
              ...(options.custodyMode ? { custodyMode: true } : {}),
              ...(options.acceptanceCriteria
                ? { acceptanceCriteria: options.acceptanceCriteria }
                : {}),
              ...(attachmentIds.length ? { attachmentIds } : {}),
              ...(delegated ? { delegatedFromBotId: originBot.id } : {}),
              ...(delegated && c.activeSessionId
                ? handoffTaskMetadata(
                    createHandoffEnvelope({
                      kind: 'custody',
                      handoffId: submissionId,
                      from: {
                        profileId: originBot.profile ?? originBot.id,
                        sessionId: c.activeSessionId,
                      },
                      returnTo: {
                        profileId: originBot.profile ?? originBot.id,
                        sessionId: c.activeSessionId,
                      },
                    })
                  )
                : {}),
              ...(isCliSession && activeSessionId ? { cliSessionKey: activeSessionId } : {}),
              ...(backend.permissionMode ? { permissionMode: backend.permissionMode } : {}),
              botPermissionPosture: posture,
            },
          }).catch(() => undefined),
      });
      if (!outcome) return false;
      if (!aliveRef.current) return !!outcome.task;
      if (outcome.task) {
        clearBotHostedSubmission(fingerprint, outcome.submissionId);
        const failed = ['failed', 'cancelled'].includes(outcome.task.status ?? '');
        const owner = targetBot.displayName;
        setTaskNotice(
          options.custodyMode && !failed && !outcome.recovered
            ? null
            : {
                kind: failed ? 'error' : 'ok',
                openTasks: true,
                text: failed
                  ? language === 'zh'
                    ? '原任务已停止，请打开任务列表查看或重试。'
                    : 'The original task stopped. Open Tasks to inspect or retry it.'
                  : outcome.recovered
                    ? language === 'zh'
                      ? '已找到原任务，没有重复派发。'
                      : 'Found the original task. Nothing was resubmitted.'
                    : language === 'zh'
                      ? '已交给' +
                        owner +
                        (tier === 'overnight' ? '过夜托管' : '进入托管执行') +
                        '。'
                      : 'Handed to ' +
                        owner +
                        (tier === 'overnight' ? ' for overnight custody.' : ' for custody mode.'),
              }
        );
        return true;
      }
      setTaskNotice({
        kind: 'error',
        openTasks: true,
        text:
          language === 'zh'
            ? '暂时无法确认是否接收。草稿已保留，按原方式再提交时会先查原任务。'
            : 'Could not confirm receipt. Your draft is saved. Submitting in the same mode checks the original task first.',
      });
      return false;
    },
    [
      aliveRef,
      c.selectedBot,
      c.activeSessionId,
      createTask,
      language,
      queueKey,
      resolveSessionIdForBot,
      setTaskNotice,
      submittingTask,
    ]
  );

  const submitCustodyLaunch = useCallback(
    async (launch: PendingCustodyLaunch, decision: CustodyLaunchDecision): Promise<boolean> => {
      const targetBot =
        c.allCards.find((card) => card.id === decision.targetBotId) ?? c.selectedBot ?? undefined;
      return submitHostedTask(decision.tier, launch.goalPrompt, {
        attachments: launch.attachments,
        custodyMode: true,
        acceptanceCriteria: decision.acceptanceCriteria,
        targetBot,
      });
    },
    [c.allCards, c.selectedBot, submitHostedTask]
  );

  useEffect(() => {
    const wasRunning = queueRunning.get(queueKey);
    queueRunning.set(queueKey, responding);
    if (wasRunning && !responding) queueReady.add(queueKey);
    if (responding) queueReady.delete(queueKey);
    if (!responding && queueFailed.delete(queueKey)) {
      queueReady.delete(queueKey);
      return;
    }
    if (
      !queueReady.has(queueKey) ||
      queueDispatching.has(queueKey) ||
      !c.selectedBot ||
      responding ||
      submittingTask ||
      composerDisabled ||
      voice.listening ||
      voice.finishing ||
      pendingPrompt ||
      currentApprovalsCount
    )
      return;
    queueReady.delete(queueKey);
    const { state, message } = popNextQueuedBotMessage(readBotQueues(), queueKey);
    if (!message) return;
    queueDispatching.add(queueKey);
    writeBotQueues(state);
    const restore = () => {
      queueDispatching.delete(queueKey);
      queueReady.delete(queueKey);
      // A failed dispatch is not a completed Bot turn. Leave its text queued
      // rather than immediately retrying on the resulting running -> idle edge.
      queueFailed.add(queueKey);
      writeBotQueues({
        ...readBotQueues(),
        [queueKey]: [message, ...(botComposerQueues.get(queueKey) ?? [])],
      });
    };
    const trimmedQueued = message.text.trim();
    if (
      !hasActiveCustodyTask &&
      (message.mode ?? 'chat') === 'chat' &&
      onCustodyIntentDetectedRef.current &&
      c.selectedBot.kind === 'direct'
    ) {
      const queuedIntent = detectBotCustodyIntent(trimmedQueued);
      if (queuedIntent) {
        queueDispatching.delete(queueKey);
        onCustodyIntentDetectedRef.current({
          id: `custody:${Date.now()}:${nextQueueSequence()}`,
          rawPrompt: trimmedQueued,
          goalPrompt: queuedIntent.goalPrompt,
          attachments: [...(message.attachments ?? [])],
          intent: queuedIntent,
          createdAt: Date.now(),
        });
        return;
      }
    }
    const { tier, route, prompt } = resolveBotPromptDispatch(
      message.text,
      message.attachments?.length ?? 0,
      message.mode ?? 'chat'
    );
    const hosted = route === 'hosted-task';
    const dispatch = !hosted
      ? message.attachments?.length
        ? c.sendPrompt(message.text, message.attachments)
        : c.sendPrompt(message.text)
      : submitHostedTask(tier, prompt, { attachments: message.attachments });
    void dispatch.then((accepted) => {
      if (!accepted) {
        restore();
        return;
      }
      queueDispatching.delete(queueKey);
      // Completion may arrive before the send acknowledgement. Wake the dock
      // once more if that edge was waiting for this dispatch to finish.
      const items = botComposerQueues.get(queueKey);
      if (!items?.length) return;
      // Hosted tasks leave the conversation idle, so the next follow-up can start now.
      if (hosted) queueReady.add(queueKey);
      if (queueReady.has(queueKey)) writeBotQueues({ ...readBotQueues(), [queueKey]: [...items] });
    }, restore);
  }, [
    queueKey,
    c,
    responding,
    submittingTask,
    submitHostedTask,
    composerDisabled,
    voice.listening,
    voice.finishing,
    pendingPrompt,
    currentApprovalsCount,
    hasActiveCustodyTask,
    queuedItems,
    aliveRef,
  ]);

  const queueDraft = (text: string, mode: BotComposerDispatchMode = composerMode) => {
    const previous = readBotQueues();
    if (queueDispatching.has(queueKey) && (previous[queueKey]?.length ?? 0) >= BOT_QUEUE_LIMIT - 1)
      return;
    const next = enqueueBotMessage(previous, queueKey, {
      id: `queued:${Date.now()}:${nextQueueSequence()}`,
      text,
      createdAt: Date.now(),
      attachments: attachmentsRef.current,
      // Queue the choice the user made, not a re-read of the keyword later.
      mode,
    });
    if (next === previous) return;
    writeBotQueues(next);
    setDraft('');
    setAttachments([]);
    // The choice belongs to this queued message only; the next draft starts in chat.
    setMode('chat');
  };

  const submit = async (
    event?: FormEvent,
    {
      steer = false,
      text = draft,
      mode: modeOverride,
    }: { steer?: boolean; text?: string; mode?: BotComposerDispatchMode } = {}
  ) => {
    event?.preventDefault();
    if (composerDisabled || collecting || submittingTask || (!text.trim() && !attachments.length))
      return;
    if (responding) {
      if (voice.listening || voice.finishing) return;
      if (!steer) {
        // Voice passes `mode: 'chat'`; queue exactly that, never the stale composer choice.
        queueDraft(text, modeOverride ?? composerMode);
        return;
      }
      // The attachment sender calls c.sendPrompt directly, which owns runtime steering.
      const prevDraft = text;
      setMode('chat');
      setDraft((value) => (value === prevDraft ? '' : value));
      if (!(await sendAttachedPrompt(prevDraft))) {
        setDraft((value) => (value ? value : prevDraft));
      }
      return;
    }
    const trimmed = text.trim();
    if (trimmed === '/clear' && c.clearContext) {
      if (clearContextDisabled) return;
      voice.cancel();
      if (await c.clearContext()) setDraft((value) => (value === text ? '' : value));
      return;
    }
    if (
      !hasActiveCustodyTask &&
      modeOverride === undefined &&
      composerMode === 'chat' &&
      onCustodyIntentDetected &&
      c.selectedBot?.kind === 'direct'
    ) {
      const intent = detectBotCustodyIntent(trimmed);
      if (intent) {
        voice.cancel();
        const capturedAttachments = [...attachmentsRef.current];
        const prevDraft = text;
        setDraft((value) => (value === prevDraft ? '' : value));
        setAttachments([]);
        onCustodyIntentDetected({
          id: `custody:${Date.now()}:${nextQueueSequence()}`,
          rawPrompt: trimmed,
          goalPrompt: intent.goalPrompt,
          attachments: capturedAttachments,
          intent,
          createdAt: Date.now(),
        });
        return;
      }
    }
    const { tier, route } = resolveBotPromptDispatch(
      trimmed,
      attachments.length,
      modeOverride ?? composerMode
    );
    if (route === 'hosted-task') {
      voice.cancel();
      setMode('chat');
      const capturedAttachments = [...attachmentsRef.current];
      const prevDraft = text;
      setDraft((value) => (value === prevDraft ? '' : value));
      setAttachments([]);
      if (!(await submitHostedTask(tier, trimmed, { attachments: capturedAttachments }))) {
        setDraft((value) => (value ? value : prevDraft));
        if (capturedAttachments.length) setAttachments(capturedAttachments);
      }
      return;
    }
    voice.cancel();
    setMode('chat');
    const prevDraft = text;
    setDraft((value) => (value === prevDraft ? '' : value));
    if (!(await sendAttachedPrompt(prevDraft))) {
      setDraft((value) => (value ? value : prevDraft));
    }
  };

  return {
    taskNotice,
    setTaskNotice,
    submittingTask,
    queueKey,
    queuedItems,
    mode: composerMode,
    setMode,
    submit,
    submitCustodyLaunch,
  };
}
