import type { Dispatch, SetStateAction } from 'react';
import { ArrowLeft, Package } from 'lucide-react';
import type { AppSettings } from '../../../types';
import {
  requiresUnattendedAuthorization,
  type AutomationFormState,
  type AutomationItem,
} from '../model';
import { AutomationTriggersEditor } from './AutomationTriggersEditor';
import {
  CompactToolbarItem,
  CompactScheduleControl,
  CompactModelControl,
  CompactReasoningControl,
  type ToolbarMenuId,
} from './CompactToolbarControls';
import { automationTemplates, automationIcon, scheduleLabel } from '../data/scheduleUtils';
import { SettingsRailRow } from './AutomationPrimitives';

interface AutomationFormPanelProps {
  t: Record<string, string>;
  appSettings: AppSettings;
  automations: AutomationItem[];
  automationForm: AutomationFormState;
  setAutomationForm: Dispatch<SetStateAction<AutomationFormState>>;
  automationError: string;
  isAutomationActioning: boolean;
  canSaveAutomation: boolean;
  toolbarMenuId: ToolbarMenuId | null;
  setToolbarMenuId: Dispatch<SetStateAction<ToolbarMenuId | null>>;
  scheduleMenuOpen: boolean;
  setScheduleMenuOpen: Dispatch<SetStateAction<boolean>>;
  closeAutomationForm: () => void;
  editAutomation: (item: AutomationItem) => void;
  createAutomationFromTemplate: (template: (typeof automationTemplates)[number]) => void;
  saveAutomation: () => Promise<boolean>;
}

