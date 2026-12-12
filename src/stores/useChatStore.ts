/**
 * useChatStore — 统一 Agent 线程/Turn/消息状态管理
 *
 * 渐进替换 useChatShellOrchestrator 中分散的 useState。
 */

import { create } from 'zustand';
import type { ChatSession } from '../entities/session';

// ──── 基础类型 ────

export type ThreadStatus = 'idle' | 'running' | 'completed' | 'aborted' | 'error';
export type ThreadMode = 'agent' | 'plan';

export type ThreadSummary = {
  id: string;
  title: string;
  mode: ThreadMode;
  status: ThreadStatus;
  createdAt: string;
  updatedAt: string;
  lastTurnId?: string;
  messageCount: number;
  workspaceRoot?: string;
};

export type ChatBlock = {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  kind:
    | 'user_message'
    | 'assistant_text'
    | 'assistant_reasoning'
    | 'tool_call'
    | 'tool_result'
    | 'approval'
    | 'user_input'
    | 'compaction'
    | 'error';
  status: 'pending' | 'running' | 'completed' | 'failed' | 'aborted';
  /** 消息文本内容 */
  text?: string;
  /** 工具调用名称 */
  toolName?: string;
  /** 工具调用 ID */
  callId?: string;
  /** 工具调用参数 */
  toolInput?: unknown;
  /** 工具调用结果 */
  toolOutput?: unknown;
  /** 是否为错误输出 */
  isError?: boolean;
  /** 审批状态 */
  approvalStatus?: 'pending' | 'allowed' | 'denied' | 'expired';
  /** 时间戳 */
  createdAt: string;
  updatedAt?: string;
};

export type LiveTurn = {
  threadId: string;
  turnId: string;
  /** 累加的推理文本 */
  liveReasoning: string;
  /** 累加的助手文本 */
  liveAssistant: string;
  /** 当前活跃的工具调用 */
  activeToolCall: { toolName: string; callId: string; input: unknown } | null;
  /** 完整消息块列表 */
  blocks: ChatBlock[];
  /** 上次事件序号 */
  lastSeq: number;
  /** 用户输入 */
  input: string;
  /** 模型名称 */
  model: string;
  /** 是否忙 */
  busy: boolean;
  /** 错误信息 */
  error: string | null;
};

export type VisibleQueuedTurn = {
  id: string;
  content: string;
  attachmentPaths: string[];
  kernelId?: string;
};

const MAX_VISIBLE_QUEUE_TURNS_PER_SESSION = 20;

function normalizeVisibleQueuedTurn(value: unknown): VisibleQueuedTurn | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== 'string' || typeof record.content !== 'string') return null;
  const content = record.content.trim();
  if (!content) return null;
  return {
    id: record.id,
    content,
    attachmentPaths: Array.isArray(record.attachmentPaths)
      ? record.attachmentPaths.filter((item): item is string => typeof item === 'string')
      : [],
    ...(typeof record.kernelId === 'string' ? { kernelId: record.kernelId } : {}),
  };
}

// ──── Store State ────

interface ChatStoreState {
  // 线程列表
  threads: ThreadSummary[];
  activeThreadId: string | null;

  // 当前 Turn
  liveTurn: LiveTurn | null;

  // UI 状态
  isSending: boolean;
  queuedMessage: string | null;

  // ──── 会话 (synced from useChatSessions) ────
  sessions: ChatSession[];
  currentSessionId: string;
  isResponding: boolean;
  drafts: Record<string, string>;
  visibleQueuedTurnsBySessionId: Record<string, VisibleQueuedTurn[]>;

  // ──── 线程操作 ────
  setThreads: (threads: ThreadSummary[]) => void;
  upsertThread: (thread: ThreadSummary) => void;
  removeThread: (threadId: string) => void;
  setActiveThread: (threadId: string | null) => void;
  updateThreadStatus: (threadId: string, status: ThreadStatus) => void;

  // ──── Turn 操作 (实时流) ────
  startTurn: (turn: LiveTurn) => void;
  appendDelta: (kind: 'assistant_text' | 'assistant_reasoning', text: string, seq: number) => void;
  setActiveToolCall: (toolName: string, callId: string, input: unknown) => void;
  appendToolResult: (callId: string, output: unknown, isError?: boolean) => void;
  appendBlock: (block: ChatBlock) => void;
  updateBlock: (blockId: string, patch: Partial<ChatBlock>) => void;
  finishTurn: (reason?: string) => void;
  abortTurn: (reason?: string) => void;
  setTurnError: (message: string) => void;
  setLastSeq: (seq: number) => void;

