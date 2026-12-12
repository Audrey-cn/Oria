import { formatBotUserError } from '../model/botErrorFormatting';
import { Search } from 'lucide-react';
import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { BotTaskRecord } from '../../../../electron/modules/bot-task-ledger/types';
import type { BotShellController } from '../hooks/useBotShell';
import type { BotTasksController } from '../hooks/useBotTasks';
import {
  botActivityCaption,
  matchesBotActivity,
  projectBotActivityFeed,
  type ActivityFilter,
  type BotActivityItem,
} from '../model/botActivityFeed';
import { botDisplayTime } from '../model/botDisplayTime';
import type { BotCardView, BotLanguage, BotRoutineSummary } from '../model/types';
import { BotRoutineRow } from './BotRoutineRow';
import { BotTaskApprovalCard } from './BotTaskApprovalCard';
import { BotRoutineModal } from './BotRoutineModal';
import { BotDrawerDisclosure } from './BotDrawerDisclosure';
import './bot-recent-activity.css';

const PREVIEW_COUNT = 3;
const NO_TASKS: BotTaskRecord[] = [];

interface SectionProps {
  controller: BotShellController;
  tasksController?: BotTasksController;
  language: BotLanguage;
  onInspectError?: (prompt: string) => Promise<boolean>;
}

function InlineApprovals({
  task,
  controller,
  language,
  cards,
  botName,
}: {
  task: BotTaskRecord;
  controller: BotTasksController;
  language: BotLanguage;
  cards?: readonly Pick<BotCardView, 'sessionId' | 'displayName'>[];
  botName?: string;
}) {
  return (
    <>
      {task.approvals
        .filter((approval) => !approval.decision)
        .map((approval) => (
          <BotTaskApprovalCard
            key={approval.id}
            task={task}
            approval={approval}
            language={language}
            controller={controller}
            cards={cards}
            botName={botName}
          />
        ))}
    </>
  );
}

