import { Plus, X, Bell, FileCog, CircleDot } from 'lucide-react';
import type { AutomationTrigger } from '../model/types';

type TriggerKind = AutomationTrigger['kind'];
type InboxStatus = 'todo' | 'in-progress' | 'needs-review' | 'done';

interface AutomationTriggersEditorProps {
  triggers: AutomationTrigger[];
  onChange: (triggers: AutomationTrigger[]) => void;
  language: string;
}

const copy = {
  zh: {
    label: '事件触发',
    hint: '满足条件时自动运行（与定时计划叠加）。',
    add: '添加触发条件',
    none: '暂无事件触发',
    remove: '移除',
    kinds: {
      'inbox-status': '收件箱状态',
      'file-change': '文件变更',
      'session-end': '会话结束',
    } as Record<TriggerKind, string>,
    statusLabel: '进入状态',
    statuses: {
      todo: '待办',
      'in-progress': '进行中',
      'needs-review': '待审查',
      done: '已完成',
    } as Record<InboxStatus, string>,
    pathLabel: '监听路径',
    pathPlaceholder: '~/项目/src',
    sessionLabel: '会话 ID（留空=任意）',
    sessionPlaceholder: '可选',
  },
  en: {
    label: 'Event triggers',
    hint: 'Run automatically when the condition is met (in addition to any schedule).',
    add: 'Add trigger',
    none: 'No event triggers',
    remove: 'Remove',
    kinds: {
      'inbox-status': 'Inbox status',
      'file-change': 'File change',
      'session-end': 'Session end',
    } as Record<TriggerKind, string>,
    statusLabel: 'Enters status',
    statuses: {
      todo: 'To do',
      'in-progress': 'In progress',
      'needs-review': 'Needs review',
      done: 'Done',
    } as Record<InboxStatus, string>,
    pathLabel: 'Watch path',
    pathPlaceholder: '~/project/src',
    sessionLabel: 'Session id (blank = any)',
    sessionPlaceholder: 'optional',
  },
} as const;

const KIND_ICON: Record<TriggerKind, typeof Bell> = {
  'inbox-status': Bell,
  'file-change': FileCog,
  'session-end': CircleDot,
};

const INBOX_STATUSES: InboxStatus[] = ['todo', 'in-progress', 'needs-review', 'done'];

function defaultTrigger(kind: TriggerKind): AutomationTrigger {
  switch (kind) {
    case 'inbox-status':
      return { kind, status: 'needs-review' };
    case 'file-change':
      return { kind, path: '' };
    case 'session-end':
      return { kind };
  }
}

const fieldClass =
  'h-8 w-full rounded-md border border-border-subtle bg-bg-100 px-2 text-base text-text-100 outline-none transition-colors placeholder:text-text-500 focus:border-border-strong';

export function AutomationTriggersEditor({
  triggers,
  onChange,
  language,
}: AutomationTriggersEditorProps) {
  const t = copy[language?.toLowerCase().startsWith('zh') ? 'zh' : 'en'];

  const update = (index: number, next: AutomationTrigger) => {
    onChange(triggers.map((trigger, i) => (i === index ? next : trigger)));
  };
  const remove = (index: number) => {
    onChange(triggers.filter((_, i) => i !== index));
  };
  const add = (kind: TriggerKind) => {
    onChange([...triggers, defaultTrigger(kind)]);
  };

  return (
    <div data-automation-triggers className="mt-4 flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <span className="text-base font-medium text-text-200">{t.label}</span>
        <span className="text-sm leading-4 text-text-500">{t.hint}</span>
      </div>

      {triggers.length === 0 ? (
        <p className="text-sm text-text-500">{t.none}</p>
      ) : (
        <div className="flex flex-col gap-2">
          {triggers.map((trigger, index) => {
            const Icon = KIND_ICON[trigger.kind];
            return (
              <div
                key={index}
                data-automation-trigger={trigger.kind}
                className="rounded-lg border border-border-subtle bg-bg-100 p-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-base font-medium text-text-100">
                    <Icon size={13} className="text-text-400" />
                    {t.kinds[trigger.kind]}
                  </span>
                  <button
                    type="button"
                    aria-label={t.remove}
                    onClick={() => remove(index)}
                    className="flex h-6 w-6 items-center justify-center rounded-md text-text-500 transition-colors hover:bg-control-hover hover:text-text-100"
                  >
                    <X size={13} />
                  </button>
                </div>

                <div className="mt-2">
                  {trigger.kind === 'inbox-status' && (
                    <label className="flex flex-col gap-1">
                      <span className="text-sm text-text-500">{t.statusLabel}</span>
                      <select
                        value={trigger.status}
                        onChange={(e) =>
                          update(index, { ...trigger, status: e.target.value as InboxStatus })
                        }
                        className={fieldClass}
                      >
                        {INBOX_STATUSES.map((status) => (
                          <option key={status} value={status}>
                            {t.statuses[status]}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {trigger.kind === 'file-change' && (
                    <label className="flex flex-col gap-1">
                      <span className="text-sm text-text-500">{t.pathLabel}</span>
                      <input
                        value={trigger.path}
                        onChange={(e) => update(index, { ...trigger, path: e.target.value })}
                        placeholder={t.pathPlaceholder}
                        className={fieldClass}
                      />
                    </label>
                  )}
                  {trigger.kind === 'session-end' && (
                    <label className="flex flex-col gap-1">
                      <span className="text-sm text-text-500">{t.sessionLabel}</span>
                      <input
                        value={trigger.sessionId ?? ''}
                        onChange={(e) =>
                          update(index, { ...trigger, sessionId: e.target.value || undefined })
                        }
                        placeholder={t.sessionPlaceholder}
                        className={fieldClass}
                      />
                    </label>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        {(Object.keys(t.kinds) as TriggerKind[]).map((kind) => {
          const Icon = KIND_ICON[kind];
          return (
            <button
              key={kind}
              type="button"
              data-automation-trigger-add={kind}
              onClick={() => add(kind)}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border-subtle bg-bg-100 px-2 text-sm font-medium text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
            >
              <Plus size={12} />
              <Icon size={12} className="text-text-400" />
              {t.kinds[kind]}
            </button>
          );
        })}
      </div>
    </div>
  );
}
