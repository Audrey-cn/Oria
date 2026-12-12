import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
// 镜像自 Codex v26.818.41509 · 文案逐字转录（zh: zh-CN-BQr_ouOR.js / en: app-initial-DwVrCWuo.js defaultMessage）
// threadGoal 目标胶囊镜像（C1-2）：编辑弹层（标题/保存/取消/还原）、占位文案、
// 暂停/恢复/清除标签逐字转录；组件通过 Oria Core 执行目标操作。
import { useEffect, useRef, useState } from 'react';
import { PauseCircle, PlayCircle, Target, Trash2, X } from 'lucide-react';

import type { OriaCoreGoalPendingAction } from '../hooks/useOriaCoreGoal';
import type { OriaCoreGoalSnapshotView } from '../model/types';

export function GoalControl({
  snapshot,
  pendingAction,
  language,
  disabled,
  armed,
  iconOnly = false,
  onArm,
  onCancelArm,
  onSet,
  onPause,
  onResume,
  onClear,
}: {
  snapshot: OriaCoreGoalSnapshotView | null;
  pendingAction: OriaCoreGoalPendingAction | null;
  language: string;
  disabled: boolean;
  armed: boolean;
  iconOnly?: boolean;
  onArm(): void;
  onCancelArm(): void;
  onSet(objective: string): Promise<string | null>;
  onPause(): Promise<boolean>;
  onResume(): Promise<boolean>;
  onClear(): Promise<boolean>;
}) {
  const [isOpen, setIsOpen] = useState(false);
  useBrowserViewOcclusion(isOpen && (Boolean(snapshot) || (!armed && Boolean(iconOnly))));
  const moreRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!isOpen || snapshot || armed) return;
    const dismiss = (event: PointerEvent) => {
      if (!moreRef.current?.contains(event.target as Node)) setIsOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [armed, isOpen, snapshot]);
  const [draft, setDraft] = useState(snapshot?.objective ?? '');
  const copy =
    language === 'zh'
      ? {
          // threadGoal.editDialog.ariaLabel / .title / .save / .cancel / editor.revert
          goal: '目标',
          editTitle: '编辑目标',
          save: '保存',
          cancel: '取消',
          revert: '还原',
          // composer.placeholder.goal
          placeholder: '描述你的目标，定义可衡量的成果，以获得最佳效果',
          // threadGoal.pause / .pauseTooltip / .resume / .resumeTooltip / .clear / .clearTooltip
          pause: '暂停目标',
          resume: '恢复目标',
          clear: '清除目标',
          // Oria 特有：目标编辑弹层的覆盖模式标签（Codex 无 arming 交互）。
          armedLabel: '取消目标模式',
        }
      : {
          goal: 'Goal',
          editTitle: 'Edit goal',
          save: 'Save',
          cancel: 'Cancel',
          revert: 'Revert',
          placeholder: 'Describe your goal, define measurable outcomes for best results',
          pause: 'Pause goal',
          resume: 'Resume goal',
          clear: 'Clear goal',
          armedLabel: 'Cancel goal mode',
        };
  const busy = pendingAction !== null;
  const submit = async () => {
    const objective = draft.trim();
    if (!objective || disabled || busy) return;
    const kickoff = await onSet(objective);
    if (kickoff !== null) {
      setDraft('');
      setIsOpen(false);
    }
  };
  const pauseOrResume = async () => {
    if (!snapshot || disabled || busy) return;
    if (snapshot.status === 'paused') {
      await onResume();
    } else {
      await onPause();
    }
  };
  const clear = async () => {
    if (disabled || busy) return;
    if (await onClear()) setIsOpen(false);
  };

  if (!snapshot && !armed && iconOnly) {
    const more = copy.goal;
    const setGoal = language === 'zh' ? '设置目标' : 'Set goal';
    return (
      <div
        className="relative"
        ref={moreRef}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setIsOpen(false);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && isOpen) {
            event.stopPropagation();
            moreButtonRef.current?.focus();
            setIsOpen(false);
          }
        }}
      >
        <button
          ref={moreButtonRef}
          type="button"
          data-oria-core-goal-trigger
          aria-label={more}
          title={isOpen ? undefined : more}
          aria-expanded={isOpen}
          disabled={disabled}
          className="inline-flex h-8 w-8 items-center justify-center rounded-md text-text-400 hover:bg-control-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2"
          onClick={() => setIsOpen((value) => !value)}
        >
          <Target size={16} aria-hidden="true" />
        </button>
        {isOpen && (
          <div className="absolute bottom-full right-0 z-popover mb-2 w-36 rounded-lg border border-border-subtle surface-floating p-1 shadow-popover">
            <button
              type="button"
              data-oria-core-goal-control
              disabled={busy}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-text-200 hover:bg-control-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2"
              onClick={() => {
                setIsOpen(false);
                onArm();
              }}
            >
              <Target size={14} aria-hidden="true" />
              {setGoal}
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="relative" data-oria-core-goal-root>
      <button
        type="button"
        data-oria-core-goal-control
        disabled={disabled}
        aria-label={
          snapshot ? `${copy.goal}: ${snapshot.objective}` : armed ? copy.armedLabel : copy.goal
        }
        aria-expanded={isOpen}
        title={isOpen && snapshot ? undefined : (snapshot?.objective ?? copy.armedLabel)}
        className={`inline-flex h-8 max-w-[220px] items-center gap-1.5 rounded-md px-2 text-xs transition-colors ${
          snapshot
            ? 'bg-accent/10 text-accent hover:bg-accent/15'
            : 'text-text-400 hover:bg-control-hover hover:text-text-200'
        } ${disabled ? 'cursor-not-allowed opacity-50' : ''}`}
        onClick={() => {
          if (!snapshot) {
            if (armed) {
              onCancelArm();
            } else {
              onArm();
            }
            setIsOpen(false);
            return;
          }
          setDraft(snapshot?.objective ?? '');
          setIsOpen((value) => !value);
        }}
      >
        <Target size={14} />
        <span className={iconOnly ? 'sr-only' : 'truncate'}>
          {snapshot?.objective ?? (armed ? copy.armedLabel : copy.goal)}
        </span>
        {snapshot && !iconOnly ? (
          <span className="text-[10px] opacity-70">
            {snapshot.turnsUsed} / {snapshot.maxTurns}
          </span>
        ) : null}
      </button>

      {snapshot ? (
        <span className="ml-1 inline-flex align-middle">
          {snapshot.status === 'active' || snapshot.status === 'paused' ? (
            <button
              type="button"
              data-oria-core-goal-action={snapshot.status === 'paused' ? 'resume' : 'pause'}
              disabled={disabled || busy}
              aria-label={snapshot.status === 'paused' ? copy.resume : copy.pause}
              title={snapshot.status === 'paused' ? copy.resume : copy.pause}
              className="rounded p-1 text-text-400 hover:bg-control-hover hover:text-accent disabled:opacity-50"
              onClick={() => void pauseOrResume()}
            >
              {snapshot.status === 'paused' ? <PlayCircle size={13} /> : <PauseCircle size={13} />}
            </button>
          ) : null}
          <button
            type="button"
            data-oria-core-goal-action="clear"
            disabled={disabled || busy}
            aria-label={copy.clear}
            title={copy.clear}
            className="rounded p-1 text-text-400 hover:bg-control-hover hover:text-danger disabled:opacity-50"
            onClick={() => void clear()}
          >
            <Trash2 size={13} />
          </button>
        </span>
      ) : null}

      {isOpen && snapshot ? (
        <div
          role="dialog"
          aria-label={copy.goal}
          className="absolute bottom-full left-0 z-popover mb-2 w-72 rounded-[10px] border border-border-subtle surface-floating p-2 shadow-popover"
        >
          <div className="mb-2 flex items-center justify-between gap-2 text-xs font-medium text-text-300">
            <span className="inline-flex items-center gap-1">
              <Target size={13} />
              {copy.editTitle}
            </span>
            <button
              type="button"
              aria-label={copy.cancel}
              className="rounded p-1 text-text-500 hover:bg-control-hover hover:text-text-200"
              onClick={() => setIsOpen(false)}
            >
              <X size={12} />
            </button>
          </div>
          <textarea
            data-oria-core-goal-input
            value={draft}
            rows={3}
            placeholder={copy.placeholder}
            className="w-full resize-none rounded-md border border-border-subtle bg-control px-2 py-1.5 text-sm text-text-100 outline-none placeholder:text-text-500 focus:border-accent"
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="mt-2 flex items-center justify-between gap-1">
            <button
              type="button"
              data-oria-core-goal-revert
              disabled={disabled || busy || draft === (snapshot?.objective ?? '')}
              className="rounded-md px-2 py-1 text-xs text-text-400 hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-50"
              onClick={() => setDraft(snapshot?.objective ?? '')}
            >
              {copy.revert}
            </button>
            <span className="inline-flex gap-1">
              <button
                type="button"
                className="rounded-md px-2 py-1 text-xs text-text-400 hover:bg-control-hover"
                onClick={() => setIsOpen(false)}
              >
                {copy.cancel}
              </button>
              <button
                type="button"
                data-oria-core-goal-submit
                disabled={disabled || busy || !draft.trim()}
                className="rounded-md bg-accent px-2 py-1 text-xs font-medium text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => void submit()}
              >
                {copy.save}
              </button>
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