  // ──── 发送操作 ────
  setSending: (sending: boolean) => void;
  setQueuedMessage: (message: string | null) => void;

  // ──── 会话操作 (synced from useChatSessions) ────
  setSessions: (sessions: ChatSession[]) => void;
  setCurrentSessionId: (id: string) => void;
  setResponding: (responding: boolean) => void;
  setDraft: (sessionId: string, draft: string) => void;
  enqueueVisibleQueuedTurn: (sessionId: string, turn: VisibleQueuedTurn) => void;
  removeVisibleQueuedTurn: (sessionId: string, turnId: string) => void;
  moveVisibleQueuedTurn: (sessionId: string, turnId: string, direction: 'up' | 'down') => void;
  consumeVisibleQueuedTurn: (sessionId: string, turnId: string, accepted: boolean) => void;

  // ──── 清理 ────
  reset: () => void;
}

// ──── 工具函数 ────

function nextIso(): string {
  return new Date().toISOString();
}

function makeBlockId(): string {
  return `block_${Math.random().toString(36).slice(2, 10)}`;
}

// ──── Store 创建 ────

export const useChatStore = create<ChatStoreState>((set) => ({
  threads: [],
  activeThreadId: null,
  liveTurn: null,
  isSending: false,
  queuedMessage: null,
  sessions: [],
  currentSessionId: '',
  isResponding: false,
  drafts: {},
  visibleQueuedTurnsBySessionId: {},

  // ── 线程 ──

  setThreads: (threads) => set({ threads }),

  upsertThread: (thread) =>
    set((s) => {
      const idx = s.threads.findIndex((t) => t.id === thread.id);
      const threads =
        idx >= 0
          ? [...s.threads.slice(0, idx), thread, ...s.threads.slice(idx + 1)]
          : [thread, ...s.threads];
      return { threads };
    }),

  removeThread: (threadId) =>
    set((s) => ({
      threads: s.threads.filter((t) => t.id !== threadId),
      activeThreadId: s.activeThreadId === threadId ? null : s.activeThreadId,
    })),

  setActiveThread: (threadId) => set({ activeThreadId: threadId }),

  updateThreadStatus: (threadId, status) =>
    set((s) => ({
      threads: s.threads.map((t) =>
        t.id === threadId ? { ...t, status, updatedAt: nextIso() } : t
      ),
    })),

  // ── Turn ──

  startTurn: (turn) => set({ liveTurn: turn, isSending: true }),

  appendDelta: (kind, text, seq) =>
    set((s) => {
      if (!s.liveTurn) return s;
      const turn = { ...s.liveTurn, lastSeq: seq };
      if (kind === 'assistant_text') turn.liveAssistant += text;
      if (kind === 'assistant_reasoning') turn.liveReasoning += text;
      return { liveTurn: turn };
    }),

  setActiveToolCall: (toolName, callId, input) =>
    set((s) => {
      if (!s.liveTurn) return s;
      return { liveTurn: { ...s.liveTurn, activeToolCall: { toolName, callId, input } } };
    }),

  appendToolResult: (callId, output, isError) =>
    set((s) => {
      if (!s.liveTurn) return s;
      return {
        liveTurn: {
          ...s.liveTurn,
          activeToolCall: null,
          blocks: [
            ...s.liveTurn.blocks,
            {
              id: makeBlockId(),
              role: 'tool',
              kind: 'tool_result',
              status: isError ? 'failed' : 'completed',
              callId,
              toolOutput: output,
              isError,
              createdAt: nextIso(),
            },
          ],
        },
      };
    }),

  appendBlock: (block) =>
    set((s) => {
      if (!s.liveTurn) return s;
      return { liveTurn: { ...s.liveTurn, blocks: [...s.liveTurn.blocks, block] } };
    }),

  updateBlock: (blockId, patch) =>
    set((s) => {
      if (!s.liveTurn) return s;
      return {
        liveTurn: {
          ...s.liveTurn,
          blocks: s.liveTurn.blocks.map((b) =>
            b.id === blockId ? { ...b, ...patch, updatedAt: nextIso() } : b
          ),
        },
      };
    }),

  finishTurn: (reason) =>
    set((s) => {
      if (!s.liveTurn) return s;
      const turn = { ...s.liveTurn, busy: false };
      // 更新线程状态
      const threads = s.threads.map((t) =>
        t.id === turn.threadId
          ? {
              ...t,
              status: (reason === 'error' ? 'error' : 'completed') as ThreadStatus,
              updatedAt: nextIso(),
              messageCount: t.messageCount + 1,
            }
          : t
      );
      return { liveTurn: null, isSending: false, threads };
    }),

  abortTurn: (reason) =>
    set((s) => {
      if (!s.liveTurn) return s;
      const turn = { ...s.liveTurn, busy: false, error: reason ?? null };
      const threads = s.threads.map((t) =>
        t.id === turn.threadId
          ? { ...t, status: 'aborted' as ThreadStatus, updatedAt: nextIso() }
          : t
      );
      return { liveTurn: null, isSending: false, threads };
    }),

  setTurnError: (message) =>
    set((s) => {
      if (!s.liveTurn) return s;
      return { liveTurn: { ...s.liveTurn, error: message, busy: false } };
    }),

  setLastSeq: (seq) =>
    set((s) => {
      if (!s.liveTurn) return s;
      return { liveTurn: { ...s.liveTurn, lastSeq: seq } };
    }),

  // ── 发送 ──

  setSending: (sending) => set({ isSending: sending }),
  setQueuedMessage: (message) => set({ queuedMessage: message }),

  // ── 会话 (synced from useChatSessions) ──

  setSessions: (sessions) => set({ sessions }),
  setCurrentSessionId: (currentSessionId) => set({ currentSessionId }),
  setResponding: (isResponding) => set({ isResponding }),
  setDraft: (sessionId, draft) =>
    set((s) => ({
      drafts: { ...s.drafts, [sessionId]: draft },
    })),

  enqueueVisibleQueuedTurn: (sessionId, turn) =>
    set((state) => {
      const normalized = normalizeVisibleQueuedTurn(turn);
      if (!sessionId || !normalized) return state;
      const visibleQueuedTurnsBySessionId = {
        ...state.visibleQueuedTurnsBySessionId,
        [sessionId]: [...(state.visibleQueuedTurnsBySessionId[sessionId] ?? []), normalized].slice(
          0,
          MAX_VISIBLE_QUEUE_TURNS_PER_SESSION
        ),
      };
      return { visibleQueuedTurnsBySessionId };
    }),

  removeVisibleQueuedTurn: (sessionId, turnId) =>
    set((state) => {
      const remaining = (state.visibleQueuedTurnsBySessionId[sessionId] ?? []).filter(
        (turn) => turn.id !== turnId
      );
      const visibleQueuedTurnsBySessionId = { ...state.visibleQueuedTurnsBySessionId };
      if (remaining.length > 0) visibleQueuedTurnsBySessionId[sessionId] = remaining;
      else delete visibleQueuedTurnsBySessionId[sessionId];
      return { visibleQueuedTurnsBySessionId };
    }),

  moveVisibleQueuedTurn: (sessionId, turnId, direction) =>
    set((state) => {
      const turns = state.visibleQueuedTurnsBySessionId[sessionId] ?? [];
      const index = turns.findIndex((turn) => turn.id === turnId);
      const nextIndex = direction === 'up' ? index - 1 : index + 1;
      if (index < 0 || nextIndex < 0 || nextIndex >= turns.length) return state;
      const reordered = [...turns];
      [reordered[index], reordered[nextIndex]] = [reordered[nextIndex], reordered[index]];
      const visibleQueuedTurnsBySessionId = {
        ...state.visibleQueuedTurnsBySessionId,
        [sessionId]: reordered,
      };
      // Preserve the existing imperative action contract for callers holding
      // the current store snapshot; backend persistence remains authoritative.
      state.visibleQueuedTurnsBySessionId[sessionId] = reordered;
      return { visibleQueuedTurnsBySessionId };
    }),

  consumeVisibleQueuedTurn: (sessionId, turnId, accepted) => {
    if (accepted) useChatStore.getState().removeVisibleQueuedTurn(sessionId, turnId);
  },

  // ── 清理 ──

  reset: () =>
    set({
      threads: [],
      activeThreadId: null,
      liveTurn: null,
      isSending: false,
      queuedMessage: null,
      sessions: [],
      currentSessionId: '',
      isResponding: false,
      drafts: {},
      visibleQueuedTurnsBySessionId: {},
    }),
}));
