import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { i18n, tLang } from '@/shared/i18n';
import { sendAgentMessage } from '../../desktop-bridge';
import { useAppStore } from '../../../stores/useAppStore';
import type { AppSettings } from '../../../types';
import type { ChatMessage, MessageSource, ProjectItem } from '../../../entities/session';

type SideChatApprovalChoice = Parameters<
  Window['electronAPI']['oriaCore']['respondApproval']
>[0]['choice'];

export interface SideChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
  source?: MessageSource;
  pendingRequest?: SideChatRequest;
}

interface SideChatRequest {
  kind: 'clarify' | 'approval' | 'sudo' | 'secret';
  sessionId: string;
  requestId: string;
  question: string;
  choices?: SideChatApprovalChoice[];
}
type SideChatResponse = AgentMessageResponse & { pendingRequest?: SideChatRequest };
class SideChatResponseRejected extends Error {}

const SIDE_CHAT_HISTORY_KEY = 'oria:side-chat-history:v1';
const MAX_HISTORY_SESSIONS = 30;
const MAX_HISTORY_MESSAGES = 24;
type SideChatHistory = Record<string, SideChatMessage[]>;

function boundedHistory(history: SideChatHistory): SideChatHistory {
  return Object.fromEntries(
    Object.entries(history)
      .filter(([, messages]) => messages.length > 0)
      .sort(([, a], [, b]) => b.at(-1)!.timestamp.getTime() - a.at(-1)!.timestamp.getTime())
      .slice(0, MAX_HISTORY_SESSIONS)
      .map(([id, messages]) => [
        id,
        messages.slice(-MAX_HISTORY_MESSAGES).map(({ id, role, content, timestamp, source }) => ({
          id,
          role,
          content,
          timestamp,
          source,
        })),
      ])
  );
}

function readSideChatHistory(): SideChatHistory {
  try {
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(SIDE_CHAT_HISTORY_KEY) ?? 'null'
    );
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
    const history = Object.fromEntries(
      Object.entries(stored).flatMap(([sessionId, value]) => {
        if (!sessionId || !Array.isArray(value)) return [];
        const messages = value.slice(-MAX_HISTORY_MESSAGES).flatMap((item): SideChatMessage[] => {
          if (
            !item ||
            typeof item.id !== 'string' ||
            typeof item.content !== 'string' ||
            (item.role !== 'user' && item.role !== 'assistant') ||
            typeof item.timestamp !== 'string'
          )
            return [];
          const timestamp = new Date(item.timestamp);
          if (!Number.isFinite(timestamp.getTime())) return [];
          const source = item.source;
          return [
            {
              id: item.id,
              role: item.role,
              content: item.content,
              timestamp,
              source:
                source === 'newcc-native' || source === 'fallback' || source === 'browser-preview'
                  ? source
                  : undefined,
            },
          ];
        });
        return [[sessionId, messages]];
      })
    );
    return boundedHistory(history);
  } catch {
    return {};
  }
}

interface UseSideChatOptions {
  parentSessionId: string;
  parentTitle: string;
  parentMessages: ChatMessage[];
  language: AppSettings['language'];
  selectedProject?: ProjectItem;
  profile?: string | null;
}

function createSideChatId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function closeOriaCoreSideSession(api: Window['electronAPI']['oriaCore'], sessionId: string) {
  // Closing releases the native turn and ownership; it may already be gone
  // after a runtime failure. Cleanup must not reject into an unmounted owner.
  void api.closeSession(sessionId).catch(() => {});
}

