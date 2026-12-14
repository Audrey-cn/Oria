import type { OriaCoreTurnSegment } from '../../../shared/lib/oria-core/oriaCoreTurnSegments';
import { continueOrderedListAcrossTexts } from '../../../shared/lib/oria-core/oriaCoreAssistantText';
import type { RunBlock } from '../../../entities/run';
import {
  describeToolStep,
  formatToolProcessAction,
  toolProcessAction,
  type ToolProcessAction,
} from '../../../shared/lib/toolProcessSummary';

/** Truncate a one-line tool/command summary for collapsible row titles. */
export function truncateToolRowTitle(text: string, max = 72): string {
  const one = text.replace(/\s+/g, ' ').trim();
  if (one.length <= max) return one;
  return `${one.slice(0, Math.max(1, max - 1))}…`;
}

function toolCommand(block: RunBlock): string | undefined {
  const { command, cmd } = block.input ?? {};
  return [command, cmd].find(
    (value): value is string => typeof value === 'string' && !!value.trim()
  );
}

export function blockToolAction(block: RunBlock): ToolProcessAction {
  return block.kind === 'terminal' || toolCommand(block)
    ? 'command'
    : toolProcessAction(block.toolName || block.title);
}

const approvalLabels = {
  zh: {
    pending: '等待批准，尚未执行',
    denied: '已拒绝，未执行',
    timed_out: '审批超时，未执行',
    cancelled: '审批已取消，未执行',
    blocked: '已阻止，未执行',
  },
  en: {
    pending: 'Awaiting approval · Not yet run',
    denied: 'Denied · Not run',
    timed_out: 'Approval timed out · Not run',
    cancelled: 'Approval cancelled · Not run',
    blocked: 'Blocked · Not run',
  },
};

export function processAttention(blocks: RunBlock[], language: 'zh' | 'en'): string | undefined {
  const gates = new Set(blocks.map((block) => block.approvalGate));
  const labels = approvalLabels[language];
  const gate = (Object.keys(labels) as Array<keyof typeof labels>).find((key) => gates.has(key));
  const pending = blocks.some((block) => !block.approvalGate && block.status === 'pending');
  const failures = blocks.filter(
    (block) => !block.approvalGate && (block.error || block.status === 'error')
  ).length;
  return (
    [
      gate && labels[gate],
      pending && (language === 'zh' ? '等待执行' : 'Pending'),
      failures && (language === 'zh' ? `${failures} 次失败` : `${failures} failed`),
    ]
      .filter(Boolean)
      .join(' · ') || undefined
  );
}

export function singleToolRowSummary(block: RunBlock, language: 'zh' | 'en'): string {
  const action = blockToolAction(block);
  const { path, filePath, file_path, target, query, pattern, searchTerm } = block.input ?? {};
  const file = path ?? filePath ?? file_path ?? target;
  const search = query ?? pattern ?? searchTerm;
  const fileLabel =
    typeof file === 'string'
      ? file.trim().replaceAll('\\', '/').split('/').filter(Boolean).at(-1)
      : undefined;
  const label =
    action === 'command'
      ? toolCommand(block)
      : action === 'search' && typeof search === 'string' && search.trim()
        ? `"${search.trim()}"`
        : action === 'tool'
          ? undefined
          : fileLabel;
  const tool = block.toolName ?? block.title;
  if (block.approvalGate || block.status === 'error' || block.error) {
    const status = block.approvalGate
      ? approvalLabels[language][block.approvalGate]
      : language === 'zh'
        ? '失败'
        : 'Failed';
    return truncateToolRowTitle(`${status} · ${label || tool}`);
  }
  if (block.status === 'pending') {
    return truncateToolRowTitle(`${language === 'zh' ? '等待执行' : 'Pending'} · ${label || tool}`);
  }
  if (/^(?:todo(?:_?write|s)?|update_plan|write_todos)$/i.test(tool)) {
    if (block.status === 'complete') return language === 'zh' ? '更新了计划' : 'Updated plan';
    return language === 'zh' ? '正在更新计划' : 'Updating plan';
  }
  if (action === 'tool') {
    const described = describeToolStep(tool, block.input, language, block.status === 'running');
    if (described) return truncateToolRowTitle(described);
  }
  return truncateToolRowTitle(
    formatToolProcessAction(action, language, 1, block.status === 'running', label)
  );
}

