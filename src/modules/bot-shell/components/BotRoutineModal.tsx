import { CronRedelivery } from '../../../shared/ui/CronRedelivery';
import { cronRunAction, cronRunView } from '../../../shared/lib/cronRunStatus';
import {
  cronDeliverSource,
  cronDeliveryDirty,
  cronScheduleCopy,
  defaultCronScheduleDraft,
  validSchedule,
  resolveCronDeliver,
  resolveCronScheduleDraft,
  useCronDeliveryTargets,
  type CronDeliveryTargetLike,
} from '../../../shared/lib/cronScheduleDraft';
import { CronDeliverySelect, CronSchedulePicker } from '../../../shared/ui';
import { formatBotUserError } from '../model/botErrorFormatting';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { BotLanguage } from '../model/types';
import { botStrings } from '../model/strings';
import { BotGlassModal } from './BotGlassModal';

type Routine = Awaited<ReturnType<Window['electronAPI']['oriaCore']['getHubCronJob']>>;
type DeliveryTargets = CronDeliveryTargetLike[];

/** Prefill for a brand-new routine only; loaded routines and user edits always win. */
export interface BotRoutineCreateDefaults {
  name?: string;
  /** The routine's execution prompt — never a chat message asking to create one. */
  prompt?: string;
  /** Five-field cron expression. */
  schedule?: string;
  /** Delivery target id; 'local' (or omitted) keeps results local-only. */
  deliver?: string;
}

interface ModalProps {
  routineId: string | null;
  profile: string | null;
  language: BotLanguage;
  onClose: () => void;
  onChanged: () => void;
  defaults?: BotRoutineCreateDefaults;
}

