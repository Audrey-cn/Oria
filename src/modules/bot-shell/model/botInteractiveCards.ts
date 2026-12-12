export interface BotDraft {
  displayName?: string;
  name?: string;
  description?: string;
  soul?: string;
  model?: string;
  provider?: string;
  shape?: string;
  color?: string;
}
export interface GroupDraft {
  name?: string;
  purpose?: string;
  members?: string[];
  routing?: 'lead' | 'everyone';
  lead?: string;
}
export type BotInteractiveSegment =
  | { type: 'text'; text: string }
  | { type: 'bot-draft'; draft: BotDraft }
  | { type: 'group-draft'; draft: GroupDraft }
  | { type: 'takeover'; reason?: string; status?: string };

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const string = (...values: unknown[]): string | undefined =>
  values.find((value): value is string => typeof value === 'string' && !!value.trim());
const botFields = new Set([
  'displayName',
  'name',
  'description',
  'soul',
  'model',
  'provider',
  'shape',
  'color',
]);
const groupFields = new Set(['name', 'purpose', 'members', 'routing', 'lead']);
function validDraft(value: unknown, group: boolean): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.every(([key, field]) => {
    if (!(group ? groupFields : botFields).has(key)) return false;
    if (group && key === 'members')
      return Array.isArray(field) && field.every((member) => typeof member === 'string');
    if (group && key === 'routing') return field === 'lead' || field === 'everyone';
    return typeof field === 'string';
  });
}

/** Scan whole Markdown fences so examples inside ordinary code blocks stay ordinary text. */
export function parseBotInteractiveCards(text: string): BotInteractiveSegment[] {
  const segments: BotInteractiveSegment[] = [];
  const fences = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?$/gm;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = fences.exec(text))) {
    const delimiter = match[1];
    if (delimiter[0] === '`' && match[2].includes('`')) continue;
    const closing = new RegExp(`^ {0,3}${delimiter[0]}{${delimiter.length},}[ \\t]*\\r?$`, 'gm');
    closing.lastIndex = fences.lastIndex;
    const end = closing.exec(text);
    if (!end) break;
    fences.lastIndex = closing.lastIndex;
    const fenceName = /^(?:oria|newcc)-(takeover-request|bot-draft|group-draft)$/.exec(
      match[2].trim()
    )?.[1];
    if (!fenceName) continue;
    let payload: unknown;
    try {
      payload = JSON.parse(text.slice(match.index + match[0].length, end.index).trim());
    } catch {
      continue;
    }
    let segment: BotInteractiveSegment;
    if (fenceName === 'takeover-request') {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) continue;
      const { reason, status } = object(payload);
      if (
        (reason !== undefined && typeof reason !== 'string') ||
        (status !== undefined && typeof status !== 'string')
      )
        continue;
      segment = {
        type: 'takeover',
        reason: string(reason)?.trim(),
        status: string(status)?.trim(),
      };
    } else {
      const group = fenceName === 'group-draft';
      if (!validDraft(payload, group)) continue;
      segment = group
        ? { type: 'group-draft', draft: payload as GroupDraft }
        : { type: 'bot-draft', draft: payload as BotDraft };
    }
    if (match.index > cursor)
      segments.push({ type: 'text', text: text.slice(cursor, match.index) });
    segments.push(segment);
    cursor = closing.lastIndex;
  }
  if (cursor < text.length) segments.push({ type: 'text', text: text.slice(cursor) });
  return segments;
}

export interface BotApprovalRequest {
  id: string;
  sessionId: string;
  toolName: string;
  summary: string;
  choices?: Array<'once' | 'session' | 'always' | 'deny'>;
  expiresAt?: number;
}
export interface BotPendingPrompt {
  kind: 'clarify' | 'sudo' | 'secret';
  sessionId: string;
  requestId: string;
  payload: Record<string, unknown>;
}
export type BotDelegationStatus = 'dispatched' | 'running' | 'recovered' | 'failed';
export interface BotDelegationNotice {
  status: 'completed' | 'failed';
  delegationId: string;
  /** Zero based, like Hermes' task_index (the native text is one based). */
  taskIndex?: number;
  taskCount?: number;
  error?: string;
  title?: string;
  text: string;
}

