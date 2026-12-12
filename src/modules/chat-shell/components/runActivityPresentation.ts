import type { AppSettings } from '../../../types';
import type { RunBlock } from '../../../entities/run';
import { translateRunText } from '../../../entities/run';
import { groupedToolRowSummary } from './oriaCoreProcessSummary';

export const runActivityCopy = {
  zh: {
    activity: '\u8fd0\u884c\u52a8\u6001',
    changes: '\u53d8\u66f4',
    complete: '\u5df2\u5b8c\u6210',
    details: '\u8be6\u60c5',
    error: '\u9700\u8981\u5904\u7406',
    errorDetail: '\u9519\u8bef',
    filesChanged: '\u4e2a\u6587\u4ef6',
    input: '\u8f93\u5165',
    more: '\u66f4\u591a\u6b65\u9aa4\u5df2\u6298\u53e0',
    output: '\u8f93\u51fa',
    preview: '\u9884\u89c8',
    progress: '\u8fdb\u5ea6',
    running: '\u6b63\u5728\u6267\u884c',
    terminal: '\u7ec8\u7aef',
  },
  en: {
    activity: 'Activity',
    changes: 'Changes',
    complete: 'Complete',
    details: 'Details',
    error: 'Needs attention',
    errorDetail: 'Error',
    filesChanged: 'files',
    input: 'Input',
    more: 'more steps folded',
    output: 'Output',
    preview: 'Preview',
    progress: 'Progress',
    running: 'Running',
    terminal: 'Terminal',
  },
};

const narrativeText = {
  zh: {
    'narrative.complete': '\u4efb\u52a1\u5df2\u5b8c\u6210',
    'narrative.error': '\u4efb\u52a1\u9700\u8981\u5904\u7406',
    'narrative.idle': '\u4efb\u52a1\u52a8\u6001',
    'narrative.inspect': '\u5df2\u68c0\u67e5\u4e0a\u4e0b\u6587',
    'narrative.edit': '\u5df2\u4fee\u6539\u6587\u4ef6',
    'narrative.preview': '\u5df2\u68c0\u67e5\u9884\u89c8',
    'narrative.tool': '\u5df2\u8c03\u7528\u5de5\u5177',
    'narrative.stepsCompleted': '{n} \u4e2a\u6b65\u9aa4\u5df2\u5b8c\u6210',
  },
  en: {
    'narrative.complete': 'Task complete',
    'narrative.error': 'Task needs attention',
    'narrative.idle': 'Task activity',
    'narrative.inspect': 'Inspected context',
    'narrative.edit': 'Edited files',
    'narrative.preview': 'Checked preview',
    'narrative.tool': 'Ran tools',
    'narrative.stepsCompleted': '{n} steps completed',
  },
};

export function translateRunActivityText(
  key: string | undefined,
  fallback: string | undefined,
  language: AppSettings['language'],
  params?: Record<string, string>
) {
  const localText = key
    ? (narrativeText[language === 'zh' ? 'zh' : 'en'] as Record<string, string>)[key]
    : undefined;
  const raw = localText ?? translateRunText(key, fallback, language);
  if (!raw || !params) return raw;
  return Object.entries(params).reduce(
    (result, [paramKey, paramValue]) =>
      result.replace(new RegExp(`\\{${paramKey}\\}`, 'g'), paramValue),
    raw
  );
}

/**
 * Main output is the durable trace: commands, tool evidence, reasoning content,
 * changes, approvals, and failures. Short-lived lifecycle statuses such as
 * "request prepared" belong to the run header/progress popover as a refresh slot,
 * otherwise they stack next to real events and make the stream look duplicated.
 */
export function shouldShowRunBlockInMainOutput(block: RunBlock): boolean {
  if (block.kind === 'model' || block.kind === 'fallback') return false;
  if (block.kind === 'summary') return block.titleKey === 'error.title';

  if (block.kind === 'thinking') {
    if (block.error) return true;
    if (block.titleKey === 'thinking.running' || block.titleKey === 'thinking.complete') {
      return false;
    }
    if (block.titleKey?.startsWith('thinking.reasoning')) {
      return hasReadablePayload(block);
    }
    return hasDurablePayload(block) || hasReadablePayload(block);
  }

  if (block.status === 'complete' && isRefreshOnlyCompletion(block)) return false;

  return true;
}

export interface CollapsedRunBlockGroup {
  id: string;
  kind: 'collapsed';
  blocks: RunBlock[];
  summary: string;
}

