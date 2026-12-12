import { useId } from 'react';
import { useTurnDisclosure } from '../../chat-shell';
import { TurnProcessFold, useTurnQuietWait } from '@/shared/ui/TurnProcessFold';
import { formatToolProcessAction, toolProcessAction } from '@/shared/lib/toolProcessSummary';
import { OriaThinkingMascot } from '@/shared/ui/OriaThinkingMascot';
import type { BotLanguage, BotMessage, BotToolStep } from '../model/types';
import { botToolLabel } from '../model/botToolLabel';
import './bot-turn-process.css';

type BotToolStepWithTiming = BotToolStep & {
  durationMs?: number;
  startedAt?: number;
  completedAt?: number;
};

export function resolveToolStepDurationMs(tool: BotToolStepWithTiming): number | null {
  if (
    typeof tool.durationMs === 'number' &&
    Number.isFinite(tool.durationMs) &&
    tool.durationMs >= 0
  ) {
    return tool.durationMs;
  }
  if (
    typeof tool.startedAt === 'number' &&
    typeof tool.completedAt === 'number' &&
    Number.isFinite(tool.startedAt) &&
    Number.isFinite(tool.completedAt) &&
    tool.completedAt >= tool.startedAt
  ) {
    return tool.completedAt - tool.startedAt;
  }
  return null;
}

