import { cronRunView, type CronActivityStatus } from '../../../shared/lib/cronRunStatus';
import { formatBotUserError } from '../model/botErrorFormatting';
import { Clock3 } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import type { BotShellController } from '../hooks/useBotShell';
import { botDisplayTime } from '../model/botDisplayTime';
import { botStrings } from '../model/strings';
import type { BotLanguage, BotRoutineSummary } from '../model/types';
import './bot-routines.css';

export function BotRoutineRow({
  routine,
  language,
  onInspect,
  onToggle,
  recoveryActions,
}: {
  routine: BotRoutineSummary;
  language: BotLanguage;
  onInspect?: () => void;
  onToggle?: BotShellController['toggleRoutine'];
  recoveryActions?: ReactNode;
}) {
  const t = botStrings(language);
  const zh = language === 'zh';
  const toggleLock = useRef(false);
  const [toggling, setToggling] = useState(false);
  const [toggleFailed, setToggleFailed] = useState(false);
  const run = cronRunView(
    {
      enabled: routine.enabled,
      state: routine.state,
      lastRunAt: routine.updatedAt,
      lastStatus: routine.lastStatus,
      lastError: routine.lastError,
      lastDeliveryError: routine.lastDeliveryError,
      nextRunAt: routine.nextRunAt,
      deliver: routine.deliver,
    },
    language
  );
  const statusLabels: Record<CronActivityStatus, string> = {
    running: t.running,
    paused: t.paused,
    delivery_failed: zh ? '投递失败' : 'Delivery failed',
    failed: zh ? '异常' : 'Error',
    unknown: zh ? '状态不明' : 'Status unknown',
    generated: zh ? '本次已生成' : 'Generated this run',
    monitoring: zh ? '等待运行' : 'Waiting to run',
  };
  const lastTime = botDisplayTime(routine.updatedAt, language);
  const title = (
    <>
      <Clock3 size={15} aria-hidden="true" />
      <span>{routine.name}</span>
    </>
  );
  const toggle = async () => {
    if (toggleLock.current || !onToggle) return;
    toggleLock.current = true;
    setToggling(true);
    setToggleFailed(false);
    try {
      const success = await onToggle(routine.id, !routine.enabled);
      setToggleFailed(!success);
    } catch {
      setToggleFailed(true);
    } finally {
      toggleLock.current = false;
      setToggling(false);
    }
  };
  return (
    <div className="bot-info-card" data-routine-lifecycle-row>
      <div className="bot-info-card-title">
        {onInspect ? (
          <button
            type="button"
            className="bot-routine-title"
            aria-haspopup="dialog"
            onClick={onInspect}
          >
            {title}
          </button>
        ) : (
          <span className="bot-routine-title">{title}</span>
        )}
        {typeof routine.enabled === 'boolean' && onToggle && (
          <button
            type="button"
            role="switch"
            aria-label={routine.name}
            aria-checked={routine.enabled}
            disabled={toggling}
            className="bot-routine-switch"
            onClick={toggle}
          >
            <span aria-hidden="true" />
          </button>
        )}
      </div>
      {routine.detail && <p className="bot-info-detail">{routine.detail}</p>}
      <p
        className="bot-routine-status"
        data-routine-state={
          run.activityStatus === 'failed'
            ? 'error'
            : run.activityStatus === 'monitoring'
              ? 'active'
              : run.activityStatus
        }
      >
        {statusLabels[run.activityStatus]}
      </p>
      <p className="bot-info-detail" data-routine-run-summary>
        {run.runLabel}
        {run.deliveryLabel ? ` · ${run.deliveryLabel}` : ''}
        {lastTime ? ` · ${zh ? '上次：' : 'Last:'} ${lastTime}` : ''}
      </p>
      {run.nextLabel && (
        <p className="bot-info-detail" data-routine-next-plan>
          {run.nextLabel}
        </p>
      )}
      {run.errorText && (
        <p className="bot-info-detail bot-routine-error" data-routine-delivery-error>
          {run.kind === 'delivery_failed' ? (zh ? '投递失败：' : 'Delivery failed: ') : ''}
          {formatBotUserError(run.errorText, language)}
        </p>
      )}
      {recoveryActions}
      {toggleFailed && (
        <p className="bot-info-detail bot-routine-error" role="alert">
          {zh ? '状态更新失败，请重试。' : 'Could not change the routine status. Try again.'}
        </p>
      )}
    </div>
  );
}