export function AutomationFormPanel({
  t,
  appSettings,
  automations,
  automationForm,
  setAutomationForm,
  automationError,
  isAutomationActioning,
  canSaveAutomation,
  toolbarMenuId,
  setToolbarMenuId,
  scheduleMenuOpen,
  setScheduleMenuOpen,
  closeAutomationForm,
  editAutomation,
  createAutomationFromTemplate,
  saveAutomation,
}: AutomationFormPanelProps) {
  const authorizationRequired = requiresUnattendedAuthorization(automationForm);
  return (
    <section
      data-automation-editor-layout="settings"
      className="flex min-h-[480px] flex-col overflow-hidden rounded-lg border border-border bg-panel min-[720px]:flex-row"
    >
      <div className="flex min-h-0 min-w-0 flex-[0_0_44%] flex-col border-b border-border-subtle min-[720px]:flex-1 min-[720px]:border-b-0 min-[720px]:border-r">
        <div className="flex items-center gap-2 border-b border-border-subtle px-4 py-3">
          <button
            type="button"
            aria-label={t.automations || 'Automations'}
            onClick={closeAutomationForm}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-400 hover:bg-control-hover hover:text-text-100"
          >
            <ArrowLeft size={16} />
          </button>
          <h3 className="truncate text-base font-medium text-text-100">
            {t.automations || 'Automations'}
          </h3>
        </div>

        {automationError ? (
          <div className="mx-6 mb-3 rounded-md border border-warning/25 bg-warning/10 px-3 py-2 text-xs leading-5 text-warning">
            {automationError}
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
          {automationForm.id ? (
            <div className="-mx-2 space-y-1">
              {automations.map((item) => {
                const Icon = automationIcon(item);
                const selected = item.id === automationForm.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => editAutomation(item)}
                    className={`flex min-h-[52px] w-full items-center gap-2 rounded-md px-2 py-2 text-left ${
                      selected ? 'bg-control-hover text-text-100' : 'text-text-300 hover:bg-control'
                    }`}
                  >
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center text-text-500">
                      <Icon size={16} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-text-100">{item.name}</span>
                      <span className="mt-0.5 block truncate text-xs text-text-500">
                        {scheduleLabel(t, item)}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="grid w-full gap-1.5">
              {automationTemplates.map((template) => {
                const TemplateIcon = template.icon;
                const prompt = t[template.promptKey] || template.promptFallback;
                return (
                  <button
                    key={template.id}
                    type="button"
                    onClick={() => createAutomationFromTemplate(template)}
                    className="group flex min-h-[56px] w-full items-start gap-3 rounded-md border border-border-subtle bg-panel/50 px-2 py-2 text-left text-sm transition-colors hover:border-border hover:bg-control focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/15"
                  >
                    <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center text-text-500 group-hover:text-text-200">
                      <TemplateIcon size={16} />
                    </span>
                    <span className="line-clamp-2 min-w-0 flex-1 text-left text-sm leading-5 text-text-100">
                      <span className="font-medium">
                        {t[template.nameKey] || template.nameFallback}
                      </span>
                      <span className="text-text-400"> {prompt}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <aside className="flex min-h-0 w-full flex-col self-stretch border-border-subtle bg-panel min-[720px]:w-[25rem] min-[720px]:flex-none min-[720px]:shrink-0">
        <form
          className="flex min-h-0 flex-1 flex-col p-5"
          onSubmit={(event) => {
            event.preventDefault();
            void saveAutomation();
          }}
        >
          <div className="min-h-0 flex-1 overflow-y-auto">
            <input
              value={automationForm.name}
              onChange={(event) =>
                setAutomationForm((current) => ({ ...current, name: event.target.value }))
              }
              className="w-full bg-transparent text-xl font-normal leading-7 text-text-100 outline-none placeholder:text-text-500"
              placeholder={t.automationName}
            />
            <div className="mt-4 rounded-lg border border-border bg-control/20 p-3">
              <textarea
                value={automationForm.agentPrompt || automationForm.description}
                onChange={(event) =>
                  setAutomationForm((current) => ({
                    ...current,
                    agentPrompt: event.target.value,
                    description: current.agentPrompt ? current.description : event.target.value,
                  }))
                }
                className="min-h-36 w-full resize-none bg-transparent text-sm leading-6 text-text-200 outline-none placeholder:text-text-500"
                placeholder={
                  t.automationCodexPromptPlaceholder || 'Prompt Oria to do something on a schedule'
                }
              />
            </div>

            <div className="mt-4 divide-y divide-border-subtle border-y border-border-subtle">
              <SettingsRailRow label={t.automationRunsIn || 'Runs in'}>
                <span className="text-right text-sm text-text-100">
                  {t.automationLocal || 'Local'}
                </span>
              </SettingsRailRow>
              <SettingsRailRow label={t.automationRepeats || 'Repeats'}>
                <span className="max-w-[190px] truncate text-right text-sm text-text-100">
                  {scheduleLabel(t, automationForm)}
                </span>
              </SettingsRailRow>
            </div>

            <AutomationTriggersEditor
              triggers={automationForm.triggers}
              onChange={(triggers) => setAutomationForm((current) => ({ ...current, triggers }))}
              language={appSettings.language}
            />
            {authorizationRequired ? (
              <p
                data-automation-authorization-required="scheduled-agent"
                className="mt-3 rounded-md border border-warning/25 bg-warning/10 px-3 py-2 text-xs leading-5 text-warning"
              >
                {t.automationScheduledPromptAuthorizationRequired ||
                  'This definition will be saved paused. Authorize it in Scheduled, then enable it explicitly.'}
              </p>
            ) : null}
          </div>

          <div className="-mx-2 -mb-2 flex shrink-0 flex-wrap items-center gap-2 border-t border-border-subtle px-2 pt-2">
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden pb-1">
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
            <div className="ml-auto flex shrink-0 items-center justify-end gap-2">
              <button
                type="button"
                onClick={closeAutomationForm}
                className="h-8 rounded-md px-3 text-sm text-text-300 hover:bg-control-hover"
              >
                {t.pluginCancel}
              </button>
              <button
                type="submit"
                disabled={isAutomationActioning || !canSaveAutomation}
                title={
                  !canSaveAutomation
                    ? t.automationSaveRequirements || 'Add title and prompt'
                    : undefined
                }
                className="h-8 rounded-md bg-accent px-3 text-sm text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-control disabled:text-text-500"
              >
                {t.automationSave || 'Save'}
              </button>
            </div>
          </div>
        </form>
      </aside>
    </section>
  );
}
