import { createElement } from 'react';
import { AlertCircle, CheckCircle2, Circle, Loader2, XCircle } from 'lucide-react';
import type { AgentRunEvent, RunState, RunStep } from '../../entities/run';
import { runStepSummary, runStepTitle } from '../../entities/run';
import { formatTime as formatTimeShared } from '../../shared/utils';

export type ProgressItem = {
  id: string;
  title: string;
  summary?: string;
  status: RunStep['status'] | AgentRunEvent['status'];
  timestamp?: Date;
};

export type ProgressCopy = Record<'zh' | 'en', Record<string, string>>;

export const copy = {
  zh: {
    changes: '变更',
    close: '关闭',
    complete: '已完成',
    current: '当前步骤',
    fullActivity: '完整动态',
    idle: '暂无运行进度',
    idleDesc: '开始任务后，这里会即时显示关键步骤。',
    live: '实时',
    recent: '最近动态',
    running: '正在执行',
    terminal: '终端',
    tool: '工具',
    trouble: '需要处理',
  },
  en: {
    changes: 'Changes',
    close: 'Close',
    complete: 'Complete',
    current: 'Current step',
    fullActivity: 'Full activity',
    idle: 'No active progress',
    idleDesc: 'When a task starts, key steps will appear here live.',
    live: 'Live',
    recent: 'Recent activity',
    running: 'Running',
    terminal: 'Terminal',
    tool: 'Tool',
    trouble: 'Needs attention',
  },
} satisfies ProgressCopy;

export function statusTone(
  status: RunStep['status'] | RunState['status'] | AgentRunEvent['status']
): string {
  if (status === 'running') return 'border-warning/30 bg-warning/10 text-warning';
  if (status === 'error') return 'border-danger/30 bg-danger/10 text-danger';
  if (status === 'complete') return 'border-success/30 bg-success/10 text-success';
  return 'border-border-subtle bg-control text-text-500';
}

export function statusDot(
  status: RunStep['status'] | RunState['status'] | AgentRunEvent['status']
): string {
  if (status === 'running') return 'bg-warning animate-pulse ring-1 ring-warning/20';
  if (status === 'error') return 'bg-danger ring-1 ring-danger/20';
  if (status === 'complete') return 'bg-success ring-1 ring-success/20';
  return 'bg-text-500';
}

export function statusIcon(
  status: RunStep['status'] | RunState['status'] | AgentRunEvent['status']
) {
  if (status === 'running') {
    return createElement(Loader2, { size: 14, className: 'animate-spin' });
  }
  if (status === 'error') return createElement(XCircle, { size: 14 });
  if (status === 'complete') return createElement(CheckCircle2, { size: 14 });
  if (status === 'pending') return createElement(AlertCircle, { size: 14 });
  return createElement(Circle, { size: 14 });
}

export function statusLabel(status: RunState['status'], t: Record<string, string>): string {
  if (status === 'running') return t.running;
  if (status === 'error') return t.trouble;
  if (status === 'complete') return t.complete;
  return t.idle;
}

// 薄包装（战役 B 收敛）：保留本地 '' 兜底契约（undefined/null → 空串，progress-inspector 测试锚定）；
// 格式逻辑归共享实现，zh-CN 默认渲染与原手写 24h 补零 HH:MM 逐字节一致。
export function formatTime(date?: Date): string {
  if (!date) return '';
  return formatTimeShared(date);
}

export function compactSummary(value?: string): string {
  if (!value) return '';
  return value.replace(/\s+/g, ' ').trim();
}

export function getStepTime(step: RunStep): Date | undefined {
  return step.updatedAt ?? step.endedAt ?? step.startedAt;
}

export function buildProgressItems(
  runState: RunState,
  runEvents: AgentRunEvent[],
  language: 'zh' | 'en'
): ProgressItem[] {
  return [
    ...runState.steps.map((step) => ({
      id: `step:${step.id}`,
      title: runStepTitle(step, language),
      summary: runStepSummary(step, language) || step.detail,
      status: step.status,
      timestamp: getStepTime(step),
    })),
    ...runEvents.map((event) => ({
      id: `event:${event.id}`,
      title: event.title,
      summary: event.summary || event.error || event.detail,
      status: event.status,
      timestamp: event.timestamp,
    })),
  ]
    .sort((a, b) => (b.timestamp?.getTime() ?? 0) - (a.timestamp?.getTime() ?? 0))
    .slice(0, 5);
}

export function resolveCurrentStep(runState: RunState) {
  return (
    runState.currentStep ??
    runState.steps.find((step) => step.status === 'running') ??
    runState.steps.at(-1)
  );
}
