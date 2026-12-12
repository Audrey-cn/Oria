/**
 * agent-mapper — Agent 运行时事件 → Store 状态更新桥接
 *
 * 将 Agent 产生的 IPC/SSE 事件映射为 useChatStore 的 dispatch 调用。
 */

import type { ThreadTodoList } from './types';
import { useTodoStore } from '../shared/stores/useTodoStore';

// ─── 事件类型（兼容现有 IPC 通道） ───

export type AgentEventKind =
  | 'assistant_text_delta'
  | 'assistant_reasoning_delta'
  | 'tool_call'
  | 'tool_result'
  | 'turn_completed'
  | 'turn_aborted'
  | 'turn_started'
  | 'user_message'
  | 'approval_requested'
  | 'approval_resolved'
  | 'user_input_requested'
  | 'user_input_resolved'
  | 'todos_updated'
  | 'todos_cleared'
  | 'compaction'
  | 'error'
  | 'usage';

export type AgentEvent = {
  kind: AgentEventKind;
  threadId?: string;
  turnId?: string;
  timestamp?: string;
  data?: Record<string, unknown>;
  text?: string;
  [key: string]: unknown;
};

// ─── Mapper Sink 接口（对接 Store） ───

export interface AgentEventSink {
  onAssistantDelta: (threadId: string, turnId: string, text: string) => void;
  onReasoningDelta: (threadId: string, turnId: string, text: string) => void;
  onToolCall: (
    threadId: string,
    turnId: string,
    toolName: string,
    callId: string,
    args: Record<string, unknown>
  ) => void;
  onToolResult: (
    threadId: string,
    turnId: string,
    toolName: string,
    callId: string,
    output: unknown,
    isError: boolean
  ) => void;
  onTurnCompleted: (threadId: string, turnId: string, reason: string) => void;
  onTurnAborted: (threadId: string, turnId: string, reason: string) => void;
  onTurnStarted: (threadId: string, turnId: string, model?: string) => void;
  onUserMessage: (threadId: string, text: string) => void;
  onApprovalRequested: (
    threadId: string,
    turnId: string,
    approvalId: string,
    toolName: string,
    summary: string
  ) => void;
  onApprovalResolved: (
    threadId: string,
    approvalId: string,
    decision: string,
    reason?: string
  ) => void;
  onTodosUpdated: (threadId: string, todos: ThreadTodoList) => void;
  onTodosCleared: (threadId: string) => void;
  onCompaction: (threadId: string, turnId: string, summary: string, replacedTokens: number) => void;
  onError: (threadId: string, turnId: string | undefined, message: string, code?: string) => void;
  onUsage: (threadId: string, data: Record<string, unknown>) => void;
}

// ─── 默认 Sink 实现（连接 useTodoStore） ───

function createDefaultSink(): AgentEventSink {
  return {
    onAssistantDelta(_threadId, _turnId, _text) {},
    onReasoningDelta(_threadId, _turnId, _text) {},
    onToolCall(_threadId, _turnId, _toolName, _callId, _args) {},
    onToolResult(_threadId, _turnId, _toolName, _callId, _output, _isError) {},
    onTurnCompleted(_threadId, _turnId, _reason) {},
    onTurnAborted(_threadId, _turnId, _reason) {},
    onTurnStarted(_threadId, _turnId, _model) {},
    onUserMessage(_threadId, _text) {},
    onApprovalRequested(_threadId, _turnId, _approvalId, _toolName, _summary) {},
    onApprovalResolved(_threadId, _approvalId, _decision, _reason) {},
    onTodosUpdated(_threadId, todos) {
      useTodoStore.getState().setActiveThreadTodos(todos);
    },
    onTodosCleared(_threadId) {
      useTodoStore.getState().clearActiveThreadTodos();
    },
    onCompaction(_threadId, _turnId, _summary, _replacedTokens) {},
    onError(_threadId, _turnId, _message, _code) {},
    onUsage(_threadId, _data) {},
  };
}

