import {
  CheckCircle2,
  Clock3,
  Circle,
  ExternalLink,
  GitBranch,
  Loader2,
  Terminal,
  XCircle,
} from 'lucide-react';
import type { AgentRunEvent, PlanStep, RunState, RunStep } from '../../../entities/run';
import { runStepSummary, runStepTitle } from '../../../entities/run';
import type { AppSettings } from '../../../types';
import { displayText, formatTime as formatTimeShared } from '../../../shared/utils';

interface ActiveToolCall {
  sessionId: string;
  toolName: string;
  input: unknown;
}

interface RunProgressContentProps {
  language: AppSettings['language'];
  activeToolCall?: ActiveToolCall | null;
  compact?: boolean;
  planSteps: PlanStep[];
  runState: RunState;
  runEvents: AgentRunEvent[];
  onOpenChanges?: () => void;
  onOpenTerminal?: () => void;
  onOpenWorkspace?: () => void;
}

const copy = {
  zh: {
    actions: '\u5feb\u6377\u64cd\u4f5c',
    activity: '\u5b8c\u6574\u52a8\u6001',
    completed: '\u5df2\u5b8c\u6210',
    current: '\u5f53\u524d\u6b65\u9aa4',
    details: '\u5b8c\u6574\u5185\u5bb9',
    idle: '\u6682\u65e0\u8fd0\u884c\u8fdb\u5ea6',
    idleDesc:
      '\u4efb\u52a1\u5f00\u59cb\u540e\uff0c\u6a21\u578b\u8bf7\u6c42\u3001\u5de5\u5177\u8c03\u7528\u3001\u6587\u4ef6\u53d8\u66f4\u548c\u6700\u7ec8\u7ed3\u679c\u4f1a\u5728\u8fd9\u91cc\u805a\u5408\u663e\u793a\u3002',
    input: '\u8f93\u5165',
    noActivity: '\u6682\u65e0\u52a8\u6001',
    noSteps: '\u6682\u65e0\u6b65\u9aa4',
    openChanges: '\u67e5\u770b\u53d8\u66f4',
    openTerminal: '\u6253\u5f00\u7ec8\u7aef',
    openWorkspace: '\u6253\u5f00\u5de5\u4f5c\u533a',
    output: '\u8f93\u51fa',
    planReference: '\u8ba1\u5212\u53c2\u8003',
    progressComplete: '\u5df2\u5b8c\u6210',
    progressError: '\u9700\u8981\u5904\u7406',
    progressIdle: '\u7b49\u5f85\u4efb\u52a1',
    progressRunning: '\u6b63\u5728\u6267\u884c',
    runningTool: '\u6b63\u5728\u8c03\u7528\u5de5\u5177',
    steps: '\u6267\u884c\u6b65\u9aa4',
  },
  en: {
    actions: 'Quick actions',
    activity: 'Full activity',
    completed: 'Completed',
    current: 'Current step',
    details: 'Full details',
    idle: 'No active progress',
    idleDesc:
      'Model requests, tool calls, file changes, and final results will appear here after a task starts.',
    input: 'Input',
    noActivity: 'No activity yet',
    noSteps: 'No steps yet',
    openChanges: 'Open changes',
    openTerminal: 'Open terminal',
    openWorkspace: 'Open workspace',
    output: 'Output',
    planReference: 'Plan reference',
    progressComplete: 'Complete',
    progressError: 'Needs attention',
    progressIdle: 'Waiting for task',
    progressRunning: 'Running',
    runningTool: 'Running tool',
    steps: 'Execution steps',
  },
};

function statusTone(status: RunStep['status']) {
  if (status === 'running') return 'border-warning/35 bg-warning/10 text-warning';
  if (status === 'error') return 'border-danger/30 bg-danger/10 text-danger';
  if (status === 'complete') return 'border-success/30 bg-success/10 text-success';
  return 'border-border bg-control text-text-500';
}

function runStatusTone(status: RunState['status']) {
  if (status === 'running') return statusTone('running');
  if (status === 'error') return statusTone('error');
  if (status === 'complete') return statusTone('complete');
  return statusTone('pending');
}

function runEventDotClass(status: AgentRunEvent['status'] | RunStep['status']) {
  if (status === 'running') return 'bg-warning';
  if (status === 'error') return 'bg-danger';
  return 'bg-success';
}

