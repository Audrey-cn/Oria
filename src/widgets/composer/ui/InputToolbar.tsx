import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
/**
 * Bottom toolbar for the composer input area.
 * Contains: Add menu, model selector, run mode selector,
 * voice input, and send/stop buttons.
 *
 * Extracted from InputArea.tsx to keep that file under the 800-line target.
 */

import { isValidElement, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import {
  Check,
  ArrowUp,
  AudioLines,
  CircleCheck,
  Lightbulb,
  Mic,
  Paperclip,
  Play,
  Plus,
  PauseCircle,
  PlayCircle,
  Send,
  Square,
  Target,
  X,
} from 'lucide-react';
import { IconButton } from '../../../shared/ui';
import { Kbd } from './Kbd';
import type { ModelPreferences } from '../../../types';
import type { RunMode } from '../../../types';
import { ModelSelector } from '../../../shared/ui/model-selector/ModelSelector';
import { RunModeSelector } from '../../../features/permission-settings';
import { formatGoalDuration, type GoalData } from '../../../shared/goal-store';
import { selectThreadGoal, useThreadRuntimeSnapshot } from '../../../entities/thread-runtime';
import { i18n } from '@/shared/i18n';
import { useEscapeDismissLayer } from '../../../shared/hooks/useEscapeDismissLayer';
import {
  FULL_PRODUCT_SHELL_CAPABILITIES,
  type ProductShellCapabilities,
} from '../../../shared/types/product-shell-capabilities';

// ─── GoalChip ───

export function GoalChip({
  goal,
  onPause,
  onResume,
  onComplete,
  onClear,
}: {
  goal: GoalData;
  onPause: () => void;
  onResume: () => void;
  onComplete: () => void;
  onClear: () => void;
}) {
  const [, setNow] = useState(Date.now());
  const copy = {
    pause: i18n.t('composer.inputtoolbar.pause'),
    resume: i18n.t('composer.inputtoolbar.resume'),
    markComplete: i18n.t('composer.inputtoolbar.markComplete'),
    clearGoal: i18n.t('composer.inputtoolbar.clearGoal'),
    clear: i18n.t('composer.inputtoolbar.clear'),
  };
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const elapsed = formatGoalDuration(goal);
  const turns = goal.turnsEvaluated ?? 0;
  const feedback = goal.lastFeedback;
  const isPaused = goal.status === 'paused';
  const isComplete = goal.status === 'complete';
  const isActive = goal.status === 'active';
  const statusLabel = {
    active: i18n.t('composer.inputtoolbar.statusActive'),
    paused: i18n.t('composer.inputtoolbar.statusPaused'),
    complete: i18n.t('composer.inputtoolbar.statusComplete'),
  };

  return (
    <div className="flex flex-col gap-0.5 px-2.5 pb-1">
      <div className="flex items-center gap-1">
        <span
          className={`flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] ${
            isPaused
              ? 'border-warning/30 bg-warning/5 text-warning'
              : isComplete
                ? 'border-success/30 bg-success/5 text-success'
                : 'border-accent/30 bg-accent/5 text-accent'
          }`}
        >
          <Target size={10} />
          <span className="max-w-[180px] truncate">{goal.objective}</span>
          <span className="ml-0.5 text-[10px] opacity-60">
            {statusLabel[goal.status as keyof typeof statusLabel] ?? goal.status} · {elapsed}
            {turns > 0 ? ` · ${turns}t` : ''}
          </span>
        </span>

        {!isComplete && (
          <span className="flex items-center gap-0.5">
            {isActive && (
              <button
                type="button"
                onClick={onPause}
                aria-label={copy.pause}
                className="rounded p-0.5 text-text-400 hover:bg-control-hover hover:text-warning"
                title={copy.pause}
              >
                <PauseCircle size={16} />
              </button>
            )}
            {isPaused && (
              <button
                type="button"
                onClick={onResume}
                aria-label={copy.resume}
                className="rounded p-0.5 text-text-400 hover:bg-control-hover hover:text-accent"
                title={copy.resume}
              >
                <PlayCircle size={16} />
              </button>
            )}
            <button
              type="button"
              onClick={onComplete}
              aria-label={copy.markComplete}
              className="rounded p-0.5 text-text-400 hover:bg-control-hover hover:text-success"
              title={copy.markComplete}
            >
              <CircleCheck size={16} />
            </button>
            <button
              type="button"
              onClick={onClear}
              aria-label={copy.clearGoal}
              className="rounded p-0.5 text-text-400 hover:bg-control-hover hover:text-danger"
              title={copy.clearGoal}
            >
              <X size={16} />
            </button>
          </span>
        )}
        {isComplete && (
          <button
            type="button"
            onClick={onClear}
            aria-label={copy.clear}
            className="rounded p-0.5 text-text-400 hover:bg-control-hover hover:text-danger"
            title={copy.clear}
          >
            <X size={16} />
          </button>
        )}
      </div>
      {feedback && <span className="pl-5 text-[10px] leading-4 text-text-400">↳ {feedback}</span>}
    </div>
  );
}

// ─── InputToolbar ───

export interface InputToolbarProps {
  capabilities: ProductShellCapabilities['composer'];
  language: string;
  modelProvider: string;
  modelName: string;
  modelPreferences?: ModelPreferences;
  runMode: RunMode;
  showRunModeSelector: boolean;
  isControlsCompact: boolean;
  compactSheet?: boolean;
  identityControls?: ReactNode;
  permissionWarning?: boolean;
  isControlsTight: boolean;
  isControlsIconOnly: boolean;
  isResponding: boolean;
  isLocalComposerCommand: boolean;
  canSend: boolean;
  hasContent?: boolean;
  voiceStatus: string;
  isVoiceListening: boolean;
  isComposerFocused?: boolean;
  voiceDictationEnabled?: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onProviderChange?: (provider: string) => void;
  onModelChange?: (model: string) => void;
  onModelPreferencesChange?: (preferences: Partial<ModelPreferences>) => void;
  onOpenSettings: () => void;
  onOpenFileExplorer: () => void;
  onStop: () => boolean | Promise<boolean>;
  onSteerRunning?: () => void | Promise<void>;
  onToggleVoiceInput: (handsFree?: boolean) => void;
  onSelectFiles: () => void;
  goalLabel: string;
  setGoalLabel: string;
  editGoalLabel: string;
  pauseGoalLabel: string;
  resumeGoalLabel: string;
  completeGoalLabel: string;
  clearGoalLabel: string;
  attachLabel: string;
  /** Trigger button aria/title（Codex contextButton.ariaLabel/tooltip「添加文件等内容」，R1 转录）。 */
  attachButtonLabel: string;
  uploadFilesLabel: string;
  attachFolderLabel: string;
  attachmentHintLabel: string;
  voiceLabel: string;
  /** Idle tooltip (Codex dictation.tooltip「点击开始听写」). Falls back to voiceLabel. */
  voiceTooltip?: string;
  voiceListeningLabel: string;
  sendLabel: string;
  sendHintLabel: string;
  queueLabel: string;
  steerLabel: string;
  stopLabel: string;
  onInputChange: (value: string) => void;
  sessionId: string;
  modelSelector?: ReactNode;
  goalControl?: ReactNode;
  onAddGoal?: () => void;
  goalArmed?: boolean;
  onCancelGoalArming?: () => void;
  planMode?: boolean;
  onTogglePlanMode?: () => void;
  permissionControl?: ReactNode;
  onResumeInterrupted?: () => void;
}

/** Adapt the injected goal control's public actions without importing shell UI. */
export function resolveComposerGoalActions(goalControl: ReactNode) {
  if (
    !isValidElement<{
      armed?: boolean;
      snapshot?: unknown;
      disabled?: boolean;
      onArm?: () => void;
      onCancelArm?: () => void;
    }>(goalControl) ||
    typeof goalControl.props.onArm !== 'function'
  )
    return undefined;
  return goalControl.props;
}

type InputModelControlProps = Pick<
  InputToolbarProps,
  | 'language'
  | 'modelProvider'
  | 'modelName'
  | 'modelPreferences'
  | 'isControlsCompact'
  | 'isControlsTight'
  | 'onProviderChange'
  | 'onModelChange'
  | 'onModelPreferencesChange'
  | 'onOpenSettings'
  | 'modelSelector'
>;

function InputModelControl({
  language,
  modelProvider,
  modelName,
  modelPreferences,
  isControlsCompact,
  isControlsTight,
  onProviderChange,
  onModelChange,
  onModelPreferencesChange,
  onOpenSettings,
  modelSelector,
}: InputModelControlProps) {
  const modelControl =
    modelSelector ??
    (onProviderChange && onModelChange && modelPreferences && onModelPreferencesChange ? (
      <ModelSelector
        provider={modelProvider}
        model={modelName}
        language={language as 'en' | 'zh'}
        onProviderChange={onProviderChange}
        onModelChange={onModelChange}
        preferences={modelPreferences}
        onPreferencesChange={onModelPreferencesChange}
        onOpenSettings={onOpenSettings}
        className="min-w-0 shrink"
        compact={isControlsCompact}
        iconOnly={isControlsTight}
      />
    ) : null);

  return <div className="obsidian-composer-model flex min-w-0 items-center">{modelControl}</div>;
}

export function resolveComposerControlVisibility({
  capabilities,
  isResponding,
  isLocalComposerCommand,
}: {
  capabilities: ProductShellCapabilities['composer'];
  isResponding: boolean;
  isLocalComposerCommand: boolean;
}) {
  const attachmentsHiddenByDesktopParity = capabilities.desktopParity?.attachments === 'hidden';
  return {
    attachments: attachmentsHiddenByDesktopParity ? false : capabilities.attachments,
    goal: capabilities.goal,
    queue: isResponding && !isLocalComposerCommand && capabilities.runningSubmit === 'queue',
    steer: isResponding && !isLocalComposerCommand && capabilities.runningSubmit === 'steer',
  };
}

export function InputToolbar(props: InputToolbarProps) {
  const {
    capabilities = FULL_PRODUCT_SHELL_CAPABILITIES.composer,
    isControlsIconOnly,
    isResponding,
    isLocalComposerCommand,
    canSend,
    hasContent = canSend,
    voiceStatus,
    isVoiceListening,
    textareaRef,
    onStop,
    onToggleVoiceInput,
    onSelectFiles,
    goalLabel,
    attachButtonLabel,
    voiceLabel,
    voiceTooltip,
    voiceListeningLabel,
    sendLabel,
    sendHintLabel,
    queueLabel,
    steerLabel,
    stopLabel,
    onInputChange,
    sessionId,
    goalControl,
    onAddGoal,
    goalArmed = false,
    onCancelGoalArming,
    planMode = false,
    onTogglePlanMode,
  } = props;

  const [isAttachMenuOpen, setIsAttachMenuOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const compactRef = useRef<HTMLDivElement>(null);
  useEscapeDismissLayer({
    enabled: sheetOpen,
    onDismiss: () => {
      setSheetOpen(false);
      compactRef.current
        ?.querySelector<HTMLButtonElement>('[data-composer-compact-trigger]')
        ?.focus();
    },
    priority: 101,
  });
  useEffect(() => {
    if (!props.compactSheet) setSheetOpen(false);
  }, [props.compactSheet]);
  const attachMenuRef = useRef<HTMLDivElement>(null);
  const openAtEndRef = useRef(false);
  const attachMenuId = useId();

  // CB-1（契约 2026-08-29-composer-hints §1.2）：steer 实际键 = ⌘/Ctrl+Enter，
  // 徽章随平台显示；Codex writing-block isAcceptShortcut 同语义（R2）。
  const isApplePlatform =
    typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.platform);
  const steerShortcutBadge = isApplePlatform ? '⌘⏎' : 'Ctrl+⏎';

  useEscapeDismissLayer({
    enabled: isAttachMenuOpen,
    onDismiss: () => {
      setIsAttachMenuOpen(false);
      attachMenuRef.current
        ?.querySelector<HTMLButtonElement>('[data-composer-action="attach"]')
        ?.focus();
    },
    priority: 100,
  });

  const hasDraft = hasContent || isLocalComposerCommand;
  const showResume = !hasDraft && props.onResumeInterrupted && !isVoiceListening;
  const showHandsFree = !hasDraft && !props.isComposerFocused && props.voiceDictationEnabled;
  const controls = resolveComposerControlVisibility({
    capabilities,
    isResponding,
    isLocalComposerCommand,
  });
  const threadGoal = selectThreadGoal(
    useThreadRuntimeSnapshot(sessionId, controls.goal && !goalControl)
  );

  useEffect(() => {
    if (!isAttachMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (!attachMenuRef.current?.contains(target)) setIsAttachMenuOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [isAttachMenuOpen]);

  const injectedGoal = resolveComposerGoalActions(goalControl);
  const armGoal = onAddGoal ?? injectedGoal?.onArm;
  const cancelGoal = onCancelGoalArming ?? injectedGoal?.onCancelArm;
  const isGoalArmed = goalArmed || injectedGoal?.armed === true;
  const showGoalAction = controls.goal && Boolean(armGoal || cancelGoal || !goalControl);
  const showAddMenu = controls.attachments || showGoalAction || Boolean(onTogglePlanMode);
  useBrowserViewOcclusion(isAttachMenuOpen && showAddMenu);
  const copy =
    props.language === 'zh'
      ? {
          add: '添加',
          files: '文件和文件夹',
          goalHint: '设置要持续追求的目标',
          plan: '计划模式',
          planHint: '开启结构化计划模式',
        }
      : {
          add: 'Add',
          files: 'Files and folders',
          goalHint: 'Set an ongoing goal',
          plan: 'Plan mode',
          planHint: 'Enable structured plan mode',
        };
  const closeAddMenu = () => {
    setIsAttachMenuOpen(false);
    attachMenuRef.current
      ?.querySelector<HTMLButtonElement>('[data-composer-action="attach"]')
      ?.focus();
  };
  useEffect(() => {
    if (isAttachMenuOpen) {
      const items = attachMenuRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role^="menuitem"]:not(:disabled)'
      );
      if (items?.length) items[openAtEndRef.current ? items.length - 1 : 0].focus();
    }
  }, [isAttachMenuOpen]);

  const handleGoalClick = () => {
    closeAddMenu();
    if (isGoalArmed) {
      cancelGoal?.();
    } else if (armGoal) {
      armGoal();
    } else {
      const prefix = threadGoal ? `/goal ${threadGoal.objective}` : '/goal ';
      onInputChange(prefix);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(prefix.length, prefix.length);
      });
    }
  };

  const handleGoalStatus = async (status: 'active' | 'paused' | 'complete') => {
    if (!window.electronAPI?.agent?.setGoal) return;
    await window.electronAPI.agent.setGoal(sessionId, { status });
  };

  const handleClearGoal = async () => {
    if (!window.electronAPI?.agent?.clearGoal) return;
    await window.electronAPI.agent.clearGoal(sessionId);
  };

  return (
    <>
      {controls.goal && goalControl && !injectedGoal ? goalControl : null}
      {controls.goal && injectedGoal?.snapshot ? (
        <div data-composer-goal-details className="px-3 pb-1">
          {goalControl}
        </div>
      ) : null}
      {controls.goal && threadGoal && (
        <GoalChip
          goal={threadGoal}
          onPause={() => void handleGoalStatus('paused')}
          onResume={() => void handleGoalStatus('active')}
          onComplete={() => void handleGoalStatus('complete')}
          onClear={() => void handleClearGoal()}
        />
      )}

      <div className="obsidian-composer-toolbar flex items-center justify-between gap-2 px-2.5 pb-2">
        <div className="obsidian-composer-controls flex min-w-0 flex-1 items-center gap-1">
          {showAddMenu && (
            <div
              className="relative"
              ref={attachMenuRef}
              onBlur={(event) => {
                if (
                  event.relatedTarget instanceof Node &&
                  !event.currentTarget.contains(event.relatedTarget)
                ) {
                  setIsAttachMenuOpen(false);
                }
              }}
            >
              <IconButton
                type="button"
                onClick={() => {
                  openAtEndRef.current = false;
                  setIsAttachMenuOpen((value) => !value);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault();
                    openAtEndRef.current = event.key === 'ArrowUp';
                    setIsAttachMenuOpen(true);
                  }
                }}
                variant={isAttachMenuOpen ? 'selected' : 'ghost'}
                className="obsidian-composer-add-trigger"
                aria-label={attachButtonLabel}
                aria-haspopup="menu"
                aria-expanded={isAttachMenuOpen}
                aria-controls={isAttachMenuOpen ? attachMenuId : undefined}
                label={attachButtonLabel}
                data-composer-action="attach"
              >
                <Plus size={18} strokeWidth={1.75} aria-hidden="true" />
              </IconButton>

              {isAttachMenuOpen && (
                <div
                  id={attachMenuId}
                  role="menu"
                  aria-label={copy.add}
                  data-composer-add-menu
                  className="obsidian-composer-add-menu absolute bottom-full left-0 z-popover mb-2"
                  onKeyDown={(event) => {
                    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
                    event.preventDefault();
                    const items = Array.from(
                      event.currentTarget.querySelectorAll<HTMLButtonElement>(
                        '[role^="menuitem"]:not(:disabled)'
                      )
                    );
                    const index = items.indexOf(document.activeElement as HTMLButtonElement);
                    const next =
                      event.key === 'Home'
                        ? 0
                        : event.key === 'End'
                          ? items.length - 1
                          : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) %
                            items.length;
                    items[next]?.focus();
                  }}
                >
                  <div className="obsidian-composer-add-heading">{copy.add}</div>
                  {controls.attachments && (
                    <button
                      type="button"
                      role="menuitem"
                      data-composer-add-files
                      onClick={() => {
                        closeAddMenu();
                        onSelectFiles();
                      }}
                      className="obsidian-composer-add-item"
                    >
                      <Paperclip size={18} aria-hidden="true" />
                      <span className="obsidian-composer-add-label">{copy.files}</span>
                    </button>
                  )}
                  {showGoalAction && (
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={isGoalArmed}
                      data-composer-add-goal
                      disabled={injectedGoal?.disabled || (isGoalArmed && !cancelGoal)}
                      onClick={handleGoalClick}
                      className="obsidian-composer-add-item"
                    >
                      <Target size={18} aria-hidden="true" />
                      <span className="obsidian-composer-add-label">
                        <span>{goalLabel}</span>
                        <span className="obsidian-composer-add-description">{copy.goalHint}</span>
                      </span>
                      {isGoalArmed && (
                        <Check
                          size={16}
                          className="obsidian-composer-add-check"
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  )}
                  {onTogglePlanMode && (
                    <button
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={planMode}
                      data-composer-add-plan
                      onClick={() => {
                        closeAddMenu();
                        onTogglePlanMode();
                      }}
                      className="obsidian-composer-add-item"
                    >
                      <Lightbulb size={18} aria-hidden="true" />
                      <span className="obsidian-composer-add-label">
                        <span>{copy.plan}</span>
                        <span className="obsidian-composer-add-description">{copy.planHint}</span>
                      </span>
                      {planMode && (
                        <Check
                          size={16}
                          className="obsidian-composer-add-check"
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {props.compactSheet ? (
            <div className="relative min-w-0" ref={compactRef}>
              <button
                type="button"
                data-composer-compact-trigger
                aria-haspopup="dialog"
                aria-expanded={sheetOpen}
                onClick={() => setSheetOpen(!sheetOpen)}
                className="flex max-w-full items-center gap-1 rounded-md bg-control px-2 py-1 text-xs text-text-200"
              >
                {props.permissionWarning && (
                  <span data-composer-permission-warning className="shrink-0 text-warning">
                    ⚠ {props.language === 'zh' ? '权限已提高' : 'Elevated access'}
                  </span>
                )}
                <span className="truncate">
                  {props.modelName || (props.language === 'zh' ? '控制选项' : 'Controls')}
                </span>
                <span aria-hidden>⌃</span>
              </button>
              {sheetOpen && (
                <div
                  role="dialog"
                  aria-label={props.language === 'zh' ? '会话控制' : 'Session controls'}
                  data-composer-controls-sheet
                  className="absolute bottom-full left-0 z-popover mb-14 flex min-w-60 flex-col gap-2.5 rounded-xl border border-border bg-bg-100 p-3 shadow-xl"
                >
                  <div className="flex flex-col gap-2 [&_*_button]:min-h-8 [&_*_button]:w-full [&_*_button]:justify-between [&_*_button]:rounded-md [&_*_button]:border [&_*_button]:border-border-subtle [&_*_button]:bg-control/60 [&_*_button]:px-2.5 [&>*]:w-full">
                    <InputModelControl {...props} />
                    {props.identityControls}
                    {props.showRunModeSelector && (
                      <RunModeSelector
                        runMode={props.runMode}
                        language={props.language}
                        compact={false}
                      />
                    )}
                    {props.permissionControl}
                  </div>
                  <button
                    type="button"
                    onClick={() => setSheetOpen(false)}
                    className="self-end rounded-md border border-border-subtle px-2.5 py-1 text-xs text-text-200 hover:bg-control-hover"
                  >
                    {props.language === 'zh' ? '完成' : 'Done'}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <InputModelControl {...props} />
          )}
        </div>

        <div className="obsidian-composer-actions flex shrink-0 items-center gap-1">
          {!props.compactSheet && props.showRunModeSelector ? (
            <div className="obsidian-composer-run-mode flex min-w-0 items-center">
              <RunModeSelector
                runMode={props.runMode}
                language={props.language}
                compact={isControlsIconOnly}
              />
            </div>
          ) : null}
          {!props.compactSheet && props.permissionControl ? (
            <div className="obsidian-composer-permission flex min-w-0 items-center">
              {props.permissionControl}
            </div>
          ) : null}
          <div className="relative group flex items-center gap-1">
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onToggleVoiceInput()}
              aria-label={isVoiceListening ? voiceListeningLabel : voiceLabel}
              aria-pressed={isVoiceListening}
              title={
                voiceStatus ||
                (isVoiceListening ? voiceListeningLabel : (voiceTooltip ?? voiceLabel))
              }
              data-composer-action="voice"
              data-voice-listening={isVoiceListening ? 'true' : 'false'}
              className={`obsidian-composer-voice inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-transparent bg-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring focus-visible:ring-offset-1 focus-visible:ring-offset-panel ${
                isVoiceListening
                  ? 'text-success hover:bg-success/10 hover:text-success'
                  : 'text-text-400 hover:bg-control-hover hover:text-text-100'
              }`}
            >
              <Mic size={16} />
            </button>
          </div>

          {controls.queue && hasContent && (
            <button
              type="submit"
              disabled={!canSend}
              data-composer-action="queue"
              className={`flex h-8 items-center justify-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors ${
                canSend
                  ? 'bg-accent text-accent-fg hover:bg-accent-hover'
                  : 'cursor-not-allowed bg-control text-text-500'
              }`}
              aria-label={queueLabel}
              aria-keyshortcuts="Enter"
            >
              <Send size={16} />
              {!isControlsIconOnly && !props.isControlsTight && (
                <>
                  <span>{queueLabel}</span>
                  <Kbd>⏎</Kbd>
                </>
              )}
            </button>
          )}

          {controls.queue && hasContent && props.onSteerRunning && (
            <button
              type="button"
              disabled={!canSend}
              onClick={props.onSteerRunning}
              data-composer-action="steer"
              aria-label={steerLabel}
              aria-keyshortcuts="Meta+Enter Control+Enter"
              title={`${steerLabel} (${steerShortcutBadge})`}
              className="flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-text-300 transition-colors hover:bg-control-hover hover:text-text-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span>{steerLabel}</span>
              {!props.isControlsTight && <Kbd>{steerShortcutBadge}</Kbd>}
            </button>
          )}

          {controls.steer && hasContent && (
            <button
              type="submit"
              disabled={!canSend}
              data-composer-action="steer"
              className={`flex h-8 items-center justify-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors ${
                canSend
                  ? 'bg-accent text-accent-fg hover:bg-accent-hover'
                  : 'cursor-not-allowed bg-control text-text-500'
              }`}
              aria-label={steerLabel}
              aria-keyshortcuts="Meta+Enter Control+Enter"
            >
              <Send size={16} />
              {!isControlsIconOnly && !props.isControlsTight && (
                <>
                  <span>{steerLabel}</span>
                  <Kbd>{steerShortcutBadge}</Kbd>
                </>
              )}
            </button>
          )}

          {isResponding && isLocalComposerCommand && canSend && (
            <button
              type="submit"
              onMouseDown={(event) => event.preventDefault()}
              data-composer-action="send"
              className="obsidian-composer-local-submit flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-text-400 hover:bg-control-hover disabled:opacity-40"
              aria-label={sendLabel}
              aria-keyshortcuts="Enter"
              title={sendHintLabel}
            >
              <ArrowUp size={18} aria-hidden="true" />
            </button>
          )}
          {isResponding ? (
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void onStop()}
              data-composer-action="stop"
              data-composer-primary-state="stop"
              className="obsidian-composer-send obsidian-composer-primary flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
              aria-label={stopLabel}
              title={stopLabel}
            >
              <Square size={12} fill="currentColor" aria-hidden="true" />
            </button>
          ) : showResume ? (
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => props.onResumeInterrupted?.()}
              data-composer-action="resume"
              data-composer-primary-state="resume"
              aria-label={
                props.language === 'zh' ? '继续上次未完成的任务' : 'Continue interrupted task'
              }
              title={props.language === 'zh' ? '继续上次未完成的任务' : 'Continue interrupted task'}
              className="obsidian-composer-send obsidian-composer-primary flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors"
            >
              <Play
                size={14}
                fill="currentColor"
                className="translate-x-[1px]"
                aria-hidden="true"
              />
            </button>
          ) : showHandsFree ? (
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onToggleVoiceInput(true)}
              data-composer-action="voice-chat"
              data-composer-primary-state="voice"
              aria-label={
                isVoiceListening
                  ? props.language === 'zh'
                    ? '结束免手持语音输入'
                    : 'Finish hands-free voice'
                  : props.language === 'zh'
                    ? '开始免手持语音输入'
                    : 'Start hands-free voice'
              }
              aria-pressed={isVoiceListening}
              title={
                voiceStatus ||
                (props.language === 'zh' ? '免手持语音输入' : 'Hands-free voice input')
              }
              className="obsidian-composer-send obsidian-composer-primary flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
            >
              <AudioLines size={18} aria-hidden="true" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!canSend}
              data-composer-action="send"
              onMouseDown={(event) => event.preventDefault()}
              data-composer-primary-state="send"
              className="obsidian-composer-send obsidian-composer-primary flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors"
              aria-label={sendLabel}
              aria-keyshortcuts="Enter"
              title={sendHintLabel}
            >
              <ArrowUp size={18} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </>
  );
}