export function BotRoutineModal({
  routineId,
  profile,
  language,
  onClose,
  onChanged,
  defaults,
}: ModalProps) {
  const api = window.electronAPI?.oriaCoreRuntime ?? window.electronAPI?.oriaCore;
  const zh = language === 'zh';
  const [detail, setDetail] = useState<Routine | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (routineId === null) return;
    let cancelled = false;
    void (async () => {
      try {
        const job = await api.getHubCronJob({ profile, name: routineId });
        if (job.id !== routineId) throw new Error();
        if (!cancelled) setDetail(job);
      } catch {
        if (!cancelled) setReadFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, profile, routineId, attempt]);

  const title =
    routineId === null
      ? zh
        ? '新建例行任务'
        : 'New routine'
      : zh
        ? '例行任务详情'
        : 'Routine details';

  return (
    <BotGlassModal title={title} onClose={onClose} busy={busy}>
      {routineId === null || detail ? (
        <RoutineForm
          job={detail}
          profile={profile}
          language={language}
          defaults={defaults}
          busy={busy}
          setBusy={setBusy}
          onChanged={onChanged}
          onClose={onClose}
          onReload={() => {
            setReadFailed(false);
            setAttempt((value) => value + 1);
          }}
        />
      ) : readFailed ? (
        <div className="bot-modal-form">
          <p role="alert" className="bot-modal-error">
            {zh ? '无法加载例行任务。' : 'Could not load the routine.'}
          </p>
          <div className="bot-modal-actions">
            <button
              type="button"
              className="bot-modal-button"
              onClick={() => {
                setReadFailed(false);
                setAttempt((value) => value + 1);
              }}
            >
              {botStrings(language).retry}
            </button>
          </div>
        </div>
      ) : (
        <p role="status" className="bot-modal-intro">
          {botStrings(language).loading}
        </p>
      )}
    </BotGlassModal>
  );
}

function RoutineForm({
  defaults,
  job,
  profile,
  language,
  onChanged,
  onClose,
  onReload,
  busy,
  setBusy,
}: Omit<ModalProps, 'routineId'> & {
  job: Routine | null;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onReload: () => void;
}) {
  const api = window.electronAPI?.oriaCoreRuntime ?? window.electronAPI?.oriaCore;
  const zh = language === 'zh';
  const t = botStrings(language);
  const formId = useId();
  const lock = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [ran, setRan] = useState<'run' | 'resumed' | 'once-paused' | null>(null);
  const [confirmRun, setConfirmRun] = useState<'run' | 'once-paused' | false>(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const originalSchedule = (
    job?.schedule?.expr ||
    job?.scheduleDisplay ||
    job?.schedule?.display ||
    ''
  ).trim();
  const [name, setName] = useState(job?.name ?? defaults?.name ?? '');
  // Saved routines always win over defaults; defaults only seed a brand-new routine.
  const [prompt, setPrompt] = useState(job?.prompt ?? defaults?.prompt ?? '');
  // New routines start at every Monday 08:15 unless a caller seeds another schedule;
  // the picker resolves the default to `15 8 * * 1`.
  const [scheduleDraft, setScheduleDraft] = useState(() =>
    job && !originalSchedule
      ? { ...defaultCronScheduleDraft(''), mode: 'custom' as const, custom: '' }
      : defaultCronScheduleDraft(originalSchedule || (!job ? (defaults?.schedule ?? '') : ''))
  );
  const schedule = resolveCronScheduleDraft(scheduleDraft, 1);
  const scheduleInvalid = (!job || schedule !== originalSchedule) && !validSchedule(schedule);
  const originalDeliver = job?.deliver ?? '';
  const [deliver, setDeliver] = useState(
    job ? originalDeliver : (defaults?.deliver ?? originalDeliver)
  );
  const getCronDeliveryTargets = api?.getCronDeliveryTargets;
  // List actual targets for both new and saved routines so an old value can be recognizably kept.
  const loadDelivery = useCallback(
    () => getCronDeliveryTargets({ profile }),
    [getCronDeliveryTargets, profile]
  );
  const delivery = useCronDeliveryTargets(
    typeof getCronDeliveryTargets === 'function' ? loadDelivery : undefined,
    true
  );
  const deliveryTargets = delivery.targets as DeliveryTargets | null;
  const trimmedName = name.trim();
  const trimmedPrompt = prompt.trim();
  const canEdit = job ? !!api?.updateHubCronJob : !!api?.createHubCronJob;
  // Leave untouched fields out of updates. Resubmitting an unchanged schedule can reset its next run,
  // and an unlisted old delivery value is never replaced by the loaded target list.
  const updates = {
    ...(trimmedName && trimmedName !== (job?.name?.trim() ?? '') ? { name: trimmedName } : {}),
    ...(trimmedPrompt !== (job?.prompt?.trim() ?? '') ? { prompt: trimmedPrompt } : {}),
    ...(schedule !== originalSchedule ? { schedule } : {}),
    ...(cronDeliveryDirty(originalDeliver, deliver, deliveryTargets) ? { deliver } : {}),
  };
  const canSave =
    canEdit &&
    (trimmedPrompt || (job && !job.prompt?.trim())) &&
    (!job?.name || trimmedName) &&
    !scheduleInvalid &&
    (!job || Object.keys(updates).length > 0);
  // An untouched loaded routine is safe to run. Any edited name/prompt/schedule/delivery
  // must be saved (or abandoned) first so the run cannot silently use new values.
  const dirty =
    !!job &&
    (trimmedName !== (job.name?.trim() ?? '') ||
      trimmedPrompt !== (job.prompt?.trim() ?? '') ||
      schedule !== originalSchedule ||
      cronDeliveryDirty(originalDeliver, deliver, deliveryTargets));
  const runAction = cronRunAction({ enabled: job?.enabled }, dirty, language);
  // Only a paused job can be run once while staying paused; never fall back to trigger (which resumes).
  const canRunOncePaused =
    !!job &&
    job.enabled === false &&
    job.canRunOncePaused === true &&
    typeof api?.runOncePausedHubCronJob === 'function';
  const pausedRunConsequence = zh
    ? '按已存任务和目标运行一次。不会恢复排程，任务保持暂停。'
    : 'Runs once now with the saved prompt and delivery. The schedule is not resumed; this routine stays paused.';
  const view = job
    ? cronRunView(
        {
          enabled: job.enabled,
          state: job.state,
          lastRunAt: job.lastRunAt,
          lastStatus: job.lastStatus,
          lastError: job.lastError,
          lastDeliveryError: job.lastDeliveryError,
          nextRunAt: job.nextRunAt,
          deliver: job.deliver,
        },
        language
      )
    : null;
  const savedDeliverySource = job
    ? cronDeliverSource(job.deliver, deliveryTargets)
    : 'local-default';
  const savedDeliveryText =
    !job?.deliver || job.deliver === 'local'
      ? cronScheduleCopy.deliverySourceDefault[language]
      : savedDeliverySource === 'runtime'
        ? `${cronScheduleCopy.deliverySourceRuntime[language]}: ${
            deliveryTargets?.find((target) => target.id === job.deliver)?.name || job.deliver
          }`
        : `${cronScheduleCopy.deliverySourceUnknown[language]}: ${job.deliver}`;
  const draftDelivery = resolveCronDeliver(deliver, deliveryTargets);
  const draftDeliveryChanged = cronDeliveryDirty(originalDeliver, deliver, deliveryTargets);

  const mutate = async (action: 'save' | 'run' | 'run-once-paused' | 'delete') => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    setRan(null);
    setConfirmRun(false);
    try {
      if (action === 'save' && !job) {
        await api.createHubCronJob({
          profile,
          payload: {
            ...(trimmedName ? { name: trimmedName } : {}),
            prompt: trimmedPrompt,
            schedule,
            ...(draftDelivery ? { deliver: draftDelivery } : {}),
          },
        });
      } else if (action === 'save' && job) {
        await api.updateHubCronJob({ profile, id: job.id, updates });
      } else if (action === 'run' && job) {
        await api.triggerHubCronJob({ profile, id: job.id });
      } else if (action === 'run-once-paused' && job) {
        if (!canRunOncePaused) throw new Error('Run-once-paused is unavailable');
        await api.runOncePausedHubCronJob({ profile, id: job.id });
      } else if (action === 'delete' && job) {
        const result = await api.deleteHubCronJob({ profile, id: job.id });
        if (!result.ok) throw new Error();
      }
    } catch {
      const failures = {
        save: zh ? '例行任务保存失败，请重试。' : 'Could not save the routine. Try again.',
        run: zh ? '未能请求立即运行，请重试。' : 'Could not request a run. Try again.',
        'run-once-paused': zh
          ? '未能按已存任务运行一次，排程未恢复，请重试。'
          : 'Could not run once from the saved routine; the schedule was not resumed. Try again.',
        delete: zh ? '例行任务删除失败，请重试。' : 'Could not delete the routine. Try again.',
      };
      setError(failures[action]);
      return;
    } finally {
      lock.current = false;
      setBusy(false);
    }

    if (action === 'run-once-paused') {
      setRan('once-paused');
      onReload();
    } else if (action === 'run') {
      setRan(job?.enabled === false ? 'resumed' : 'run');
      onReload();
    } else onClose();
    onChanged();
  };

  const requestRun = (kind: 'run' | 'once-paused') => {
    if (!job) return;
    if (runAction.blocked) {
      setError(runAction.consequence);
      setRan(null);
      return;
    }
    setError(null);
    setRan(null);
    setConfirmRun(kind);
  };

  return (
    <form
      className="bot-modal-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave && !confirmDelete && !confirmRun) void mutate('save');
      }}
    >
      <fieldset className="bot-modal-fields" disabled={busy || confirmDelete}>
        <div className="bot-modal-field">
          <label htmlFor={formId + '-name'}>{zh ? '名称' : 'Name'}</label>
          <input
            id={formId + '-name'}
            className="bot-modal-input"
            value={name}
            readOnly={!canEdit}
            maxLength={512}
            required={!!job?.name}
            data-modal-autofocus
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="bot-modal-field">
          <label htmlFor={formId + '-prompt'}>{zh ? '提示词' : 'Prompt'}</label>
          <textarea
            id={formId + '-prompt'}
            className="bot-modal-input bot-modal-textarea"
            value={prompt}
            readOnly={!canEdit}
            maxLength={1_000_000}
            required={!job || !!job.prompt?.trim()}
            onChange={(event) => setPrompt(event.target.value)}
          />
        </div>
        <div className="bot-modal-field">
          <span id={formId + '-schedule'} className="bot-modal-label">
            {cronScheduleCopy.schedule[language]}
          </span>
          <CronSchedulePicker
            value={1}
            schedule={scheduleDraft}
            language={language}
            original={originalSchedule}
            invalid={scheduleInvalid}
            disabled={!canEdit}
            onChange={setScheduleDraft}
            fieldClassName="bot-modal-input"
            buttonClassName="bot-create-preset"
          />
        </div>
        <div className="bot-modal-field">
          <span id={formId + '-deliver'} className="bot-modal-label">
            {cronScheduleCopy.delivery[language]}
          </span>
          <CronDeliverySelect
            value={deliver}
            targets={deliveryTargets}
            language={language}
            loading={delivery.loading}
            failed={delivery.failed}
            onRetry={delivery.retry}
            disabled={!canEdit}
            className="bot-modal-input"
            onChange={setDeliver}
          />
        </div>
      </fieldset>
      {job && view && (
        <div className="bot-modal-intro" data-bot-routine-status>
          <p role="status">
            {view.runLabel}
            {view.deliveryLabel ? ` · ${view.deliveryLabel}` : ''}
          </p>
          {view.errorText && (
            <p className="bot-modal-error" role="alert">
              {view.kind === 'delivery_failed' && (zh ? '投递失败：' : 'Delivery failed: ')}
              {formatBotUserError(view.errorText, language)}
            </p>
          )}
          {view.nextLabel && <p>{view.nextLabel}</p>}
          <p data-bot-routine-saved-delivery>
            {zh ? '已保存的投递：' : 'Saved delivery: '}
            {savedDeliveryText}
          </p>
        </div>
      )}
      {error && (
        <p className="bot-modal-error" role="alert">
          {error}
        </p>
      )}
      {dirty && (
        <p className="bot-modal-intro" data-bot-routine-dirty-run-hint>
          {zh
            ? '有未保存的修改。请先保存或撤销，之后才能运行。'
            : 'There are unsaved changes. Save or discard them before running.'}
        </p>
      )}
      {ran && (
        <p className="bot-modal-intro" role="status">
          {ran === 'once-paused'
            ? zh
              ? '已按已存任务请求运行一次，排程未恢复，任务保持暂停。'
              : 'A run has been requested from the saved routine; the schedule was not resumed and it stays paused.'
            : ran === 'resumed'
              ? zh
                ? '已恢复定时并请求立即运行。'
                : 'Schedule resumed; a run has been requested.'
              : zh
                ? '已请求立即运行，定时计划不变。'
                : 'Run requested; the schedule is unchanged.'}
        </p>
      )}
      {job?.redelivery && (
        <CronRedelivery
          key={JSON.stringify([profile, job.id, job.redelivery.executionId])}
          language={language}
          profile={profile}
          jobId={job.id}
          deliveryName={savedDeliveryText}
          redelivery={job.redelivery}
          disabled={busy || dirty || !!confirmRun || confirmDelete}
          onRefresh={onReload}
        />
      )}
      {confirmRun && job ? (
        <div className="bot-modal-intro" data-bot-routine-run-confirm>
          <p>{confirmRun === 'once-paused' ? pausedRunConsequence : runAction.consequence}</p>
          <p data-bot-routine-run-delivery>
            {zh ? '本次使用的投递：' : 'Delivery used for this run: '}
            {savedDeliveryText}
            {draftDeliveryChanged
              ? zh
                ? '（有未保存的投递修改）'
                : ' (has unsaved delivery changes)'
              : ''}
          </p>
          <div className="bot-modal-actions">
            <button
              type="button"
              className="bot-modal-button"
              disabled={busy}
              onClick={() => {
                setConfirmRun(false);
                setError(null);
              }}
            >
              {t.cancel}
            </button>
            <button
              type="button"
              className="bot-modal-button bot-modal-button--primary"
              disabled={busy || dirty || draftDeliveryChanged}
              title={draftDeliveryChanged ? runAction.consequence : undefined}
              data-bot-routine-run-confirm-action
              onClick={() => void mutate(confirmRun === 'once-paused' ? 'run-once-paused' : 'run')}
            >
              {confirmRun === 'once-paused'
                ? zh
                  ? '运行一次（保持暂停）'
                  : 'Run once, keep paused'
                : runAction.confirmLabel}
            </button>
          </div>
        </div>
      ) : confirmDelete ? (
        <>
          <p className="bot-modal-intro">{zh ? '删除这个例行任务？' : 'Delete this routine?'}</p>
          <div className="bot-modal-actions">
            <button
              type="button"
              className="bot-modal-button"
              disabled={busy}
              onClick={() => {
                setConfirmDelete(false);
                setError(null);
              }}
            >
              {t.cancel}
            </button>
            <button
              type="button"
              className="bot-modal-button bot-routine-danger"
              disabled={busy}
              onClick={() => void mutate('delete')}
            >
              {zh ? '确认删除' : 'Confirm delete'}
            </button>
          </div>
        </>
      ) : (
        <div className="bot-modal-actions bot-routine-modal-actions">
          {job && typeof api?.deleteHubCronJob === 'function' && (
            <button
              type="button"
              className="bot-modal-button bot-routine-danger"
              disabled={busy}
              onClick={() => {
                setConfirmDelete(true);
                setConfirmRun(false);
                setError(null);
                setRan(null);
              }}
            >
              {zh ? '删除' : 'Delete'}
            </button>
          )}
          {job && typeof api?.triggerHubCronJob === 'function' && (
            <button
              type="button"
              className="bot-modal-button"
              disabled={busy || runAction.blocked}
              title={runAction.blocked ? runAction.consequence : undefined}
              onClick={() => requestRun('run')}
            >
              {job.enabled === false
                ? zh
                  ? '恢复定时并立即运行'
                  : 'Resume schedule and run now'
                : zh
                  ? '立即运行'
                  : 'Run now'}
            </button>
          )}
          {canRunOncePaused && api && (
            <button
              type="button"
              className="bot-modal-button"
              disabled={busy || runAction.blocked}
              title={runAction.blocked ? runAction.consequence : pausedRunConsequence}
              data-bot-routine-run-once-paused
              onClick={() => requestRun('once-paused')}
            >
              {zh ? '仅运行一次（保持暂停）' : 'Run once (keep paused)'}
            </button>
          )}
          {canEdit && (
            <button
              type="submit"
              className="bot-modal-button bot-modal-button--primary"
              disabled={!canSave || busy}
            >
              {job ? (zh ? '保存' : 'Save') : zh ? '创建' : 'Create'}
            </button>
          )}
        </div>
      )}
    </form>
  );
}