export function formatProcessDuration(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  if (safe < 1000) return `${safe}ms`;
  if (safe < 60_000) return `${Number((safe / 1000).toFixed(1))}s`;
  const mins = Math.floor(safe / 60_000);
  const secs = Math.round((safe % 60_000) / 1000);
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

export interface BotTurnProcessRowProps {
  message: BotMessage;
  archiveId?: string;
  language: BotLanguage;
  durationMs?: number;
  running?: boolean;
  pausedBy?: 'decision' | 'error';
  showReasoning?: boolean;
}

export function BotTurnProcessRow({
  message,
  archiveId,
  language,
  durationMs,
  running = false,
  pausedBy,
  showReasoning = true,
}: BotTurnProcessRowProps) {
  const detailsId = useId();
  const reasoning = showReasoning ? message.reasoning?.trim() : undefined;
  const allTools = (message.toolSteps ?? []) as BotToolStepWithTiming[];
  const failedTools = allTools.filter(
    (tool) =>
      tool.status === 'error' ||
      ('exitCode' in tool && typeof tool.exitCode === 'number' && tool.exitCode !== 0)
  );
  // A failure-only turn still has a process summary and per-step timing.
  // Its compact alerts stay visible when collapsed or when traces are off.
  const failuresOnly =
    !reasoning && failedTools.length > 0 && failedTools.length === allTools.length;
  const tools = !showReasoning
    ? []
    : failuresOnly
      ? failedTools.map((tool) => ({ ...tool, status: 'error' as const }))
      : allTools.filter((tool) => !failedTools.includes(tool));
  const quiet = useTurnQuietWait(running && tools.length === 0, reasoning);
  const runningCount = tools.filter((tool) => tool.status === 'running').length;
  const errorCount = failedTools.length;
  const processState =
    pausedBy === 'decision'
      ? 'waiting'
      : pausedBy === 'error'
        ? 'error'
        : running || runningCount > 0
          ? 'running'
          : errorCount > 0
            ? 'error'
            : 'complete';
  // A provisional streaming row is reused for later turns. Only persist a
  // choice once we can identify the turn, message or underlying tool call.
  const record =
    message.turnId ??
    message.messageUid ??
    allTools[0]?.id ??
    (message.pending ? undefined : message.id);
  const [expanded, setExpanded] = useTurnDisclosure(
    record ? JSON.stringify([archiveId, record]) : undefined,
    showReasoning && (processState === 'running' || errorCount > 0)
  );
  if (
    (!reasoning && !tools.length && !failedTools.length && !(running && quiet && showReasoning)) ||
    (running && !tools.length && !failedTools.length && !quiet)
  )
    return null;

  const stepDurations = allTools
    .map((tool) => resolveToolStepDurationMs(tool))
    .filter((value): value is number => value !== null);
  const totalDurationMs =
    typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0
      ? durationMs
      : stepDurations.length > 0
        ? stepDurations.reduce((sum, value) => sum + value, 0)
        : null;

  const elapsed = totalDurationMs === null ? undefined : formatProcessDuration(totalDurationMs);
  const steps =
    language === 'zh'
      ? `处理了 ${allTools.length} 步`
      : `${allTools.length} ${allTools.length === 1 ? 'step' : 'steps'}`;
  let summary = steps;
  if (showReasoning) {
    if (allTools.length > 0) {
      if (processState === 'running') {
        summary = language === 'zh' ? `正在处理 ${allTools.length} 步` : `Working on ${steps}`;
        if (elapsed) summary += ` · ${elapsed}`;
      } else if (failuresOnly) {
        summary = language === 'zh' ? steps : `Completed ${steps}`;
        if (elapsed) summary += ` · ${elapsed}`;
      } else if (elapsed) {
        summary =
          language === 'zh'
            ? `已执行 ${elapsed} · ${allTools.length} 步操作`
            : `Worked for ${elapsed} · ${steps}`;
      } else if (language === 'en') {
        summary = `Completed ${steps}`;
      }
    } else if (processState === 'running') {
      summary = language === 'zh' ? '思考中…' : 'Thinking…';
    } else {
      summary = language === 'zh' ? '已思考' : 'Thought';
      if (elapsed) summary += language === 'zh' ? ` ${elapsed}` : ` for ${elapsed}`;
    }
  }

  if (pausedBy === 'decision')
    summary = language === 'zh' ? '执行记录 · 等待答复' : 'Execution record · Waiting for input';
  if (pausedBy === 'error')
    summary = language === 'zh' ? '执行记录 · 已中断' : 'Execution record · Interrupted';

  const toolGroups: BotToolStepWithTiming[][] = [];
  for (const tool of tools) {
    const previous = toolGroups.at(-1);
    const action = toolProcessAction(tool.name);
    if (
      previous &&
      tool.status === 'complete' &&
      previous[0]!.status === 'complete' &&
      (action === 'read' || action === 'search') &&
      toolProcessAction(previous[0]!.name) === action
    ) {
      previous.push(tool);
    } else {
      toolGroups.push([tool]);
    }
  }

  const pinnedFailures = failuresOnly && showReasoning && expanded ? [] : failedTools;
  return (
    <div
      className="bot-turn-process"
      data-bot-turn-process={showReasoning || undefined}
      data-bot-turn-process-state={processState}
    >
      {pinnedFailures.map((tool) => (
        <div key={tool.id} role="alert" data-tool-status="error" className="bot-turn-tool-summary">
          ✕ {botToolLabel(tool.name, language)}
          {tool.summary && (
            <>
              {' '}
              · <span>{tool.summary}</span>
            </>
          )}
        </div>
      ))}
      {(reasoning || tools.length > 0 || (running && quiet && showReasoning)) && (
        <TurnProcessFold
          variant="bot"
          detailsId={detailsId}
          open={expanded}
          onToggle={() => setExpanded(!expanded)}
          summary={
            <>
              {showReasoning && processState === 'running' && (
                <OriaThinkingMascot state="tool" size={14} />
              )}
              <span>{summary}</span>
              {showReasoning && errorCount > 0 && (
                <span className="bot-turn-process-error-pill" data-bot-turn-process-meta>
                  {language === 'zh' ? `${errorCount} 失败` : `${errorCount} failed`}
                </span>
              )}
            </>
          }
        >
          {reasoning && <p className="bot-turn-reasoning">{reasoning}</p>}
          {tools.length > 0 && (
            <ul
              className="bot-turn-tool-list"
              aria-label={language === 'zh' ? '工具调用' : 'Tool calls'}
            >
              {toolGroups.map((group) => {
                const tool = group[0]!;
                const stepMs = resolveToolStepDurationMs(tool);
                const summaries = [
                  ...new Set(
                    group
                      .map(({ name, summary }) => {
                        const detail = summary?.trim();
                        return detail && detail.toLowerCase() !== name.trim().toLowerCase()
                          ? detail
                          : undefined;
                      })
                      .filter(Boolean)
                  ),
                ];
                return (
                  <li
                    key={tool.id}
                    data-tool-status={tool.status}
                    role={tool.status === 'error' ? 'alert' : undefined}
                  >
                    <span
                      className="bot-turn-tool-status"
                      aria-label={
                        tool.status === 'complete'
                          ? language === 'zh'
                            ? '已完成'
                            : 'Completed'
                          : tool.status === 'error'
                            ? language === 'zh'
                              ? '失败'
                              : 'Failed'
                            : language === 'zh'
                              ? '进行中'
                              : 'Running'
                      }
                    >
                      {tool.status === 'complete' ? '✓' : tool.status === 'error' ? '✕' : '…'}
                    </span>
                    <span className="bot-turn-tool-name">
                      {group.length === 1
                        ? botToolLabel(tool.name, language)
                        : formatToolProcessAction(
                            toolProcessAction(tool.name),
                            language,
                            group.length
                          )}
                    </span>
                    {summaries.length > 0 && (
                      <span className="bot-turn-tool-summary">{summaries.join(' · ')}</span>
                    )}
                    {group.length === 1 && stepMs !== null && (
                      <span className="bot-turn-tool-duration" data-tool-duration>
                        {formatProcessDuration(stepMs)}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </TurnProcessFold>
      )}
    </div>
  );
}
