import type {
  BotTaskEvent,
  BotTaskEventType,
} from '../../../../electron/modules/bot-task-ledger/types';

const EVENT_LABELS: Record<BotTaskEventType, string> = {
  'task.created': '任务创建',
  'task.session_bound': '绑定会话',
  'task.transitioned': '状态变更',
  'task.checkpoint': '检查点',
  'task.steered': '软纠偏',
  'task.usage': '用量更新',
  'task.approval_requested': '请求审批',
  'task.approval_resolved': '审批结果',
  'task.retry_scheduled': '退避重试',
  'task.guardrail': '护栏触发',
  'task.recovered': '重启恢复',
  'task.delivered': '结果交付',
  'task.oracle_checked': '验真状态更新',
  'task.acknowledged': '已签收',
};

const STATUS_LABELS: Record<string, string> = {
  queued: '排队中',
  running: '运行中',
  awaiting_approval: '待审批',
  paused: '已暂停',
  retrying: '重试中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

const DECISION_LABELS: Record<string, string> = {
  approved: '已批准',
  rejected: '已拒绝',
};

function detail(event: BotTaskEvent): string {
  const data = event.data ?? {};
  const pick = (key: string) => (typeof data[key] === 'string' ? (data[key] as string) : '');
  const nested = (key: string, field: string) => {
    const value = data[key];
    if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
    const text = (value as Record<string, unknown>)[field];
    return typeof text === 'string' ? text : '';
  };
  switch (event.type) {
    case 'task.transitioned':
      return [
        `${STATUS_LABELS[event.fromStatus ?? ''] ?? event.fromStatus ?? '-'} → ${STATUS_LABELS[event.status] ?? event.status}`,
        pick('reason'),
      ]
        .filter(Boolean)
        .join(' · ');
    case 'task.checkpoint':
      return nested('checkpoint', 'summary') || pick('summary');
    case 'task.steered':
      return pick('text') || pick('reason') || pick('summary');
    case 'task.approval_requested':
      return (
        nested('approval', 'summary') ||
        nested('approval', 'operation') ||
        pick('summary') ||
        pick('operation')
      );
    case 'task.approval_resolved':
      return [DECISION_LABELS[pick('decision')] ?? pick('decision'), pick('note')]
        .filter(Boolean)
        .join(' · ');
    case 'task.retry_scheduled':
      return pick('reason') || pick('message');
    case 'task.delivered':
      return pick('summary');
    default:
      return pick('reason') || pick('summary');
  }
}

export interface BotTaskTimelineProps {
  events: BotTaskEvent[];
  /** `desc` (default) shows the newest event first. */
  order?: 'asc' | 'desc';
  loading?: boolean;
}

export function BotTaskTimeline({ events, order = 'desc', loading }: BotTaskTimelineProps) {
  if (loading) return <p className="bot-task-muted">正在加载轨迹…</p>;
  if (!events.length) return <p className="bot-task-muted">暂无轨迹记录</p>;
  const sorted = [...events].sort((a, b) => (order === 'asc' ? a.seq - b.seq : b.seq - a.seq));
  return (
    <ol className="bot-task-timeline" aria-label="任务轨迹">
      {sorted.map((event) => (
        <li key={event.seq} className="bot-task-timeline-item" data-event-type={event.type}>
          <span className="bot-task-timeline-dot" aria-hidden="true" />
          <div>
            <div className="bot-task-timeline-head">
              <strong>{EVENT_LABELS[event.type] ?? event.type}</strong>
              <time dateTime={new Date(event.at).toISOString()}>
                {new Date(event.at).toLocaleString()}
              </time>
            </div>
            {detail(event) && <p className="bot-task-timeline-detail">{detail(event)}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}