export function groupedToolRowSummary(blocks: RunBlock[], language: 'zh' | 'en'): string {
  if (blocks.length === 1) return singleToolRowSummary(blocks[0]!, language);

  const totals = new Map<ToolProcessAction, { done: number; running: number }>();
  for (const block of blocks) {
    const action = blockToolAction(block);
    const total = totals.get(action) ?? { done: 0, running: 0 };
    if (block.status === 'running') total.running += 1;
    else total.done += 1;
    totals.set(action, total);
  }
  return [...totals]
    .flatMap(([action, { done, running }]) => [
      ...(done ? [formatToolProcessAction(action, language, done)] : []),
      ...(running ? [formatToolProcessAction(action, language, running, true)] : []),
    ])
    .join(' · ');
}

/**
 * Split stamped turnSegments for completed presentation:
 * - processSegs: thinking | tools | intermediate text (inside the execution log)
 * - final answer lives on message.content outside the block
 *
 * Trailing non-interim text that duplicates/continues finalContent is excluded
 * from the process block so the body is not shown twice.
 */
export function splitProcessAndFinalSegments(
  segments: OriaCoreTurnSegment[],
  finalContent: string
): { processSegs: OriaCoreTurnSegment[]; finalOutside: boolean } {
  const final = finalContent.trim();
  const processSegs = [...segments];
  while (processSegs.length > 0) {
    const last = processSegs[processSegs.length - 1]!;
    if (last.kind !== 'text' || last.interim) break;
    if (!final) break;
    const t = last.text.trim();
    if (!t) {
      processSegs.pop();
      continue;
    }
    if (final === t || final.startsWith(t) || t.startsWith(final) || final.includes(t)) {
      processSegs.pop();
      continue;
    }
    break;
  }
  return { processSegs, finalOutside: final.length > 0 };
}

export function countToolsInSegments(segments: OriaCoreTurnSegment[]): number {
  return segments.reduce((n, s) => (s.kind === 'tools' ? n + s.toolIds.length : n), 0);
}

export function totalThinkingElapsedMs(segments: OriaCoreTurnSegment[]): number | undefined {
  let sum = 0;
  let any = false;
  for (const s of segments) {
    if (s.kind !== 'thinking') continue;
    if (typeof s.elapsedMs !== 'number' || !Number.isFinite(s.elapsedMs) || s.elapsedMs < 0)
      continue;
    sum += s.elapsedMs;
    any = true;
  }
  return any ? sum : undefined;
}

/**
 * Whether this assistant message should render the completed execution log.
 * Sealed (!interim) messages always use the completed fold — including a prior
 * turn that is still latestAssistantMessageId while the next user turn is streaming.
 * Live streaming rows are interim (and usually suppressed in favor of liveTurnSegments).
 */
export function shouldUseOriaCoreCompletedTimeline(opts: {
  oriaCoreTurnPresentation: boolean;
  hasTurnSegments: boolean;
  interim?: boolean;
}): boolean {
  return Boolean(opts.oriaCoreTurnPresentation && opts.hasTurnSegments && !opts.interim);
}

/**
 * Interim (in-flight) assistant rows may own body text via timeline segments.
 * Sealed rows keep their final body in the message bubble outside the log.
 */
export function shouldTimelineOwnBody(opts: {
  oriaCoreTurnPresentation: boolean;
  interim?: boolean;
  hasTextSegment: boolean;
}): boolean {
  return Boolean(opts.oriaCoreTurnPresentation && opts.interim && opts.hasTextSegment);
}

/**
 * Display-time rewrite: ordered lists continue across text segments in event order.
 * Does not mutate projection state — safe for live, process-block, and hydrate.
 */
export function withContinuedListNumbering(segments: OriaCoreTurnSegment[]): OriaCoreTurnSegment[] {
  const idxs: number[] = [];
  const texts: string[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const s = segments[i];
    if (s?.kind === 'text') {
      idxs.push(i);
      texts.push(s.text);
    }
  }
  if (texts.length === 0) return segments;
  const continued = continueOrderedListAcrossTexts(texts);
  if (continued.every((t, i) => t === texts[i])) return segments;
  return segments.map((s, i) => {
    const ti = idxs.indexOf(i);
    if (ti < 0 || s.kind !== 'text') return s;
    return { ...s, text: continued[ti]! };
  });
}

/** Join continued process text for continuing the final answer outside the block. */
export function joinedContinuedProcessText(segments: OriaCoreTurnSegment[]): string {
  return withContinuedListNumbering(segments)
    .filter((s): s is Extract<OriaCoreTurnSegment, { kind: 'text' }> => s.kind === 'text')
    .map((s) => s.text)
    .join('\n');
}
