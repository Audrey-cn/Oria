import { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown, FileText, ShieldCheck, X } from 'lucide-react';
import type {
  CompanionApprovalAction,
  CompanionMissionItem,
  CompanionMissionOutcome,
  CompanionMissionSnapshot,
} from '../../electron/shared/companion';
import { useEnglishUi } from './companionPeek';
import './companion-mission-strip.css';

type Action = CompanionApprovalAction['action'];
type Submission = {
  item: CompanionMissionItem;
  action: Action;
  outcome: 'pending' | CompanionMissionOutcome;
};
const storageKey = 'oria.companion.dismissedDeliveries.v1';
const keyOf = (item: CompanionMissionItem) =>
  JSON.stringify([item.status, item.id, item.sessionId, item.approvalId]);

function readDismissals(): Set<string> {
  try {
    const list: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]');
    if (Array.isArray(list)) return new Set(list.filter((id) => typeof id === 'string'));
  } catch {
    // Storage can be unavailable in a transient window.
  }
  return new Set();
}

export function CompanionMissionStrip({
  snapshot,
  expanded,
  deferDelivery = false,
}: {
  snapshot?: CompanionMissionSnapshot | null;
  expanded?: boolean;
  deferDelivery?: boolean;
}) {
  const en = useEnglishUi();
  const t = (zh: string, english: string) => (en ? english : zh);
  const [dismissed, setDismissed] = useState(readDismissals);
  const [settled, setSettled] = useState(new Set<string>());
  const [opened, setOpened] = useState<string>();
  const [submission, setSubmission] = useState<Submission>();
  const busy = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const detailsId = useId();
  const items = snapshot?.items ?? [];
  const approval = items.find(
    (item) => item.status === 'pending-approval' && !settled.has(keyOf(item))
  );
  const delivery = deferDelivery
    ? undefined
    : items.find((item) => item.status === 'delivered' && !dismissed.has(keyOf(item)));
  const pending = submission?.outcome === 'pending';
  const receipt =
    submission &&
    submission.action !== 'inspect' &&
    (submission.outcome === 'succeeded' || submission.outcome === 'stale');
  // A decision can leave the snapshot before its acknowledgement is delivered.
  const item = pending || receipt ? submission?.item : (approval ?? delivery);
  const key = item && keyOf(item);
  const open = !!key && key === opened && !receipt;
  const feedback = submission && keyOf(submission.item) === key ? submission : undefined;
  useEffect(() => {
    // A click on the newly committed row may precede this passive effect.
    if (opened !== undefined && (expanded === false || opened !== key)) {
      setOpened((current) => (current === opened ? undefined : current));
    }
  }, [expanded, key, opened]);
  useEffect(() => {
    if (!receipt) return;
    const timer = window.setTimeout(() => setSubmission(undefined), 3500);
    return () => window.clearTimeout(timer);
  }, [receipt, submission]);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        document.querySelector('.companion-target-pill[aria-expanded="true"]') ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.repeat
      )
        return;
      event.preventDefault();
      setOpened(undefined);
      trigger.current?.focus();
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [open]);

  if (!item || !key) return null;
  const review = item.status === 'pending-approval';
  const origin =
    item.restoreMode === 'bots'
      ? snapshot?.targets?.find((target) => target.id === snapshot.activeTargetId)?.name
      : t('工作台', 'Workbench');
  const dismiss = () => {
    if (receipt) {
      setSubmission(undefined);
      return;
    }
    const ids = [...dismissed, key].slice(-128);
    setDismissed(new Set(ids));
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(ids));
    } catch {
      // The in-memory dismissal still applies to this window.
    }
  };
  const submit = async (action: Action) => {
    if (busy.current || settled.has(key)) return;
    if (action !== 'inspect' && (!item.approvalId || !item.decisions?.includes(action))) return;
    busy.current = true;
    setSubmission({ item, action, outcome: 'pending' });
    let outcome: CompanionMissionOutcome = 'failed';
    try {
      const api = window.electronAPI?.companion;
      if (api?.surface === 'companion') {
        const result = await api.approvalAction({
          action,
          itemId: item.id,
          approvalId: item.approvalId,
          sessionId: item.sessionId,
        });
        if (['succeeded', 'failed', 'stale', 'busy', 'unknown'].includes(result)) outcome = result;
      }
    } catch {
      // IPC rejection cannot confirm that the renderer processed the decision.
      outcome = 'failed';
    } finally {
      busy.current = false;
    }
    if (action !== 'inspect' && (outcome === 'succeeded' || outcome === 'stale')) {
      setSettled((current) => new Set([...current, key].slice(-128)));
      setOpened(undefined);
    }
    setSubmission({ item, action, outcome });
  };

  if (receipt) {
    const label =
      submission.outcome === 'stale'
        ? t('已处理或已过期', 'Already handled or expired')
        : submission.action === 'approve'
          ? t('已允许这次', 'Allowed once')
          : t('已拒绝', 'Denied');
    return (
      <div className="companion-mission-strip is-receipt" role="status">
        <Check size={14} strokeWidth={1.75} aria-hidden />
        <strong>
          {label} · {item.title}
        </strong>
        <button type="button" onClick={dismiss} aria-label={t('关闭回执', 'Dismiss receipt')}>
          <X size={14} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
    );
  }

  const unknown = feedback?.outcome === 'unknown';
  const error =
    feedback && !pending && feedback.outcome !== 'succeeded'
      ? feedback.action === 'inspect'
        ? t(
            '暂时无法定位，请重试或到主窗口查看。',
            'Could not locate this item. Retry or check the main window.'
          )
        : unknown
          ? t(
              '未收到回执，请到主窗口核对。',
              'No receipt. Check the main window before continuing.'
            )
          : feedback.outcome === 'busy'
            ? t('操作正在处理中，请稍后核对。', 'Already processing. Check again shortly.')
            : t(
                '提交失败，请重试或到主窗口处理。',
                'Could not submit. Retry or use the main window.'
              )
      : undefined;
  const decisions = review && item.approvalId ? item.decisions : undefined;
  const Icon = review ? ShieldCheck : FileText;
  return (
    <section className="companion-mission-strip" data-kind={item.status} aria-busy={pending}>
      <div className="companion-mission-row">
        <button
          className="companion-mission-toggle"
          ref={trigger}
          type="button"
          aria-expanded={open}
          aria-controls={open ? detailsId : undefined}
          onClick={() => setOpened(open ? undefined : key)}
        >
          <span className="companion-mission-badge">
            <Icon size={14} strokeWidth={1.75} aria-hidden />
          </span>
          <strong title={item.title}>{item.title}</strong>
          <span role="status">
            {pending
              ? t('处理中…', 'Working…')
              : error
                ? t('需核对', 'Check')
                : review
                  ? t('待你确认', 'Pending')
                  : t('已交付', 'Delivered')}
          </span>
          <ChevronDown size={14} strokeWidth={1.75} aria-hidden />
        </button>
        {!review && (
          <button
            type="button"
            onClick={dismiss}
            disabled={pending}
            aria-label={t('关闭摘要', 'Dismiss result')}
          >
            <X size={14} strokeWidth={1.75} aria-hidden />
          </button>
        )}
      </div>
      {open && (
        <div id={detailsId} className="companion-mission-details">
          <div className="companion-mission-summary" tabIndex={0}>
            {origin && <b>{origin} · </b>}
            {item.detail || item.title}
            {review && !decisions?.length && !pending && (
              <div>
                {t('请在主窗口核对完整请求。', 'Review the full request in the main window.')}
              </div>
            )}
          </div>
          {error && <div role="alert">{error}</div>}
          <div className="companion-mission-actions">
            <button type="button" disabled={pending} onClick={() => void submit('inspect')}>
              {review
                ? t('细看', 'Inspect')
                : item.id.startsWith('output:')
                  ? t('在工作台打开', 'Open in workbench')
                  : t('打开任务', 'Open task')}
            </button>
            {decisions?.includes('reject') && (
              <button
                type="button"
                disabled={pending || unknown}
                onClick={() => void submit('reject')}
              >
                {t('拒绝', 'Deny')}
              </button>
            )}
            {decisions?.includes('approve') && (
              <button
                type="button"
                className="is-primary"
                disabled={pending || unknown}
                onClick={() => void submit('approve')}
              >
                {t('仅允许这次', 'Allow once')}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
