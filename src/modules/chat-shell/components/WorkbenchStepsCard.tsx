import '../../../shared/ui/proposal-card.css';
import { useId } from 'react';
import { useTurnDisclosure } from './TurnDisclosure';
import {
  CheckCircle2,
  Loader2,
  ChevronDown,
  Circle,
  ListChecks,
  Minus,
  Play,
  X,
} from 'lucide-react';
import type { WorkbenchStep } from '../model/workbenchSteps';

interface WorkbenchStepsCardProps {
  steps: readonly WorkbenchStep[];
  language: string;
  isLive?: boolean;
  waitingForInput?: boolean;
  expanded?: boolean;
  terminalStatus?: 'complete' | 'error' | 'cancelled';
  onExpandedChange?: (expanded: boolean) => void;
  onApply?: () => void;
  elapsedSeconds?: number;
}

export function WorkbenchStepsCard(props: WorkbenchStepsCardProps) {
  const started = props.steps.some((step) => step.completed || step.failed || step.skipped);
  return <TaskChecklistCard {...props} plan onApply={started ? undefined : props.onApply} />;
}

export function TaskChecklistCard(props: WorkbenchStepsCardProps & { plan?: boolean }) {
  if (!props.steps.length) return null;
  const complete = props.steps.every((step) => step.completed && !step.failed && !step.skipped);
  return <Checklist {...props} complete={complete} />;
}

function Checklist({
  steps,
  language,
  isLive = false,
  waitingForInput = false,
  expanded,
  onExpandedChange,
  onApply,
  elapsedSeconds,
  complete,
  plan,
  terminalStatus,
}: WorkbenchStepsCardProps & { complete: boolean; plan?: boolean }) {
  const [internalExpanded, setInternalExpanded] = useTurnDisclosure(
    'steps',
    !isLive && !terminalStatus && !complete
  );
  const contentId = useId();
  const isExpanded = expanded ?? internalExpanded;
  const zh = language === 'zh';
  const completed = steps.filter((step) => step.completed && !step.failed && !step.skipped).length;
  const inProgress = steps.filter((step) => step.inProgress && !step.completed).length;
  const isActive = !waitingForInput && !terminalStatus && (inProgress > 0 || isLive);
  const currentStep = isActive
    ? steps.find((step) => step.inProgress && !step.completed)?.description
    : undefined;

  const formatElapsed = (seconds: number): string => {
    if (seconds < 60) return `${seconds}s`;
    return `${Math.floor(seconds / 60)}m`;
  };

  const labels = zh
    ? {
        title: '任务步骤',
        done: '已完成',
        running: '进行中',
        pending: '待执行',
        failed: '失败',
        skipped: '已跳过',
        workedFor: (time: string) => `已运行 ${time}`,
      }
    : {
        title: 'Task steps',
        done: 'Completed',
        running: 'In progress',
        pending: 'Pending',
        failed: 'Failed',
        skipped: 'Skipped',
        workedFor: (time: string) => `Worked for ${time}`,
      };

  return (
    <section
      data-workbench-steps-card
      data-workbench-steps-live={(!complete && isActive) || undefined}
      className={
        !isExpanded
          ? 'ncc-proposal-receipt'
          : 'my-3 overflow-hidden rounded-[var(--oria-card-radius)] border border-[var(--oria-card-border)] bg-[var(--oria-card-surface)]'
      }
    >
      <div
        className={!isExpanded ? 'flex items-center gap-2' : 'flex items-center gap-2 px-3 py-2'}
      >
        <button
          type="button"
          aria-expanded={isExpanded}
          aria-controls={contentId}
          onClick={() => {
            setInternalExpanded(!isExpanded);
            onExpandedChange?.(!isExpanded);
          }}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-left text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          {complete ? <CheckCircle2 size={14} /> : <ListChecks size={14} />}
          <span className="font-medium text-text-200">
            {terminalStatus === 'cancelled'
              ? zh
                ? '已停止'
                : 'Stopped'
              : terminalStatus === 'error'
                ? labels.failed
                : (currentStep ??
                  (complete
                    ? labels.done
                    : isActive && elapsedSeconds !== undefined
                      ? labels.workedFor(formatElapsed(elapsedSeconds))
                      : labels.title))}
          </span>
          <span className="shrink-0 rounded-md bg-control px-1.5 py-0.5 text-[10px] tabular-nums text-text-400">
            {plan && (zh ? '计划 ' : 'Plan ')}
            <span>
              {completed}/{steps.length}
            </span>
          </span>
          <ChevronDown
            size={14}
            className={`ml-auto shrink-0 text-text-500 transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`}
          />
        </button>
        {onApply && !isLive && !complete ? (
          <button
            type="button"
            data-plan-apply-button
            onClick={onApply}
            className="flex items-center gap-1 rounded-md px-2 py-1 text-xs hover:bg-control-hover focus-visible:ring-1 focus-visible:ring-accent"
          >
            <Play size={12} />
            {zh ? '采用计划' : 'Use plan'}
          </button>
        ) : null}
      </div>
      <div
        id={contentId}
        aria-hidden={!isExpanded}
        inert={!isExpanded}
        className={`grid transition-[grid-template-rows,opacity] duration-200 motion-reduce:transition-none ${isExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}
      >
        <div className="min-h-0 overflow-hidden">
          <ol className="space-y-1 border-t border-border-subtle px-3 py-2">
            {steps.map((step, index) => {
              const status = step.failed
                ? 'failed'
                : step.skipped
                  ? 'skipped'
                  : step.completed
                    ? 'done'
                    : isActive && step.inProgress
                      ? 'running'
                      : 'pending';

              return (
                <li
                  key={`${step.id}:${index}`}
                  data-workbench-step-status={status}
                  className="flex items-start gap-2 py-1 text-xs leading-5"
                >
                  {status === 'done' ? (
                    <CheckCircle2
                      size={14}
                      aria-label={labels.done}
                      className="mt-0.5 shrink-0 text-text-500"
                    />
                  ) : status === 'running' ? (
                    <Loader2
                      size={14}
                      aria-label={labels.running}
                      className="mt-0.5 shrink-0 animate-spin text-accent motion-reduce:animate-none"
                    />
                  ) : status === 'failed' ? (
                    <X
                      size={14}
                      aria-label={labels.failed}
                      className="mt-0.5 shrink-0 text-danger"
                    />
                  ) : status === 'skipped' ? (
                    <Minus
                      size={14}
                      aria-label={labels.skipped}
                      className="mt-0.5 shrink-0 text-text-500"
                    />
                  ) : (
                    <Circle
                      size={14}
                      aria-label={labels.pending}
                      className="mt-0.5 shrink-0 text-text-500"
                      strokeWidth={1.5}
                    />
                  )}
                  <span
                    title={step.description}
                    className={
                      'min-w-0 truncate ' +
                      (status === 'done' || status === 'skipped'
                        ? 'text-text-500'
                        : 'text-text-200')
                    }
                  >
                    {step.description}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </section>
  );
}