function runStateLabel(status: RunState['status'], t: typeof copy.zh) {
  if (status === 'running') return t.progressRunning;
  if (status === 'complete') return t.progressComplete;
  if (status === 'error') return t.progressError;
  return t.progressIdle;
}

function runStepStatusIcon(status: RunStep['status']) {
  if (status === 'running') return <Loader2 size={13} className="animate-spin" />;
  if (status === 'error') return <XCircle size={13} />;
  if (status === 'complete') return <CheckCircle2 size={13} />;
  return <Circle size={13} />;
}

// 薄包装（战役 B 收敛）：保留本地 '' 兜底契约（falsy 时间戳 → 空串，与 progress-inspector 契约一致）；
// 格式逻辑归共享实现，locale 按 UI 语言传入。
function formatTime(date?: Date, locale?: string) {
  if (!date) return '';
  return formatTimeShared(date, locale);
}

function hasStepDetails(step: RunStep) {
  return Boolean(step.input || step.output || step.error || step.detail);
}

function DetailBlock({ label, value }: { label: string; value: unknown }) {
  if (!value) return null;

  return (
    <div className="mt-2 rounded-md border border-border-subtle bg-control px-2 py-1.5">
      <div className="mb-1 text-[10px] font-medium uppercase tracking-normal text-text-500">
        {label}
      </div>
      <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-5 text-text-300">
        {displayText(value)}
      </pre>
    </div>
  );
}