/** Decode the native process_registry_notifications.py formats before treating text as output. */
export function parseBotDelegationNotices(text: string): BotDelegationNotice[] {
  const notices: BotDelegationNotice[] = [];
  const headers = [
    ...text.matchAll(
      /^\[ASYNC DELEGATION (TASK FAILED|BATCH COMPLETE|COMPLETE) — ([^\]\s,]+)(?:, task (\d+)\/(\d+))?\]/gm
    ),
  ];
  for (let index = 0; index < headers.length; index++) {
    const header = headers[index];
    const block = text.slice(header.index! + header[0].length, headers[index + 1]?.index).trim();
    const delegationId = header[2];
    if (header[1] === 'TASK FAILED') {
      notices.push({
        status: 'failed',
        delegationId,
        taskIndex: Number(header[3]) - 1,
        taskCount: Number(header[4]),
        title: /^Task: (.+)$/m.exec(block)?.[1],
        error: /^Error: (.+)$/m.exec(block)?.[1],
        text: block,
      });
    } else if (header[1] === 'BATCH COMPLETE') {
      const rows = [
        ...block.matchAll(
          /^--- ([✓✗⚠]) TASK (\d+)\/(\d+)(?:: (.*?))?\s+\(status=([^,\s)]+)[^\n]*\) ---\n/gm
        ),
      ];
      for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
        const row = rows[rowIndex];
        const output = block.slice(row.index! + row[0].length, rows[rowIndex + 1]?.index).trim();
        const status =
          row[1] === '✓' && ['completed', 'success'].includes(row[5]) ? 'completed' : 'failed';
        const error =
          status === 'failed'
            ? /^\((?:no summary — status=[^:()]+|[^:()]+): (.+)\)$/m.exec(output)?.[1]
            : undefined;
        notices.push({
          status,
          delegationId,
          taskIndex: Number(row[2]) - 1,
          taskCount: Number(row[3]),
          title: row[4]?.trim(),
          error,
          text: output,
        });
      }
      if (!rows.length)
        notices.push({
          status: 'failed',
          delegationId,
          error: /The batch did not complete successfully: (.+)/.exec(block)?.[1] ?? block,
          text: block,
        });
    } else {
      const status = /^Status: (\S+)/m.exec(block)?.[1];
      const output = block.split('--- RESULT ---\n')[1]?.trim() ?? block;
      const failed =
        !['completed', 'success'].includes(status ?? '') || block.includes('[TRUNCATED:');
      notices.push({
        status: failed ? 'failed' : 'completed',
        delegationId,
        title: /^Original goal: (.+)$/m.exec(block)?.[1],
        error: failed ? output : undefined,
        text: output,
      });
    }
  }
  return notices;
}
export interface BotDelegationItem {
  id: string;
  title: string;
  target?: string;
  status: BotDelegationStatus;
  result?: string;
}
export interface BotTaskRecovery {
  id: string;
  sessionId: string;
  target?: string;
  status: BotDelegationStatus;
  summary: string;
  result?: string;
  items?: BotDelegationItem[];
  totalCount?: number;
}
interface TrackedItem {
  value: BotDelegationItem;
  aliases: string[];
  index?: number;
  placeholder?: boolean;
}
interface TrackedTask {
  value: BotTaskRecovery;
  aliases: string[];
  toolName?: string;
  items: TrackedItem[];
  batchSize?: number;
}
export interface BotInteractiveRuntimeState {
  pendingApprovals: BotApprovalRequest[];
  pendingPrompt: BotPendingPrompt | null;
  tasks: TrackedTask[];
  pollingCalls?: Record<
    string,
    { name: string; args: Record<string, unknown>; updatedAt?: number }
  >;
}
export const emptyBotInteractiveRuntime = (): BotInteractiveRuntimeState => ({
  pendingApprovals: [],
  pendingPrompt: null,
  tasks: [],
});
const approvalChoices = new Set(['once', 'session', 'always', 'deny']);
export function projectBotApproval(value: unknown, sessionId: string): BotApprovalRequest | null {
  const payload = object(value);
  if (
    (payload.sessionId !== undefined && payload.sessionId !== sessionId) ||
    (payload.session_id !== undefined && payload.session_id !== sessionId)
  )
    return null;
  // request_id/prompt_id are private queue identities, never public approval identities.
  const id = string(payload.approvalId, payload.approval_id);
  if (!id) return null;
  const choices =
    Array.isArray(payload.choices) && payload.choices.every((choice) => approvalChoices.has(choice))
      ? (payload.choices as NonNullable<BotApprovalRequest['choices']>)
      : undefined;
  const expiresAt = payload.expiresAt ?? payload.expires_at;
  return {
    id,
    sessionId,
    toolName: string(payload.toolName, payload.tool_name) ?? 'terminal',
    summary:
      [
        ...new Set(
          [string(payload.description), string(payload.command, payload.target)].filter(Boolean)
        ),
      ].join('\n') || id,
    ...(choices ? { choices } : {}),
    ...(typeof expiresAt === 'number' && Number.isFinite(expiresAt) ? { expiresAt } : {}),
  };
}
function promptMetadata(
  payload: Record<string, unknown>,
  kind: BotPendingPrompt['kind']
): Record<string, unknown> {
  // Retain request metadata only: answers, passwords and secret values never enter state.
  const fields =
    kind === 'secret' ? ['prompt', 'env_var'] : kind === 'sudo' ? ['command'] : ['question', 'qid'];
  const metadata: Record<string, unknown> = Object.fromEntries(
    fields.flatMap((field) => (typeof payload[field] === 'string' ? [[field, payload[field]]] : []))
  );
  if (kind === 'secret' && typeof payload.vaultSupported === 'boolean')
    metadata.vaultSupported = payload.vaultSupported;
  if (kind === 'clarify') {
    if (Array.isArray(payload.choices))
      metadata.choices = payload.choices.filter((choice) => typeof choice === 'string');
    if (typeof payload.multi_select === 'boolean') metadata.multi_select = payload.multi_select;
    if (Array.isArray(payload.questions))
      metadata.questions = payload.questions.flatMap<string | Record<string, unknown>>(
        (question) => {
          if (typeof question === 'string') return [question];
          const data = object(question);
          return typeof data.question === 'string' ? [promptMetadata(data, 'clarify')] : [];
        }
      );
  }
  for (const field of ['expires_at', 'expiresAt', 'timeout_s']) {
    const value = payload[field];
    if (typeof value === 'number' && Number.isFinite(value)) metadata[field] = value;
  }
  return metadata;
}
const taskNames = new Set(['message_agent', 'delegate_task', 'task_start', 'task_read']);
const activeStatuses = new Set([
  'queued',
  'dispatched',
  'running',
  'pending',
  'claimed',
  'timeout',
  'ambiguous',
  'in_progress',
]);
const failedStatuses = new Set([
  'error',
  'failed',
  'cancelled',
  'canceled',
  'interrupted',
  'timed_out',
]);
const completeStatuses = new Set([
  'completed',
  'complete',
  'done',
  'success',
  'succeeded',
  'settled',
]);
function parsed(value: unknown, depth = 0): unknown {
  if (typeof value !== 'string') return value;
  if (depth > 5) return undefined;
  const source = value.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, '$1');
  try {
    return parsed(JSON.parse(source), depth + 1);
  } catch {
    // Some wire results contain a JSON string's contents without its outer quotes.
    if (/^(?:\\[nr]\s*)*(?:\{|\[)/.test(source) && source.includes('\\"')) {
      try {
        return parsed(JSON.parse(`"${source}"`), depth + 1);
      } catch {
        return value;
      }
    }
    return value;
  }
}
function readable(value: unknown, fields: readonly string[], depth = 0): string | undefined {
  if (depth > 8) return undefined;
  const decoded = parsed(value);
  if (decoded === undefined || decoded === null) return undefined;
  if (typeof decoded === 'string') {
    const text = decoded.trim();
    // Malformed/escaped envelopes are metadata too; never fall back to raw JSON.
    if (/^(?:\{|\[\s*(?:\{|"|\])|"(?:\{|\[)|```json\b)/i.test(text.replace(/^(?:\\[nrt]\s*)+/, '')))
      return undefined;
    return text || undefined;
  }
  if (Array.isArray(decoded))
    return (
      decoded
        .map((item) => readable(item, fields, depth + 1))
        .filter(Boolean)
        .join('\n\n') || undefined
    );
  if (typeof decoded !== 'object') return undefined;
  const data = object(decoded);
  for (const field of fields) {
    const text = readable(data[field], fields, depth + 1);
    if (text) return text;
  }
  return undefined;
}
function taskResult(value: unknown): string | undefined {
  return readable(value, [
    'error',
    'reply',
    'output',
    'response',
    'text',
    'summary',
    'result',
    'results',
    'content',
    'message',
    'reason',
    'data',
  ]);
}
function deliveryReceipt(value: unknown, depth = 0): Record<string, unknown> {
  if (depth > 8) return {};
  const data = object(parsed(value));
  if (!Object.keys(data).length) return {};
  for (const field of ['data', 'result', 'output', 'response', 'text', 'content']) {
    const nested = deliveryReceipt(data[field], depth + 1);
    if (Object.keys(nested).length) return { ...data, ...nested };
  }
  return ['status', 'reply', 'error', 'reason'].some((field) => data[field] !== undefined)
    ? data
    : {};
}
const taskTitle = (value: unknown) =>
  readable(value, ['goal', 'title', 'prompt', 'message', 'summary', 'description']);
function taskFailed(value: unknown): boolean {
  const decoded = parsed(value);
  if (typeof decoded === 'string') return /^\s*(error|failed)\s*:/i.test(decoded);
  const data = object(decoded);
  return (
    failedStatuses.has(string(data.status)?.toLowerCase() ?? '') ||
    data.failed === true ||
    data.is_error === true ||
    !!taskResult(data.error) ||
    (Array.isArray(data.results) && data.results.some(taskFailed))
  );
}
const identityFields = [
  'task_id',
  'delivery_id',
  'process_id',
  'subagent_id',
  'child_session_id',
  'delegation_id',
] as const;
const identities = (value: Record<string, unknown>): string[] =>
  identityFields.flatMap((field) => (string(value[field]) ? [value[field] as string] : []));
// A delegation identifies the batch, never an individual child within it.
const itemIdentities = (value: Record<string, unknown>): string[] =>
  identityFields.flatMap((field) =>
    field !== 'delegation_id' && string(value[field]) ? [value[field] as string] : []
  );
const unique = (values: string[]) => [...new Set(values)];
const settled = (status: BotDelegationStatus) => status === 'recovered' || status === 'failed';

function itemStatus(
  type: string,
  data: Record<string, unknown>,
  output?: string
): BotDelegationStatus {
  const status = string(data.status)?.toLowerCase() ?? '';
  if (taskFailed(data)) return 'failed';
  // A process can exit while delivery remains queued or claimed by its recipient.
  if (activeStatuses.has(status))
    return status === 'queued' || status === 'dispatched' ? 'dispatched' : 'running';
  if (
    type === 'subagent.complete' ||
    type === 'background.complete' ||
    completeStatuses.has(status)
  )
    return 'recovered';
  if (type === 'tool.complete') return output ? 'recovered' : 'running';
  return type === 'tool.start' || type === 'subagent.spawn_requested' ? 'dispatched' : 'running';
}

function updateItem(previous: TrackedItem, incoming: TrackedItem): TrackedItem {
  const stale =
    (settled(previous.value.status) && !settled(incoming.value.status)) ||
    (previous.value.status === 'running' && incoming.value.status === 'dispatched');
  return {
    ...previous,
    ...incoming,
    aliases: unique([...previous.aliases, ...incoming.aliases]),
    value: {
      ...previous.value,
      ...incoming.value,
      id: incoming.placeholder ? previous.value.id : incoming.value.id,
      title: previous.placeholder ? incoming.value.title : previous.value.title,
      target: incoming.value.target ?? previous.value.target,
      status: stale ? previous.value.status : incoming.value.status,
      result: (stale ? previous.value.result : incoming.value.result) ?? previous.value.result,
    },
    placeholder: previous.placeholder && incoming.placeholder,
  };
}

function matchingItem(items: TrackedItem[], incoming: TrackedItem): number {
  const exact = items.findIndex((item) =>
    item.aliases.some((alias) => incoming.aliases.includes(alias))
  );
  if (exact >= 0) return exact;
  const indexed =
    incoming.index === undefined ? -1 : items.findIndex((item) => item.index === incoming.index);
  if (indexed >= 0) return indexed;
  return items.findIndex(
    (item) =>
      item.placeholder &&
      (item.index === undefined || incoming.index === undefined) &&
      item.value.title === incoming.value.title
  );
}

function recovery(task: TrackedTask): TrackedTask {
  const items = task.items.map((item) => item.value);
  const totalCount = Math.max(task.batchSize ?? 0, items.length);
  const allSettled = items.length >= totalCount && items.every((item) => settled(item.status));
  const status: BotDelegationStatus = allSettled
    ? items.some((item) => item.status === 'failed')
      ? 'failed'
      : 'recovered'
    : items.some((item) => item.status !== 'dispatched')
      ? 'running'
      : 'dispatched';
  return {
    ...task,
    aliases: unique([...task.aliases, ...task.items.flatMap((item) => item.aliases)]),
    value: {
      ...task.value,
      status,
      summary: items.map((item) => item.title).join(' · '),
      target: items.length === 1 ? items[0].target : undefined,
      result:
        items
          .map((item) => item.result)
          .filter(Boolean)
          .join('\n\n') || undefined,
      items,
      totalCount,
    },
  };
}

/** Reduce only events already scoped to one public session by the caller. */
export function reduceBotInteractiveEvent(
  state: BotInteractiveRuntimeState,
  sessionId: string,
  type: string,
  value: unknown
): BotInteractiveRuntimeState {
  const payload = object(value);
  if (payload.session_id !== undefined && payload.session_id !== sessionId) return state;
  if (payload.sessionId !== undefined && payload.sessionId !== sessionId) return state;
  if (type === 'background.complete' && typeof payload.text === 'string') {
    const notices = parseBotDelegationNotices(payload.text);
    if (notices.length)
      return notices.reduce((current, notice) => {
        const parent = current.tasks.find((task) => task.aliases.includes(notice.delegationId));
        // An aggregate rejection has no per-child wall. Apply it to known children,
        // rather than inventing a third child whose ID is the batch ID.
        const indexes =
          notice.taskIndex === undefined && parent && parent.items.length > 1
            ? parent.items.map((item, index) => item.index ?? index)
            : [notice.taskIndex];
        return indexes.reduce(
          (next, taskIndex) =>
            reduceBotInteractiveEvent(next, sessionId, 'subagent.complete', {
              delegation_id: notice.delegationId,
              task_index: taskIndex,
              task_count: notice.taskCount,
              status: notice.status,
              error: notice.error,
              summary: notice.error ?? notice.text,
              title: notice.title,
            }),
          current
        );
      }, state);
  }
  if (type === 'approval.request') {
    const request = projectBotApproval(payload, sessionId);
    if (!request) return state;
    return {
      ...state,
      pendingApprovals: [
        ...state.pendingApprovals.filter((item) => item.id !== request.id),
        request,
      ],
    };
  }
  if (type === 'approval.resolved') {
    const id = string(payload.approval_id, payload.approvalId);
    return id
      ? { ...state, pendingApprovals: state.pendingApprovals.filter((item) => item.id !== id) }
      : state;
  }
  if (type === 'clarify.request' || type === 'sudo.request' || type === 'secret.request') {
    const requestId = string(payload.request_id);
    if (!requestId) return state;
    const kind = type.split('.')[0] as BotPendingPrompt['kind'];
    return {
      ...state,
      pendingPrompt: { kind, sessionId, requestId, payload: promptMetadata(payload, kind) },
    };
  }
  if (
    type === 'host.prompt.withdrawn' ||
    type === 'clarify.expire' ||
    type === 'sudo.expire' ||
    type === 'secret.expire'
  ) {
    const pending = state.pendingPrompt;
    return pending?.sessionId === sessionId &&
      pending.requestId === string(payload.request_id) &&
      (type === 'host.prompt.withdrawn' || type === `${pending.kind}.expire`)
      ? { ...state, pendingPrompt: null }
      : state;
  }
  const toolEvent = ['tool.start', 'tool.progress', 'tool.complete'].includes(type);
  const childEvent = type.startsWith('subagent.');
  if (!toolEvent && !childEvent && type !== 'background.complete') return state;
  const toolId = string(payload.tool_id);
  const pollingCall = toolId ? state.pollingCalls?.[toolId] : undefined;
  const args = object(parsed(payload.args ?? pollingCall?.args));
  const result = parsed(payload.result);
  const receipt = type === 'background.complete' ? deliveryReceipt(payload) : {};
  const resultData = { ...object(result), ...receipt };
  const name = string(payload.name, pollingCall?.name);
  const action = string(args.action, resultData.action, payload.action)?.toLowerCase();
  const polling =
    toolEvent &&
    (name === 'task_read' ||
      (name === 'delegate_task' && (action === 'list' || action === 'status')) ||
      !!pollingCall);
  const rows = Array.isArray(resultData.subagents) ? resultData.subagents : [];
  if (polling) {
    // Poll identities belong to the observation, never to the delegated work.
    const pollingCalls = { ...state.pollingCalls };
    if (toolId) {
      delete pollingCalls[toolId];
      if (type !== 'tool.complete')
        pollingCalls[toolId] = { name: name ?? 'delegate_task', args, updatedAt: Date.now() };
    }
    for (const [id, call] of Object.entries(pollingCalls))
      if (Date.now() - (call.updatedAt ?? 0) > 24 * 60 * 60 * 1000) delete pollingCalls[id];
    for (const id of Object.keys(pollingCalls).slice(0, -200)) delete pollingCalls[id];
    if (type !== 'tool.complete') return { ...state, pollingCalls };
    const updates = rows.length ? rows : [result];
    const tasks = state.tasks.map((task) => {
      let changed = false;
      const items = task.items.map((item) => {
        let next = item;
        for (const raw of updates) {
          const data = object(parsed(raw));
          const childId = string(data.subagent_id, data.child_session_id, data.task_id, data.id);
          const rowAliases = unique([...itemIdentities(data), ...(childId ? [childId] : [])]);
          const requestAliases = rows.length
            ? []
            : [...itemIdentities(args), ...itemIdentities(payload)];
          const aliases = unique([...rowAliases, ...requestAliases]);
          const childMatch = item.aliases.some((alias) => aliases.includes(alias));
          const parentAliases = unique([
            ...aliases,
            ...identities(data),
            ...(rows.length ? [] : [...identities(args), ...identities(payload)]),
          ]);
          const parentMatch = task.aliases.some((alias) => parentAliases.includes(alias));
          const titleMatch = item.placeholder && taskTitle(data) === item.value.title;
          const uniqueTitleMatch =
            titleMatch &&
            (!data.delegation_id || task.aliases.includes(String(data.delegation_id))) &&
            (parentMatch ? [task] : state.tasks)
              .flatMap((entry) => entry.items)
              .filter(
                (candidate) => candidate.placeholder && candidate.value.title === item.value.title
              ).length === 1;
          const slotMatch =
            parentMatch &&
            item.placeholder &&
            typeof data.task_index === 'number' &&
            item.index === data.task_index;
          if (
            !childMatch &&
            !uniqueTitleMatch &&
            !slotMatch &&
            !(parentMatch && task.items.length === 1 && (item.placeholder || !childId))
          )
            continue;
          const output = taskResult(raw);
          changed = true;
          next = updateItem(next, {
            ...next,
            aliases,
            placeholder: !childId && next.placeholder,
            value: {
              ...next.value,
              id: childId ?? next.value.id,
              status: itemStatus(type, data, output),
              result: output,
            },
          });
        }
        return next;
      });
      return changed ? recovery({ ...task, items }) : task;
    });
    return { ...state, pollingCalls, tasks };
  }

  const childIds = Array.isArray(resultData.subagent_ids)
    ? resultData.subagent_ids.flatMap((id) => (typeof id === 'string' ? [id] : []))
    : [];
  const unitIds = Array.isArray(resultData.units)
    ? resultData.units.flatMap((unit) => identities(object(unit)))
    : [];
  const aliases = unique([
    ...(toolId ? [toolId] : []),
    ...identities(args),
    ...identities(payload),
    ...identities(resultData),
    ...childIds,
    ...unitIds,
    ...rows.flatMap((row) => identities(object(row))),
  ]);
  if (!aliases.length) return state;
  const matches = state.tasks.flatMap((task, index) =>
    task.aliases.some((alias) => aliases.includes(alias)) ? [index] : []
  );
  if (toolEvent && !taskNames.has(name ?? '') && !matches.length) return state;
  const matched = matches.map((index) => state.tasks[index]);
  const base = matched[0];
  const id =
    base?.value.id ??
    string(
      resultData.task_id,
      resultData.delivery_id,
      resultData.delegation_id,
      payload.subagent_id,
      payload.child_session_id,
      payload.task_id,
      args.task_id,
      toolId,
      payload.delegation_id
    );
  if (!id) return state;
  let items: TrackedItem[] = [];
  const add = (incoming: TrackedItem) => {
    let index = matchingItem(items, incoming);
    // Replace a dispatch placeholder once its real child identity arrives.
    if (index < 0 && items.length === 1 && items[0].placeholder && items[0].index === undefined)
      index = 0;
    if (index >= 0) items[index] = updateItem(items[index], incoming);
    else items.push(incoming);
  };
  for (const task of matched) for (const item of task.items) add(item);
  const data = { ...payload, ...resultData };
  const output =
    type === 'tool.complete'
      ? taskResult(result)
      : type === 'background.complete' || type === 'subagent.complete'
        ? taskResult({ ...payload, ...receipt })
        : undefined;
  const status =
    taskFailed(result) || taskFailed(payload) || taskFailed(output)
      ? 'failed'
      : itemStatus(type, data, output);
  const title =
    taskTitle(args) ??
    taskTitle({ goal: data.goal, title: data.title, prompt: payload.context }) ??
    taskTitle(resultData.goals) ??
    'Delegated task';
  const target = string(args.target, args.agent, args.agent_name, resultData.to, payload.target);
  const goals = Array.isArray(args.goals)
    ? args.goals
    : Array.isArray(args.tasks)
      ? args.tasks
      : Array.isArray(resultData.goals)
        ? resultData.goals
        : [];
  const resultRows = rows.length
    ? rows
    : Array.isArray(resultData.results)
      ? resultData.results
      : [];
  const childId = string(
    payload.subagent_id,
    payload.child_session_id,
    resultData.subagent_id,
    resultData.child_session_id
  );
  if (childEvent || type === 'background.complete' || childId) {
    const itemAliases = unique([...identities(payload), ...identities(resultData)]).filter(
      (alias) => alias !== payload.delegation_id && alias !== resultData.delegation_id
    );
    add({
      aliases: itemAliases,
      index: typeof data.task_index === 'number' ? data.task_index : undefined,
      placeholder: !childId && !itemAliases.length,
      value: {
        id:
          childId ??
          (typeof data.task_index === 'number'
            ? `${id}:${data.task_index}`
            : (string(payload.task_id) ?? id)),
        title,
        target,
        status,
        result: output,
      },
    });
  } else if (goals.length || resultRows.length) {
    const count = Math.max(goals.length, resultRows.length);
    for (let index = 0; index < count; index++) {
      const row = object(parsed(resultRows[index]));
      const goal = object(goals[index]);
      const itemId = string(
        row.subagent_id,
        row.child_session_id,
        row.task_id,
        row.id,
        childIds[index]
      );
      const rowOutput = taskResult(resultRows[index]);
      add({
        aliases: [...identities(row), ...(itemId ? [itemId] : [])],
        index,
        placeholder: !itemId,
        value: {
          id: itemId ?? `${id}:${index}`,
          title: taskTitle(goals[index]) ?? taskTitle(row) ?? title,
          target: string(row.target, row.agent, goal.target, goal.agent, target),
          status:
            resultRows[index] === undefined ? status : itemStatus('tool.complete', row, rowOutput),
          result: rowOutput,
        },
      });
    }
  } else if (items.length) {
    // Adopt the real work identity without changing the containing card's stable identity.
    const itemId =
      items.length === 1 ? string(resultData.task_id, resultData.delivery_id) : undefined;
    items = items.map((item) =>
      updateItem(item, {
        ...item,
        ...(itemId
          ? {
              aliases: unique([...item.aliases, ...itemIdentities(resultData)]),
              placeholder: false,
            }
          : {}),
        value: {
          ...item.value,
          id: itemId ?? item.value.id,
          target: item.value.target ?? target,
          status,
          result: output,
        },
      })
    );
  } else {
    add({
      aliases: aliases.filter((alias) => alias !== resultData.delegation_id),
      placeholder: true,
      value: {
        id: string(resultData.task_id, resultData.delivery_id) ?? id,
        title,
        target,
        status,
        result: output,
      },
    });
  }
  items.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const task = recovery({
    value: base?.value ?? { id, sessionId, status, summary: title },
    aliases: unique([...matched.flatMap((task) => task.aliases), ...aliases, id]),
    toolName: name ?? base?.toolName,
    batchSize: Math.max(
      ...matched.map((task) => task.batchSize ?? 0),
      Number(data.task_count) || 0,
      goals.length
    ),
    items,
  });
  const tasks = state.tasks.filter((_, index) => !matches.includes(index));
  tasks.splice(matches[0] ?? tasks.length, 0, task);
  return { ...state, tasks };
}