// ─── 默认事件分发器 ───

export function dispatchAgentEvent(event: AgentEvent, sink?: AgentEventSink): void {
  const target = sink ?? createDefaultSink();
  const threadId = event.threadId ?? '';
  const turnId = event.turnId ?? '';

  switch (event.kind) {
    case 'assistant_text_delta':
      target.onAssistantDelta(threadId, turnId, event.text ?? '');
      break;

    case 'assistant_reasoning_delta':
      target.onReasoningDelta(threadId, turnId, event.text ?? '');
      break;

    case 'tool_call': {
      const data = event.data as Record<string, unknown> | undefined;
      target.onToolCall(
        threadId,
        turnId,
        (data?.toolName as string) ?? (event.toolName as string) ?? '',
        (data?.callId as string) ?? (event.callId as string) ?? '',
        (data?.arguments as Record<string, unknown>) ?? {}
      );
      break;
    }

    case 'tool_result': {
      const data = event.data as Record<string, unknown> | undefined;
      target.onToolResult(
        threadId,
        turnId,
        (data?.toolName as string) ?? (event.toolName as string) ?? '',
        (data?.callId as string) ?? (event.callId as string) ?? '',
        data?.output ?? event.output,
        Boolean(data?.isError ?? event.isError)
      );
      break;
    }

    case 'turn_completed':
      target.onTurnCompleted(threadId, turnId, (event.reason as string) ?? 'stop');
      break;

    case 'turn_aborted':
      target.onTurnAborted(threadId, turnId, (event.reason as string) ?? 'unknown');
      break;

    case 'turn_started':
      target.onTurnStarted(threadId, turnId, event.model as string | undefined);
      break;

    case 'user_message':
      target.onUserMessage(threadId, event.text ?? '');
      break;

    case 'approval_requested':
      target.onApprovalRequested(
        threadId,
        turnId,
        (event.approvalId as string) ?? '',
        (event.toolName as string) ?? '',
        (event.summary as string) ?? ''
      );
      break;

    case 'approval_resolved':
      target.onApprovalResolved(
        threadId,
        (event.approvalId as string) ?? '',
        (event.decision as string) ?? 'deny',
        event.reason as string | undefined
      );
      break;

    case 'todos_updated': {
      const todos = (event.todos ?? event.data) as ThreadTodoList | undefined;
      if (todos) target.onTodosUpdated(threadId, todos);
      break;
    }

    case 'todos_cleared':
      target.onTodosCleared(threadId);
      break;

    case 'compaction':
      target.onCompaction(
        threadId,
        turnId,
        (event.summary as string) ?? '',
        (event.replacedTokens as number) ?? 0
      );
      break;

    case 'error':
      target.onError(
        threadId,
        turnId || undefined,
        (event.message as string) ?? 'Unknown error',
        event.code as string | undefined
      );
      break;

    case 'usage':
      target.onUsage(threadId, (event.data ?? event) as Record<string, unknown>);
      break;

    default:
      break;
  }
}

/**
 * 批量分发多个事件（用于 SSE 批量接收场景）
 */
export function dispatchAgentEvents(events: AgentEvent[], sink?: AgentEventSink): void {
  for (const event of events) {
    dispatchAgentEvent(event, sink);
  }
}

/**
 * 从 IPC 消息创建 AgentEvent
 * 将现有 `agent:run-event` / `agent-event` 格式标准化
 */
export function parseAgentEvent(raw: Record<string, unknown>): AgentEvent {
  const kind = (raw.kind ?? raw.type ?? raw.event) as AgentEventKind;
  return {
    kind,
    threadId: raw.threadId as string | undefined,
    turnId: raw.turnId as string | undefined,
    timestamp: raw.timestamp as string | undefined,
    data: raw.data as Record<string, unknown> | undefined,
    text: raw.text as string | undefined,
    ...raw,
  };
}