export function RunProgressContent({
  language,
  activeToolCall,
  compact = false,
  planSteps,
  runState,
  runEvents,
  onOpenChanges,
  onOpenTerminal,
  onOpenWorkspace,
}: RunProgressContentProps) {
  const t = copy[language === 'zh' ? 'zh' : 'en'];
  const currentStep =
    runState.steps.find((step) => step.status === 'running') ?? runState.steps.at(-1);
  const hasSteps = runState.steps.length > 0;
  const hasActions = Boolean(onOpenChanges || onOpenTerminal || onOpenWorkspace);

  return (
    <div className={compact ? 'space-y-3' : 'space-y-4'}>
      <section className={`rounded-lg border p-3 shadow-control ${runStatusTone(runState.status)}`}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-medium">
              {runStepStatusIcon(runState.status === 'idle' ? 'pending' : runState.status)}
              <span>{runStateLabel(runState.status, t)}</span>
            </div>
            <div className="mt-1 truncate text-sm font-medium text-text-100">
              {displayText(currentStep ? runStepTitle(currentStep, language) : undefined, t.idle)}
            </div>
          </div>
          <span className="shrink-0 rounded-full border border-current/20 px-2 py-0.5 text-[10px]">
            {runState.completedCount}/{runState.totalCount || planSteps.length || 0}
          </span>
        </div>
        {(currentStep?.summary ||
          currentStep?.summaryKey ||
          currentStep?.detail ||
          runState.status === 'idle') && (
          <div className="mt-2 line-clamp-4 whitespace-pre-wrap break-words text-xs leading-5 text-text-400">
            {currentStep
              ? displayText(runStepSummary(currentStep, language) || currentStep.detail)
              : t.idleDesc}
          </div>
        )}
      </section>

      {hasActions && (
        <section>
          <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-text-500">
            {t.actions}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {onOpenChanges && (
              <button
                type="button"
                onClick={onOpenChanges}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-control px-2.5 text-xs text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
              >
                <GitBranch size={13} />
                {t.openChanges}
              </button>
            )}
            {onOpenTerminal && (
              <button
                type="button"
                onClick={onOpenTerminal}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-control px-2.5 text-xs text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
              >
                <Terminal size={13} />
                {t.openTerminal}
              </button>
            )}
            {onOpenWorkspace && (
              <button
                type="button"
                onClick={onOpenWorkspace}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-control px-2.5 text-xs text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
              >
                <ExternalLink size={13} />
                {t.openWorkspace}
              </button>
            )}
          </div>
        </section>
      )}

      {activeToolCall && (
        <section className="rounded-lg border border-border bg-panel p-3 shadow-control">
          <div className="flex items-center gap-2 text-xs font-medium text-text-200">
            <Clock3 size={14} />
            {t.runningTool}
          </div>
          <div className="mt-1 text-xs font-medium text-text-100">
            {displayText(activeToolCall.toolName)}
          </div>
          <div className="mt-1 line-clamp-4 whitespace-pre-wrap break-words text-xs leading-5 text-text-400">
            {displayText(activeToolCall.input)}
          </div>
        </section>
      )}

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <div className="text-[11px] font-medium uppercase tracking-wider text-text-500">
            {t.steps}
          </div>
          {hasSteps && (
            <span className="rounded-full border border-border-subtle bg-control px-2 py-0.5 text-[10px] text-text-500">
              {runState.completedCount} {t.completed}
            </span>
          )}
        </div>
        {hasSteps ? (
          runState.steps.map((step) => (
            <div
              key={step.id}
              className="grid grid-cols-[24px_1fr] gap-2 rounded-lg border border-border bg-panel p-2"
            >
              <span
                className={`mt-0.5 flex h-6 w-6 items-center justify-center rounded-full border ${statusTone(step.status)}`}
              >
                {runStepStatusIcon(step.status)}
              </span>
              <div className="min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <div className="truncate text-xs font-medium text-text-200">
                    {displayText(runStepTitle(step, language))}
                  </div>
                  {step.diffSummary?.hasChanges && (
                    <button
                      type="button"
                      onClick={onOpenChanges}
                      className="shrink-0 rounded-full border border-border-subtle bg-control px-1.5 py-0.5 text-[10px] text-text-500 transition-colors hover:bg-control-hover hover:text-text-100"
                    >
                      +{step.diffSummary.additions} -{step.diffSummary.deletions}
                    </button>
                  )}
                </div>
                {(step.summary || step.summaryKey || step.detail) && (
                  <div className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-xs leading-5 text-text-400">
                    {displayText(runStepSummary(step, language) || step.detail)}
                  </div>
                )}
                {hasStepDetails(step) && (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-[11px] text-text-500 transition-colors hover:text-text-200">
                      {t.details}
                    </summary>
                    <DetailBlock label={t.input} value={step.input} />
                    <DetailBlock label={t.output} value={step.output} />
                    <DetailBlock label="Error" value={step.error} />
                    <DetailBlock label={t.details} value={step.detail} />
                  </details>
                )}
              </div>
            </div>
          ))
        ) : (
          <div className="rounded-lg border border-border bg-panel p-3 text-xs leading-5 text-text-400">
            <div className="font-medium text-text-300">{t.noSteps}</div>
            <div className="mt-1">{t.idleDesc}</div>
          </div>
        )}
      </section>

      <section className="space-y-2">
        <div className="text-[11px] font-medium uppercase tracking-wider text-text-500">
          {t.activity}
        </div>
        {runEvents.length > 0 ? (
          runEvents.map((event) => (
            <div key={event.id} className="grid grid-cols-[14px_1fr] gap-2">
              <span className="mt-1 flex h-3.5 w-3.5 items-center justify-center rounded-full border border-border-subtle bg-control">
                <span className={`h-1.5 w-1.5 rounded-full ${runEventDotClass(event.status)}`} />
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs font-medium text-text-200">
                  <span className="truncate">{displayText(event.title)}</span>
                  <span className="shrink-0 text-[10px] text-text-500">
                    {formatTime(event.timestamp, language)}
                  </span>
                </div>
                {(event.summary || event.detail || event.error) && (
                  <div className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-xs leading-5 text-text-400">
                    {displayText(event.summary || event.error || event.detail)}
                  </div>
                )}
                {(event.input || event.result || event.error || event.detail) && (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-[11px] text-text-500 transition-colors hover:text-text-200">
                      {t.details}
                    </summary>
                    <DetailBlock label={t.input} value={event.input} />
                    <DetailBlock label={t.output} value={event.result} />
                    <DetailBlock label="Error" value={event.error} />
                    <DetailBlock label={t.details} value={event.detail} />
                  </details>
                )}
              </div>
            </div>
          ))
        ) : (
          <div className="rounded-lg border border-border bg-panel p-3 text-xs leading-5 text-text-400">
            {t.noActivity}
          </div>
        )}
      </section>

      {planSteps.length > 0 && (
        <section className="space-y-2">
          <div className="text-[11px] font-medium uppercase tracking-wider text-text-500">
            {t.planReference}
          </div>
          {planSteps.map((step, index) => (
            <div
              key={step.id}
              className="flex gap-2 rounded-lg border border-border bg-panel p-2 text-xs leading-5"
            >
              <span className="text-text-500">{index + 1}.</span>
              <span className={step.inProgress ? 'font-medium text-text-100' : 'text-text-400'}>
                {step.description}
              </span>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
