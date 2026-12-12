import type {
  OriaCoreHostEventView,
  OriaCoreSubagentActivityDoc,
  OriaCoreSubagentActivityProjection,
  OriaCoreSubagentActivityStatus,
} from './types';

export function emptyOriaCoreSubagentActivityProjection(): OriaCoreSubagentActivityProjection {
  return { open: [], groups: [] };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function string(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function oriaCoreSubagentActivityId(payload: Record<string, unknown>): string {
  const subagentId = string(payload.subagent_id);
  if (subagentId) return subagentId;
  const childSessionId = string(payload.child_session_id);
  if (childSessionId) return childSessionId;
  const taskIndexInt = Number.isInteger(payload.task_index) ? String(payload.task_index) : '';
  if (taskIndexInt) return `task-${taskIndexInt}`;
  // 对齐后端 turnController.upsertSubagent 合成 fallback
  // （runtime/.../turnController.ts:1025 `sa:${task_index}:${goal || 'subagent'}`），
  // 兜住旧版网关不发 subagent_id 且 task_index 非整数的 payload。仅当
  // task_index 或 goal 有效时合成，避免 'sa:0:subagent' 让多个完全无标识
  // 事件共享 id 被当作同一子代理（串台）。
  const taskIndexNum =
    typeof payload.task_index === 'number' && Number.isFinite(payload.task_index)
      ? payload.task_index
      : 0;
  const goal = string(payload.goal);
  if (taskIndexNum !== 0 || goal) {
    return `sa:${taskIndexNum}:${goal || 'subagent'}`;
  }
  return '';
}

function completeStatus(payload: Record<string, unknown>): OriaCoreSubagentActivityStatus {
  switch (payload.status) {
    case 'failed':
    case 'error':
      return 'error';
    case 'timeout':
      return 'timeout';
    case 'interrupted':
    case 'cancelled':
      return 'interrupted';
    default:
      return 'done';
  }
}

function isoTimestamp(receivedAt: number): string {
  return new Date(receivedAt).toISOString();
}

function upsert(
  docs: OriaCoreSubagentActivityDoc[],
  event: OriaCoreHostEventView,
  status: OriaCoreSubagentActivityStatus
): OriaCoreSubagentActivityDoc[] {
  const payload = record(event.payload);
  const id = oriaCoreSubagentActivityId(payload);
  if (!id) return docs;
  const goal = string(payload.goal);
  const role = string(payload.role);
  const name = string(payload.name);
  const text = string(payload.text);
  const displayName = goal || role || name || text;
  // 契约勘误三（B1-B3）：gateway payload 实际携带 goal/summary/output_tail，
  // receivedAt 为前端接收时刻 —— 富集进投影，摘要行得以渲染副标题/结果/时长。
  const objective = goal;
  const isComplete = event.type === 'subagent.complete';
  const result = isComplete ? string(payload.summary) || string(payload.output_tail) : '';
  const stamp = isoTimestamp(event.receivedAt);
  const index = docs.findIndex((doc) => doc.id === id);
  const previous = docs[index];
  if (!isComplete && previous && previous.status !== 'active' && previous.status !== 'updated') {
    return docs;
  }
  const toolName = event.type === 'subagent.tool' ? string(payload.tool_name).slice(0, 256) : '';
  const toolCalls = toolName
    ? [
        ...(previous?.toolCalls ?? []),
        { name: toolName, preview: string(payload.tool_preview).slice(0, 4000) || undefined },
      ].slice(-100)
    : previous?.toolCalls;
  if (index < 0) {
    return [
      ...docs,
      {
        id,
        displayName,
        status,
        ...(objective ? { objective } : {}),
        ...(result ? { result } : {}),
        startedAt: stamp,
        ...(isComplete ? { completedAt: stamp } : {}),
        ...(toolCalls ? { toolCalls } : {}),
      },
    ];
  }
  return docs.map((doc, position) =>
    position === index
      ? {
          id: doc.id,
          displayName: (isComplete ? doc.displayName : displayName) || doc.displayName,
          status,
          objective: objective || doc.objective,
          result: result || doc.result,
          startedAt: doc.startedAt ?? stamp,
          completedAt: isComplete ? stamp : doc.completedAt,
          ...(toolCalls ? { toolCalls } : {}),
        }
      : doc
  );
}

// 契约勘误三（B4）：subagent.progress 为 gateway 在途进度事件（task_index/count、
// tokens 等），与 thinking/tool 同语义保持 running（updated），不再丢弃。
const progressStatuses = new Set([
  'subagent.start',
  'subagent.thinking',
  'subagent.tool',
  'subagent.progress',
]);

export function projectOriaCoreSubagentActivity(
  state: OriaCoreSubagentActivityProjection,
  event: OriaCoreHostEventView
): OriaCoreSubagentActivityProjection {
  const completed = event.type === 'subagent.complete';
  if (!completed && !progressStatuses.has(event.type)) return state;
  const payload = record(event.payload);
  const status = completed
    ? completeStatus(payload)
    : event.type === 'subagent.start'
      ? 'active'
      : 'updated';
  const stableId = string(payload.subagent_id) || string(payload.child_session_id);
  if (stableId) {
    const groupIndex = state.groups.findIndex(({ items }) =>
      items.some((item) => item.id === stableId)
    );
    const group = state.groups[groupIndex];
    if (group) {
      const items = upsert(group.items, event, status);
      if (items === group.items) return state;
      const groups = [...state.groups];
      groups[groupIndex] = { ...group, items };
      return { ...state, groups };
    }
  }
  const open = upsert(state.open, event, status);
  return open === state.open ? state : { ...state, open };
}

export function closeOriaCoreSubagentActivity(
  state: OriaCoreSubagentActivityProjection,
  anchorMessageId: string
): OriaCoreSubagentActivityProjection {
  if (state.open.length === 0) return state;
  return {
    open: [],
    groups: [...state.groups, { anchorMessageId, items: interruptItems(state.open) }],
  };
}

function interruptItems(items: OriaCoreSubagentActivityDoc[]): OriaCoreSubagentActivityDoc[] {
  const pending = (item: OriaCoreSubagentActivityDoc) =>
    item.status === 'active' || item.status === 'updated';
  return items.some(pending)
    ? items.map((item) => (pending(item) ? { ...item, status: 'interrupted' } : item))
    : items;
}

export function interruptOriaCoreSubagentActivity(
  state: OriaCoreSubagentActivityProjection
): OriaCoreSubagentActivityProjection {
  const open = interruptItems(state.open);
  let changed = open !== state.open;
  const groups = state.groups.map((group) => {
    const items = interruptItems(group.items);
    if (items === group.items) return group;
    changed = true;
    return { ...group, items };
  });
  return changed ? { open, groups } : state;
}

/**
 * batch-2 自动打开判定（B3-1）：subagentActivity.open 由空→非空 且右面板当前关闭时
 * 才应自动展开。非空期间的再次跃迁（updated 更新）不触发——用户手动关闭面板后同一批
 * 子智能体不被抢夺；清空后再次 0→非空 才重新触发。
 * 行为契约不同：Codex bundle 无事件驱动打开路径（openSubagentsPanel 仅用户点击/路由
 * 恢复两源，契约 §6 未知项行），自动打开按用户报告行为实现，如实标注。
 */
export function shouldAutoOpenSubagentsPanel(
  previousOpenCount: number,
  openCount: number,
  panelOpen: boolean
): boolean {
  return previousOpenCount === 0 && openCount > 0 && !panelOpen;
}
