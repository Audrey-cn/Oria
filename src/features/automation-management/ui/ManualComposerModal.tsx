import type { Dispatch, SetStateAction } from 'react';
import { Info, Package, X } from 'lucide-react';
import type { AppSettings } from '../../../types';
import { requiresUnattendedAuthorization, type AutomationFormState } from '../model';
import {
  CompactToolbarItem,
  CompactScheduleControl,
  CompactModelControl,
  CompactReasoningControl,
  type PopoverAnchor,
  type ToolbarMenuId,
} from './CompactToolbarControls';
import { helpPopoverAnchorFromTrigger } from '../model/useAutomationUiState';

interface ManualComposerModalProps {
  t: Record<string, string>;
  appSettings: AppSettings;
  automationForm: AutomationFormState;
  setAutomationForm: Dispatch<SetStateAction<AutomationFormState>>;
  isAutomationActioning: boolean;
  canSaveAutomation: boolean;
  helpAnchor: PopoverAnchor | null;
  setHelpAnchor: Dispatch<SetStateAction<PopoverAnchor | null>>;
  toolbarMenuId: ToolbarMenuId | null;
  setToolbarMenuId: Dispatch<SetStateAction<ToolbarMenuId | null>>;
  scheduleMenuOpen: boolean;
  setScheduleMenuOpen: Dispatch<SetStateAction<boolean>>;
  onSave: () => void;
  onClose: () => void;
  onOpenTemplates: () => void;
}

export function ManualComposerModal({
  t,
  appSettings,
  automationForm,
  setAutomationForm,
  isAutomationActioning,
  canSaveAutomation,
  helpAnchor,
  setHelpAnchor,
  toolbarMenuId,
  setToolbarMenuId,
  scheduleMenuOpen,
  setScheduleMenuOpen,
  onSave,
  onClose,
  onOpenTemplates,
}: ManualComposerModalProps) {
  const standaloneHelpDescription =
    appSettings.language === 'zh'
      ? '填写一个清晰标题和要按计划执行的任务。底部可设置运行环境、频率、模型和推理策略。'
      : 'Add a clear title and the task to run on schedule. Configure the environment, frequency, model, and reasoning strategy below.';
  const authorizationRequired = requiresUnattendedAuthorization(automationForm);

  return (
    <div className="absolute inset-0 z-modal flex items-center justify-center bg-[hsl(var(--scrim-modal))] px-8 py-12 backdrop-blur-[1px]">
      <form
        className="flex h-[468px] w-[min(960px,calc(100vw-360px))] min-w-[560px] flex-col rounded-[18px] border border-border-subtle bg-panel shadow-popover"
        onSubmit={(event) => {
          event.preventDefault();
          onSave();
        }}
      >
        <div className="flex items-center gap-2 px-6 pt-5">
          <input
            value={automationForm.name}
            onChange={(event) =>
              setAutomationForm((current) => ({ ...current, name: event.target.value }))
            }
            className="min-w-0 flex-1 bg-transparent text-lg font-semibold leading-7 text-text-100 outline-none placeholder:text-text-500"
            placeholder={t.automationName || '自动化功能标题'}
          />
          <button
            type="button"
            aria-label={t.automationHelp || 'Automation help'}
            aria-expanded={Boolean(helpAnchor)}
            onClick={(event) => {
              const trigger = event.currentTarget;
              setHelpAnchor((current) =>
                current ? null : helpPopoverAnchorFromTrigger(trigger, 320)
              );
              setToolbarMenuId(null);
              setScheduleMenuOpen(false);
            }}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-400 hover:bg-control-hover hover:text-text-100"
          >
            <Info size={15} />
          </button>
          {helpAnchor ? (
            <div
              style={{
                left: helpAnchor.left,
                right: helpAnchor.right,
                bottom: helpAnchor.bottom,
                width: 320,
              }}
              className="fixed z-[80] rounded-lg border border-border bg-panel p-3 text-sm leading-5 text-text-300 shadow-popover"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-text-100">
                <Info size={13} className="text-accent" />
                {t.automationHelp || 'Automation help'}
              </div>
              <p className="whitespace-normal break-words text-xs leading-5 text-text-400">
                {standaloneHelpDescription}
              </p>
            </div>
          ) : null}
          <button
            type="button"
            onClick={onOpenTemplates}
            className="flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-text-400 hover:bg-control-hover hover:text-text-100"
          >
            {t.automationViewTemplates || '查看模板'}
          </button>
          <button
            type="button"
            aria-label={t.pluginCancel}
            onClick={onClose}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-400 hover:bg-control-hover hover:text-text-100"
          >
            <X size={15} />
          </button>
        </div>

        <textarea
          value={automationForm.agentPrompt || automationForm.description}
          onChange={(event) =>
            setAutomationForm((current) => ({
              ...current,
              agentPrompt: event.target.value,
              description: event.target.value,
            }))
          }
          className="mx-6 mt-4 min-h-0 flex-1 resize-none bg-transparent text-base leading-6 text-text-200 outline-none placeholder:text-text-500"
          placeholder={
            t.automationCodexPromptPlaceholder || '添加提示词，例如：在 $sentry 中查找崩溃'
          }
        />

        {authorizationRequired ? (
          <p
            data-automation-authorization-required="scheduled-agent"
            className="mx-6 mt-2 rounded-md border border-warning/25 bg-warning/10 px-3 py-2 text-xs leading-5 text-warning"
          >
            {t.automationScheduledPromptAuthorizationRequired ||
              'This definition will be saved paused. Authorize it in Scheduled, then enable it explicitly.'}
          </p>
        ) : null}

        <div className="flex shrink-0 items-center gap-2 px-6 pb-5 pt-3">
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
            <CompactToolbarItem
              menuId="runs"
              label={t.automationRunsIn || 'Runs in'}
              value={t.automationLocal || 'Local'}
              t={t}
              openMenuId={toolbarMenuId}
              setOpenMenuId={setToolbarMenuId}
              closeScheduleMenu={() => setScheduleMenuOpen(false)}
            />
            <CompactScheduleControl
              t={t}
              automationForm={automationForm}
              isOpen={scheduleMenuOpen}
              setIsOpen={setScheduleMenuOpen}
              closeToolbarMenu={() => setToolbarMenuId(null)}
              setAutomationForm={setAutomationForm}
            />
            <CompactModelControl
              t={t}
              appSettings={appSettings}
              automationForm={automationForm}
              setAutomationForm={setAutomationForm}
              openMenuId={toolbarMenuId}
              setOpenMenuId={setToolbarMenuId}
              closeScheduleMenu={() => setScheduleMenuOpen(false)}
              icon={Package}
            />
            <CompactReasoningControl
              t={t}
              automationForm={automationForm}
              setAutomationForm={setAutomationForm}
              openMenuId={toolbarMenuId}
              setOpenMenuId={setToolbarMenuId}
              closeScheduleMenu={() => setScheduleMenuOpen(false)}
            />
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-8 rounded-lg px-3 text-sm text-text-300 hover:bg-control-hover"
          >
            {t.pluginCancel}
          </button>
          <button
            type="submit"
            disabled={isAutomationActioning || !canSaveAutomation}
            title={!canSaveAutomation ? t.automationSaveRequirements : undefined}
            className="h-8 rounded-lg bg-text-100 px-3.5 text-sm font-medium text-app hover:opacity-90 disabled:cursor-not-allowed disabled:bg-control disabled:text-text-500"
          >
            {t.automationCreate || '创建'}
          </button>
        </div>
      </form>
    </div>
  );
}