export function CompactActivityRow({
  title,
  caption,
  time,
  status,
  source,
  language,
  children,
}: {
  title: string;
  caption?: string;
  time?: string | null;
  status: string;
  source?: string;
  language: BotLanguage;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  return (
    <li className="bot-recent-row" data-activity-status={status} data-activity-source={source}>
      <span aria-hidden="true" className="bot-recent-dot" />
      <div className="bot-recent-content">
        <button
          type="button"
          className="bot-recent-summary"
          aria-label={title}
          aria-expanded={open}
          aria-controls={detailId}
          onClick={() => setOpen(!open)}
        >
          <span className="bot-recent-title">{title}</span>
          {(caption || time) && (
            <span className="bot-recent-meta">
              {caption && <span>{caption}</span>}
              {time && <time dateTime={time}>{botDisplayTime(time, language)}</time>}
            </span>
          )}
        </button>
        <div id={detailId} className="bot-recent-expanded" hidden={!open}>
          {open && (
            <>
              <p className="bot-recent-detail">{title}</p>
              {children}
            </>
          )}
        </div>
      </div>
    </li>
  );
}

function ActivityRow({
  item,
  language,
  tasksController,
  cards,
  botName,
}: {
  item: BotActivityItem;
  language: BotLanguage;
  tasksController?: BotTasksController;
  cards?: readonly Pick<BotCardView, 'sessionId' | 'displayName'>[];
  botName?: string;
}) {
  const at = item.timestamp !== null ? new Date(item.timestamp).toISOString() : null;
  const zh = language === 'zh';
  let detailLabel = '';
  if (item.status === 'failed' || item.status === 'delivery_failed')
    detailLabel = zh ? '错误 · ' : 'Error · ';
  else if (item.task?.delivery) detailLabel = zh ? '交付摘要 · ' : 'Delivery · ';
  return (
    <CompactActivityRow
      title={item.title}
      caption={botActivityCaption(item, language)}
      time={at}
      status={item.status}
      source={item.source}
      language={language}
    >
      {item.detail && item.detail !== item.title && (
        <p className="bot-recent-detail">
          {detailLabel}
          {item.status === 'failed' ? formatBotUserError(item.detail, language) : item.detail}
        </p>
      )}
      {item.status === 'awaiting_approval' && item.task && tasksController && (
        <InlineApprovals
          task={item.task}
          controller={tasksController}
          language={language}
          cards={cards}
          botName={botName}
        />
      )}
    </CompactActivityRow>
  );
}

function RoutineRecoveryActions({
  routine,
  language,
  onRetry,
  retryLabel,
  onPause,
  onInspectError,
}: {
  routine: BotRoutineSummary;
  language: BotLanguage;
  onRetry?: () => Promise<boolean>;
  retryLabel?: string;
  onPause?: () => Promise<boolean>;
  onInspectError?: SectionProps['onInspectError'];
}) {
  const zh = language === 'zh';
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const detail =
    formatBotUserError(routine.lastDeliveryError || routine.lastError, language) ||
    (zh ? '无错误详情' : 'No error details');
  const prompt = zh
    ? `请排查定时任务「${routine.name}」最近一次${routine.lastDeliveryError ? '投递' : '执行'}报错：${detail}`
    : `Please inspect the latest ${routine.lastDeliveryError ? 'delivery ' : 'run '}error for routine "${routine.name}": ${detail}`;

  async function recover(action: () => Promise<boolean>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(false);
    try {
      setError(!(await action()));
    } catch {
      setError(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <div className="bot-recent-actions bot-recent-recovery">
        {onRetry && (
          <button type="button" disabled={busy} onClick={() => void recover(onRetry)}>
            {retryLabel || (zh ? '立即重试' : 'Retry now')}
          </button>
        )}
        <button
          type="button"
          disabled={busy || !onInspectError}
          onClick={() => onInspectError && void recover(() => onInspectError(prompt))}
        >
          {zh ? '让 Bot 排查' : 'Ask Bot to inspect'}
        </button>
        {routine.enabled === false ? (
          <span role="status">
            {zh ? '已暂停，不会自动运行' : 'Paused. Automatic runs are off.'}
          </span>
        ) : (
          <button
            type="button"
            disabled={busy || !onPause}
            onClick={() => onPause && void recover(onPause)}
          >
            {zh ? '暂停' : 'Pause'}
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="bot-error">
          {zh ? '操作失败，请重试。' : 'The action failed. Try again.'}
        </p>
      )}
    </>
  );
}

function ActivityFeed({ controller, tasksController, language, onInspectError }: SectionProps) {
  const zh = language === 'zh';
  const heading = zh ? '近期活动' : 'Recent activity';
  const searchLabel = zh ? '搜索活动' : 'Search activity';
  const listId = useId();
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ActivityFilter>('all');
  const { selectedBot, selectedProfile, allCards, info, activeSessionId, taskRecoveries } =
    controller;
  const [routineId, setRoutineId] = useState<string | null>(null);
  const api = window.electronAPI?.oriaCoreRuntime ?? window.electronAPI?.oriaCore;
  const cronApi = typeof api?.triggerHubCronJob === 'function' ? api : window.electronAPI?.oriaCore;
  const toggleRoutine = controller.toggleRoutine;
  const refresh = controller.refreshInfo ?? (() => controller.refresh());
  const tasks = tasksController?.tasks ?? NO_TASKS;
  const items = useMemo(
    () =>
      projectBotActivityFeed(
        { selectedBot, selectedProfile, allCards, info, activeSessionId, taskRecoveries },
        tasks
      ),
    [selectedBot, selectedProfile, allCards, info, activeSessionId, taskRecoveries, tasks]
  );
  const hidden = items.length - PREVIEW_COUNT;
  const awaitingActivity =
    items.length === 0 &&
    (info.loading ||
      tasksController?.loading ||
      (controller.thread?.loading && !controller.thread.loaded));
  const showControls = expanded && hidden > 0;
  const visible = showControls
    ? items.filter((item) => matchesBotActivity(item, filter, query, language))
    : items.slice(0, PREVIEW_COUNT);
  const filters: Array<[ActivityFilter, string]> = [
    ['all', zh ? '全部' : 'All'],
    ['running', zh ? '运行中' : 'Running'],
    ['error', zh ? '异常' : 'Errors'],
  ];
  return (
    <section
      className="bot-info-section bot-recent-activity"
      data-bot-recent-activity
      aria-label={heading}
      aria-busy={awaitingActivity || undefined}
    >
      <h3 className="bot-info-section-title">{heading}</h3>
      {info.errors.routines && (
        <div className="bot-routines-feedback">
          <p role="alert" className="bot-error">
            {info.errors.routines}
          </p>
          <button
            className="bot-routines-link"
            type="button"
            disabled={info.loading}
            onClick={refresh}
          >
            {zh ? '重试' : 'Retry'}
          </button>
        </div>
      )}
      {showControls && (
        <div className="bot-recent-controls">
          <label className="bot-recent-search">
            <Search size={13} aria-hidden="true" />
            <input
              type="search"
              aria-label={searchLabel}
              placeholder={searchLabel}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <div
            className="bot-recent-filters"
            role="group"
            aria-label={zh ? '活动状态' : 'Activity status'}
          >
            {filters.map(([value, label]) => (
              <button
                type="button"
                key={value}
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      <div id={listId}>
        {visible.length ? (
          <ul className="bot-recent-list" aria-label={heading}>
            {visible.map((item) => {
              const routine = item.routine;
              if (!routine) {
                return (
                  <ActivityRow
                    key={item.id}
                    item={item}
                    tasksController={tasksController}
                    language={language}
                    cards={allCards}
                    botName={selectedBot?.displayName}
                  />
                );
              }
              // Prefer the detail modal: it shows the saved delivery target and
              // asks before resuming a paused schedule or running again.
              const canOpenDetail = typeof api?.getHubCronJob === 'function';
              const retry = canOpenDetail
                ? async () => {
                    setRoutineId(routine.id);
                    return true;
                  }
                : routine.enabled === false
                  ? toggleRoutine && (() => toggleRoutine(routine.id, true))
                  : typeof cronApi?.triggerHubCronJob === 'function'
                    ? async () => {
                        await cronApi.triggerHubCronJob({
                          profile: routine.profile,
                          id: routine.id,
                        });
                        await refresh();
                        return true;
                      }
                    : toggleRoutine && (() => toggleRoutine(routine.id, true));
              return (
                <CompactActivityRow
                  key={item.id}
                  title={item.title}
                  caption={botActivityCaption(item, language)}
                  status={item.status}
                  source={item.source}
                  language={language}
                >
                  <BotRoutineRow
                    routine={routine}
                    language={language}
                    onToggle={
                      item.status !== 'failed' && item.status !== 'delivery_failed'
                        ? toggleRoutine
                        : undefined
                    }
                    recoveryActions={
                      (item.status === 'failed' || item.status === 'delivery_failed') && (
                        <RoutineRecoveryActions
                          routine={routine}
                          language={language}
                          onRetry={retry}
                          retryLabel={
                            canOpenDetail
                              ? zh
                                ? '查看并运行'
                                : 'Review and run'
                              : routine.enabled === false
                                ? zh
                                  ? '恢复定时'
                                  : 'Resume schedule'
                                : undefined
                          }
                          onPause={toggleRoutine && (() => toggleRoutine(routine.id, false))}
                          onInspectError={onInspectError}
                        />
                      )
                    }
                    onInspect={
                      typeof api?.getHubCronJob === 'function'
                        ? () => setRoutineId(routine.id)
                        : undefined
                    }
                  />
                </CompactActivityRow>
              );
            })}
          </ul>
        ) : awaitingActivity ? null : (
          <p className="bot-info-detail">
            {items.length
              ? zh
                ? '没有匹配的活动'
                : 'No matching activity'
              : zh
                ? '暂无近期活动'
                : 'No recent activity'}
          </p>
        )}
      </div>
      {hidden > 0 && (
        <BotDrawerDisclosure
          expanded={showControls}
          controls={listId}
          language={language}
          moreLabel={`${zh ? '显示更多' : 'Show more'} (${hidden})`}
          onToggle={() => {
            setExpanded(!showControls);
            setQuery('');
            setFilter('all');
          }}
        />
      )}
      {routineId !== null && selectedBot && (
        <BotRoutineModal
          key={routineId}
          routineId={routineId}
          profile={selectedBot.profile}
          language={language}
          onClose={() => setRoutineId(null)}
          onChanged={refresh}
        />
      )}
    </section>
  );
}

export function BotRecentActivitySection(props: SectionProps) {
  const { selectedBot, activeSessionId } = props.controller;
  return <ActivityFeed key={JSON.stringify([selectedBot?.id, activeSessionId])} {...props} />;
}