export function collapseCompletedRunBlocks(
  blocks: RunBlock[],
  language: AppSettings['language']
): Array<RunBlock | CollapsedRunBlockGroup> {
  const result: Array<RunBlock | CollapsedRunBlockGroup> = [];
  let pending: RunBlock[] = [];

  const flush = () => {
    if (pending.length === 0) return;
    result.push({
      id: `collapsed-${pending[0]!.id}`,
      kind: 'collapsed',
      blocks: [...pending],
      summary: groupedToolRowSummary(pending, language === 'zh' ? 'zh' : 'en'),
    });
    pending = [];
  };

  for (const block of blocks) {
    const groupable = isLowValueCompletedBlock(block);
    if (groupable && block.status === 'complete') pending.push(block);
    else {
      flush();
      result.push(block);
    }
  }
  flush();
  return result;
}

/**
 * Collapse consecutive tool/terminal blocks into one default-collapsed group.
 * Used for Oria Core live turns so the stream shows a single tool card instead of
 * duplicating every "已运行 …" activity row under the narrative header.
 */
export function collapseConsecutiveToolBlocks(
  blocks: RunBlock[],
  language: AppSettings['language'],
  options: { includeRunning?: boolean; canGroup?: (block: RunBlock) => boolean } = {}
): Array<RunBlock | CollapsedRunBlockGroup> {
  const includeRunning = options.includeRunning ?? true;
  const result: Array<RunBlock | CollapsedRunBlockGroup> = [];
  let pending: RunBlock[] = [];

  const isGroupable = (block: RunBlock) => {
    if (block.kind !== 'tool' && block.kind !== 'terminal') return false;
    if (block.approvalGate || block.error || block.proposal || block.diffSummary?.hasChanges)
      return false;
    if (options.canGroup && !options.canGroup(block)) return false;
    if (block.status === 'running') return includeRunning;
    return block.status === 'complete' || block.status === 'error';
  };

  const flush = () => {
    if (pending.length === 0) return;
    result.push({
      id: `collapsed-tools-${pending[0]!.id}`,
      kind: 'collapsed',
      blocks: [...pending],
      summary: groupedToolRowSummary(pending, language === 'zh' ? 'zh' : 'en'),
    });
    pending = [];
  };

  for (const block of blocks) {
    if (isGroupable(block)) pending.push(block);
    else {
      flush();
      result.push(block);
    }
  }
  flush();
  return result;
}

function isLowValueCompletedBlock(block: RunBlock): boolean {
  if (block.status !== 'complete') return false;
  if (
    block.approvalGate ||
    block.error ||
    block.proposal ||
    block.diffSummary?.hasChanges ||
    block.input?.advisoryAgentId === 'codex' ||
    block.input?.advisoryAgentId === 'claude-code'
  ) {
    return false;
  }
  if (block.kind !== 'tool') return false;

  const toolName = (block.toolName ?? block.title).toLowerCase();
  // Group read/search/list AND shell/command tools so Oria Core does not dump a
  // column of uncollapsed "已运行 …" rows under the turn.
  return (
    /(?:^|[.:/_-])(read|search|find|list|get|inspect|bash|shell|exec|command|run_terminal|run_command|terminal)(?:$|[.:/_-])/.test(
      toolName
    ) ||
    toolName === 'tool' ||
    !toolName
  );
}

function isRefreshOnlyCompletion(block: RunBlock): boolean {
  if (block.kind !== 'tool' && block.kind !== 'terminal' && block.kind !== 'preview') {
    return false;
  }
  if (hasDurablePayload(block) || hasReadablePayload(block)) return false;

  return (
    block.titleKey === 'tool.generic.complete' ||
    block.titleKey === 'tool.command.complete' ||
    block.titleKey === 'tool.preview.complete' ||
    /^(tool|command|preview)\s+(complete|completed|done)$/i.test(block.title.trim()) ||
    /^(工具|命令|预览).*(完成|已完成)$/u.test(block.title.trim())
  );
}

function hasDurablePayload(block: RunBlock): boolean {
  return Boolean(
    block.error ||
    block.result ||
    block.diffSummary?.hasChanges ||
    block.proposal ||
    block.steps?.length ||
    (block.input && Object.keys(block.input).length > 0)
  );
}

function hasReadablePayload(block: RunBlock): boolean {
  const summary = block.summaryKey ? undefined : block.summary;
  return Boolean(block.detail?.trim() || summary?.trim());
}