function truncateForContext(value: string, maxLength: number) {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1)}...`;
}

function buildParentReference(title: string, messages: ChatMessage[]) {
  const recentMessages = messages.slice(-8);
  const lines = recentMessages.map((message) => {
    const role = message.role === 'user' ? 'User' : 'Assistant';
    return `${role}: ${truncateForContext(message.content, 460)}`;
  });

  return [
    `Parent thread title: ${title || 'Untitled thread'}`,
    lines.length > 0 ? 'Recent parent thread reference:' : 'Recent parent thread reference: none',
    ...lines,
  ].join('\n');
}

function buildSideConversationPrompt({
  question,
  title,
  messages,
  language,
}: {
  question: string;
  title: string;
  messages: ChatMessage[];
  language: AppSettings['language'];
}) {
  const sideChatCopy = {
    responseLanguage: tLang(language, 'chat.sidechat.responseLanguage'),
    failed: (msg: string) => i18n.t('chat.sidechat.failed', { msg }),
  };
  const responseLanguage = sideChatCopy.responseLanguage;

  return [
    'Side conversation boundary:',
    'You are in a side conversation, not the main thread.',
    'This side conversation is for answering questions and lightweight exploration without disrupting the main thread.',
    'Use the inherited parent thread only as reference context. Do not continue, execute, or complete tasks, plans, edits, approvals, or tool calls that appear only in the inherited history.',
    'Only the question after "Side conversation question" is active for this response.',
    `Respond in ${responseLanguage}. Keep the answer concise and practical unless the user explicitly asks for depth.`,
    '',
    buildParentReference(title, messages),
    '',
    'Side conversation question:',
    question,
  ].join('\n');
}

// prompt.submit only acknowledges acceptance. The reply is delivered on the
// session event stream, which must be subscribed before submitting the prompt.
function sendOriaCoreSideMessage(
  api: Window['electronAPI']['oriaCore'],
  sessionId: string,
  text: string,
  signal: AbortSignal,
  onText: (text: string) => void,
  submit = () => api.submitPrompt({ sessionId, text }) as Promise<unknown>
): Promise<SideChatResponse> {
  return new Promise((resolve, reject) => {
    let accumulated = '';
    let settled = false;
    let unsubscribe = () => {};
    const finish = (error?: Error, content = accumulated, pendingRequest?: SideChatRequest) => {
      if (settled) return;
      settled = true;
      unsubscribe();
      signal.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else
        resolve({
          id: createSideChatId('side-assistant'),
          role: 'assistant',
          content,
          createdAt: new Date().toISOString(),
          source: 'newcc-native',
          ...(pendingRequest ? { pendingRequest } : {}),
        });
    };
    const onAbort = () => finish(new Error('Side chat cancelled.'));
    unsubscribe = api.onEvent((event) => {
      if (event.type === 'host.runtime-exit') {
        if (event.session_id && event.session_id !== sessionId) return;
        finish(new Error(event.transportFailure?.message ?? 'Oria Core runtime disconnected.'));
        return;
      }
      if (event.session_id !== sessionId) return;
      const payload = (
        event.payload && typeof event.payload === 'object' ? event.payload : {}
      ) as Record<string, unknown>;
      if (
        ['clarify.request', 'approval.request', 'sudo.request', 'secret.request'].includes(
          event.type
        )
      ) {
        const kind = event.type.split('.')[0] as SideChatRequest['kind'];
        const requestId =
          kind === 'approval' ? (payload.approval_id ?? payload.approvalId) : payload.request_id;
        const question =
          [payload.question, payload.prompt, payload.summary, payload.command].find(
            (value): value is string => typeof value === 'string' && !!value.trim()
          ) ?? '需要回复才能继续 / A response is needed to continue';
        if (typeof requestId !== 'string' || !requestId.trim()) {
          finish(new Error('交互请求缺少标识 / Interactive request has no ID'));
          return;
        }
        const choices = Array.isArray(payload.choices)
          ? payload.choices.filter((choice): choice is SideChatApprovalChoice =>
              ['once', 'session', 'always', 'deny'].includes(String(choice))
            )
          : undefined;
        finish(undefined, question, {
          kind,
          sessionId,
          requestId,
          question,
          ...(choices ? { choices } : {}),
        });
      } else if (event.type === 'message.delta' && typeof payload.text === 'string') {
        accumulated += payload.text;
        onText(accumulated);
      } else if (event.type === 'message.complete' || event.type === 'turn.completed') {
        const content =
          (typeof payload.text === 'string' && payload.text) ||
          (typeof payload.rendered === 'string' && payload.rendered) ||
          accumulated;
        if (payload.status === 'error' || payload.status === 'interrupted') {
          finish(new Error(content || 'Side chat interrupted.'));
        } else {
          finish(
            content ? undefined : new Error('Oria Core returned no assistant reply.'),
            content
          );
        }
      } else if (['turn.failed', 'turn.error', 'turn.interrupted', 'error'].includes(event.type)) {
        const error = payload.error;
        const message =
          typeof error === 'string'
            ? error
            : error &&
                typeof error === 'object' &&
                'message' in error &&
                typeof error.message === 'string'
              ? error.message
              : typeof payload.message === 'string'
                ? payload.message
                : 'Side chat failed.';
        finish(new Error(message));
      }
    });
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    else
      void submit().catch((cause: unknown) => {
        finish(cause instanceof Error ? cause : new Error(String(cause)));
      });
  });
}

export function useSideChat({
  parentSessionId,
  parentTitle,
  parentMessages,
  language,
  selectedProject,
  profile,
}: UseSideChatOptions) {
  const [messagesBySession, setMessagesBySession] = useState(readSideChatHistory);
  useEffect(() => {
    try {
      // Pending requests are tied to the live runtime and cannot be resumed from history.
      window.localStorage.setItem(
        SIDE_CHAT_HISTORY_KEY,
        JSON.stringify(boundedHistory(messagesBySession))
      );
    } catch {
      // Keep using the in-memory history when storage is unavailable.
    }
  }, [messagesBySession]);
  const [draftsBySession, setDraftsBySession] = useState<Record<string, string>>({});
  const [respondingBySession, setRespondingBySession] = useState<Record<string, boolean>>({});
  const [streamsBySession, setStreamsBySession] = useState<Record<string, string>>({});
  const [errorsBySession, setErrorsBySession] = useState<Record<string, string>>({});
  const oriaCoreSessionsRef = useRef(new Map<string, string>());
  const pendingRequestsRef = useRef(new Map<string, SideChatRequest>());
  const requestsRef = useRef(new Map<string, AbortController>());
  const activeSideSessionIdRef = useRef('');
  const accumulatedTextRef = useRef('');

  const sideSessionId = parentSessionId ? `side:${parentSessionId}` : '';
  const messages = useMemo(
    () => (parentSessionId ? (messagesBySession[parentSessionId] ?? []) : []),
    [messagesBySession, parentSessionId]
  );
  const input = parentSessionId ? (draftsBySession[parentSessionId] ?? '') : '';
  const isResponding = respondingBySession[parentSessionId] ?? false;
  const streamingText = streamsBySession[parentSessionId] ?? '';
  const error = errorsBySession[parentSessionId] ?? '';
  const pendingRequest = pendingRequestsRef.current.get(parentSessionId) ?? null;
  const setStreamingText = useCallback(
    (value: string, owner = parentSessionId) => {
      setStreamsBySession((current) => ({ ...current, [owner]: value }));
    },
    [parentSessionId]
  );
  const setError = useCallback(
    (value: string, owner = parentSessionId) => {
      setErrorsBySession((current) => ({ ...current, [owner]: value }));
    },
    [parentSessionId]
  );

  useEffect(() => {
    const requests = requestsRef.current;
    const sessions = oriaCoreSessionsRef.current;
    const api = window.electronAPI?.oriaCore;
    return () => {
      const pending = [...requests.values()];
      requests.clear();
      pending.forEach((request) => request.abort());
      if (api) sessions.forEach((sessionId) => closeOriaCoreSideSession(api, sessionId));
      sessions.clear();
    };
  }, []);

  useEffect(() => {
    activeSideSessionIdRef.current = sideSessionId;
    accumulatedTextRef.current = '';
  }, [sideSessionId]);

  useEffect(() => {
    // Hermes uses its native stream below; compat agent events do not carry replies.
    const api = !window.electronAPI?.oriaCore ? window.electronAPI?.agent : undefined;
    if (!api) return;

    const onStart = (event: { sessionId: string }) => {
      if (event.sessionId !== activeSideSessionIdRef.current) return;
      accumulatedTextRef.current = '';
      setStreamsBySession((current) => ({ ...current, [event.sessionId.slice(5)]: '' }));
      setErrorsBySession((current) => ({ ...current, [event.sessionId.slice(5)]: '' }));
    };
    const onDelta = (event: {
      sessionId: string;
      delta?: string;
      accumulated?: string;
      text?: string;
    }) => {
      if (event.sessionId !== activeSideSessionIdRef.current) return;
      const nextText =
        event.accumulated ?? `${accumulatedTextRef.current}${event.delta ?? event.text ?? ''}`;
      accumulatedTextRef.current = nextText;
      setStreamsBySession((current) => ({ ...current, [event.sessionId.slice(5)]: nextText }));
    };
    const onEnd = (event: { sessionId: string; content: string }) => {
      if (event.sessionId !== activeSideSessionIdRef.current) return;
      accumulatedTextRef.current = event.content;
      setStreamsBySession((current) => ({ ...current, [event.sessionId.slice(5)]: event.content }));
    };
    const onError = (event: { sessionId: string; error: string }) => {
      if (event.sessionId !== activeSideSessionIdRef.current) return;
      accumulatedTextRef.current = '';
      setErrorsBySession((current) => ({ ...current, [event.sessionId.slice(5)]: event.error }));
      setStreamsBySession((current) => ({ ...current, [event.sessionId.slice(5)]: '' }));
    };
    const offStart = api.onStart?.(onStart) ?? (() => {});
    const offDelta = api.onDelta?.(onDelta) ?? (() => {});
    const offFinish = api.onFinish?.(onEnd) ?? (() => {});
    const offError = api.onError?.(onError) ?? (() => {});

    return () => {
      offStart();
      offDelta();
      offFinish();
      offError();
    };
  }, []);

  const setInput = useCallback(
    (value: string) => {
      if (!parentSessionId) return;
      setDraftsBySession((current) => ({ ...current, [parentSessionId]: value }));
    },
    [parentSessionId]
  );

  const clear = useCallback(() => {
    if (!parentSessionId) return;
    const request = requestsRef.current.get(parentSessionId);
    requestsRef.current.delete(parentSessionId);
    request?.abort();
    const sessionId = oriaCoreSessionsRef.current.get(parentSessionId);
    oriaCoreSessionsRef.current.delete(parentSessionId);
    pendingRequestsRef.current.delete(parentSessionId);
    const api = window.electronAPI?.oriaCore;
    if (api && sessionId) closeOriaCoreSideSession(api, sessionId);
    setRespondingBySession((current) => ({ ...current, [parentSessionId]: false }));
    setMessagesBySession((current) => ({ ...current, [parentSessionId]: [] }));
    setDraftsBySession((current) => ({ ...current, [parentSessionId]: '' }));
    setStreamingText('');
    setError('');
  }, [parentSessionId, setStreamingText, setError]);

  const send = useCallback(async () => {
    const pending = pendingRequestsRef.current.get(parentSessionId);
    const question = pending?.kind === 'sudo' || pending?.kind === 'secret' ? input : input.trim();
    if (!question || !parentSessionId || !sideSessionId || requestsRef.current.has(parentSessionId))
      return;
    if (pending?.kind === 'approval') {
      const choices = pending.choices?.length
        ? pending.choices
        : ['once', 'session', 'always', 'deny'];
      if (!choices.includes(question as SideChatApprovalChoice)) {
        setError(language === 'zh' ? '请选择有效的审批选项' : 'Select a valid approval choice');
        return;
      }
    }
    const request = new AbortController();
    requestsRef.current.set(parentSessionId, request);
    const isCurrent = () => requestsRef.current.get(parentSessionId) === request;

    const userMessage: SideChatMessage = {
      id: createSideChatId('side-user'),
      role: 'user',
      content:
        pending?.kind === 'secret' || pending?.kind === 'sudo'
          ? language === 'zh'
            ? '已提供私密回复'
            : 'Private response provided'
          : question,
      timestamp: new Date(),
    };

    setMessagesBySession((current) => ({
      ...current,
      [parentSessionId]: [...(current[parentSessionId] ?? []), userMessage],
    }));
    setDraftsBySession((current) => ({ ...current, [parentSessionId]: '' }));
    setRespondingBySession((current) => ({ ...current, [parentSessionId]: true }));
    setStreamingText('');
    setError('');

    if (!window.electronAPI?.oriaCore && !window.electronAPI?.agent) {
      const previewPrompt = buildSideConversationPrompt({
        question,
        title: parentTitle,
        messages: parentMessages,
        language,
      });
      const previewMessage: SideChatMessage = {
        id: createSideChatId('side-assistant'),
        role: 'assistant',
        content: i18n.t('chat.sidechat.browserPreview', { question, prompt: previewPrompt }),
        timestamp: new Date(),
        source: 'browser-preview',
      };
      setMessagesBySession((current) => ({
        ...current,
        [parentSessionId]: [...(current[parentSessionId] ?? []), previewMessage],
      }));
      requestsRef.current.delete(parentSessionId);
      setRespondingBySession((current) => ({ ...current, [parentSessionId]: false }));
      return;
    }

    try {
      const oriaCore = window.electronAPI?.oriaCore;
      let response: SideChatResponse;
      if (oriaCore) {
        let sessionId = oriaCoreSessionsRef.current.get(parentSessionId);
        if (!sessionId) {
          const created = await oriaCore.createSession({
            title: `Side chat: ${parentTitle || 'Untitled thread'}`,
            workbenchStyle: true,
            ...(useAppStore.getState().settings.skillCreationMode === 'curated'
              ? { skillCreationMode: 'curated' as const }
              : {}),
            ...(profile ? { profile } : {}),
            ...(selectedProject
              ? {
                  workspaceKind: 'project',
                  projectId: selectedProject.oriaCoreProjectId ?? selectedProject.id,
                  cwd: selectedProject.rootPath,
                }
              : { workspaceKind: 'projectless' }),
          });
          if (!isCurrent()) {
            closeOriaCoreSideSession(oriaCore, created.sessionId);
            return;
          }
          sessionId = created.sessionId;
          oriaCoreSessionsRef.current.set(parentSessionId, sessionId);
        }
        response = await sendOriaCoreSideMessage(
          oriaCore,
          sessionId,
          pending
            ? ''
            : buildSideConversationPrompt({
                question,
                title: parentTitle,
                messages: parentMessages,
                language,
              }),
          request.signal,
          (text) => {
            if (isCurrent()) setStreamingText(text);
          },
          pending
            ? async () => {
                if (pending.sessionId !== sessionId)
                  throw new Error('交互请求已失效 / Request expired');
                const retryable = (cause: unknown): never => {
                  throw new SideChatResponseRejected(
                    cause instanceof Error ? cause.message : String(cause)
                  );
                };
                if (pending.kind === 'approval') {
                  const result = await oriaCore
                    .respondApproval({
                      sessionId,
                      approvalId: pending.requestId,
                      choice: question as SideChatApprovalChoice,
                    })
                    .catch(retryable);
                  if (result.resolved === 0)
                    throw new Error('审批已过期或已处理 / Approval expired or already resolved');
                } else if (pending.kind === 'clarify')
                  await oriaCore
                    .respond({
                      kind: 'clarify',
                      sessionId,
                      requestId: pending.requestId,
                      answer: question,
                    })
                    .catch(retryable);
                else if (pending.kind === 'sudo')
                  await oriaCore
                    .respond({
                      kind: 'sudo',
                      sessionId,
                      requestId: pending.requestId,
                      password: question,
                    })
                    .catch(retryable);
                else
                  await oriaCore
                    .respond({
                      kind: 'secret',
                      sessionId,
                      requestId: pending.requestId,
                      value: question,
                    })
                    .catch(retryable);
              }
            : undefined
        );
      } else
        response = await sendAgentMessage({
          sessionId: sideSessionId,
          message: question,
          mode: 'side-chat',
          parentSessionId,
          parentTitle,
          projectContext: selectedProject
            ? {
                name: selectedProject.name,
                rootPath: selectedProject.rootPath,
              }
            : undefined,
        });
      if (!isCurrent()) return;
      pendingRequestsRef.current.delete(parentSessionId);
      if (response.pendingRequest)
        pendingRequestsRef.current.set(parentSessionId, response.pendingRequest);

      const assistantMessage: SideChatMessage = {
        id: response.id || createSideChatId('side-assistant'),
        role: 'assistant',
        content: response.content,
        timestamp: new Date(response.createdAt),
        source: response.source,
        pendingRequest: response.pendingRequest,
      };

      setMessagesBySession((current) => ({
        ...current,
        [parentSessionId]: [
          ...(current[parentSessionId] ?? []).map((message) => ({
            ...message,
            pendingRequest: undefined,
          })),
          assistantMessage,
        ],
      }));
    } catch (sendError) {
      if (!isCurrent()) return;
      if (pending && sendError instanceof SideChatResponseRejected) {
        setError(sendError.message);
        return;
      }
      // A failed/terminated runtime may no longer own this live session.
      const sessionId = oriaCoreSessionsRef.current.get(parentSessionId);
      oriaCoreSessionsRef.current.delete(parentSessionId);
      pendingRequestsRef.current.delete(parentSessionId);
      const api = window.electronAPI?.oriaCore;
      if (api && sessionId) closeOriaCoreSideSession(api, sessionId);
      const message = sendError instanceof Error ? sendError.message : 'Side chat failed.';
      setError(message);
      const assistantMessage: SideChatMessage = {
        id: createSideChatId('side-error'),
        role: 'assistant',
        content: i18n.t('chat.sidechat.failed', { msg: message }),
        timestamp: new Date(),
        source: 'fallback',
      };
      setMessagesBySession((current) => ({
        ...current,
        [parentSessionId]: [
          ...(current[parentSessionId] ?? []).map((message) => ({
            ...message,
            pendingRequest: undefined,
          })),
          assistantMessage,
        ],
      }));
    } finally {
      if (isCurrent()) {
        requestsRef.current.delete(parentSessionId);
        setStreamingText('');
        setRespondingBySession((current) => ({ ...current, [parentSessionId]: false }));
      }
    }
  }, [
    input,
    language,
    parentMessages,
    parentSessionId,
    parentTitle,
    selectedProject,
    sideSessionId,
    profile,
    setStreamingText,
    setError,
  ]);

  return {
    messages,
    input,
    isResponding,
    streamingText,
    error,
    pendingRequest,
    setInput,
    send,
    clear,
  };
}
