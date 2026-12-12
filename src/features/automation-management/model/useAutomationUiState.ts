import { useEffect, useMemo, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { AppSettings } from '../../../types';
import type { AutomationFormState, AutomationItem, AutomationModelSource } from './types';
import { automationTemplates, type AutomationTemplate } from '../data/scheduleUtils';
import type { PopoverAnchor, ToolbarMenuId } from '../ui/CompactToolbarControls';
import { useEscapeDismissLayer } from '../../../shared/hooks/useEscapeDismissLayer';

export interface AutomationUiStateOptions {
  t: Record<string, string>;
  appSettings: AppSettings;
  automations: AutomationItem[];
  setIsAutomationFormOpen: Dispatch<SetStateAction<boolean>>;
  automationForm: AutomationFormState;
  setAutomationForm: Dispatch<SetStateAction<AutomationFormState>>;
  setAutomationError: Dispatch<SetStateAction<string>>;
  openAutomationForm: (automation?: AutomationItem) => void;
  saveAutomation: () => Promise<boolean>;
  modelSource?: AutomationModelSource | null;
  onCreateWithChat?: (prompt: string) => void | Promise<void>;
}

export function helpPopoverAnchorFromTrigger(
  trigger: HTMLElement,
  popoverWidth: number
): PopoverAnchor {
  const rect = trigger.getBoundingClientRect();
  const margin = 16;
  const idealRight = window.innerWidth - rect.left + 8;
  const maxRight = Math.max(margin, window.innerWidth - popoverWidth - margin);

  return {
    right: Math.min(maxRight, Math.max(margin, idealRight)),
    bottom: Math.max(12, window.innerHeight - rect.top + 4),
  };
}

export function useAutomationUiState({
  t,
  appSettings,
  automations,
  setIsAutomationFormOpen,
  automationForm,
  setAutomationForm,
  setAutomationError,
  openAutomationForm,
  saveAutomation,
  modelSource,
  onCreateWithChat,
}: AutomationUiStateOptions) {
  const [selectedAutomationId, setSelectedAutomationId] = useState<string | null>(null);
  const [rowMenuId, setRowMenuId] = useState<string | null>(null);
  const [scheduleMenuOpen, setScheduleMenuOpen] = useState(false);
  const [toolbarMenuId, setToolbarMenuId] = useState<ToolbarMenuId | null>(null);
  const [isCreateMenuOpen, setIsCreateMenuOpen] = useState(false);
  const [isTemplateBrowserOpen, setIsTemplateBrowserOpen] = useState(false);
  const [isManualComposerOpen, setIsManualComposerOpen] = useState(false);
  const [helpAnchor, setHelpAnchor] = useState<PopoverAnchor | null>(null);

  const activeAutomations = useMemo(
    () => automations.filter((item) => item.enabled),
    [automations]
  );
  const pausedAutomations = useMemo(
    () => automations.filter((item) => !item.enabled),
    [automations]
  );
  const selectedAutomation = useMemo(
    () => automations.find((item) => item.id === selectedAutomationId) ?? automations[0] ?? null,
    [automations, selectedAutomationId]
  );
  const canSaveAutomation =
    automationForm.name.trim().length > 0 &&
    (automationForm.agentPrompt.trim().length > 0 || automationForm.description.trim().length > 0);

  const closeAutomationForm = () => {
    setIsAutomationFormOpen(false);
    setAutomationError('');
  };

  useEffect(() => {
    if (selectedAutomationId && automations.some((item) => item.id === selectedAutomationId)) {
      return;
    }
    setSelectedAutomationId(automations[0]?.id ?? null);
  }, [automations, selectedAutomationId]);

  useEffect(() => {
    if (!rowMenuId) return;

    const closeMenu = () => setRowMenuId(null);
    window.addEventListener('click', closeMenu);
    return () => {
      window.removeEventListener('click', closeMenu);
    };
  }, [rowMenuId]);

  useEscapeDismissLayer({
    enabled: Boolean(rowMenuId),
    onDismiss: () => setRowMenuId(null),
    priority: 80,
  });

  useEffect(() => {
    if (scheduleMenuOpen || toolbarMenuId) {
      setHelpAnchor(null);
    }
  }, [scheduleMenuOpen, toolbarMenuId]);

  useEffect(() => {
    if (!scheduleMenuOpen && !toolbarMenuId) return;

    const closeMenu = () => {
      setScheduleMenuOpen(false);
      setToolbarMenuId(null);
    };
    window.addEventListener('click', closeMenu);
    return () => {
      window.removeEventListener('click', closeMenu);
    };
  }, [scheduleMenuOpen, toolbarMenuId]);

  useEscapeDismissLayer({
    enabled: scheduleMenuOpen || Boolean(toolbarMenuId),
    onDismiss: () => {
      setScheduleMenuOpen(false);
      setToolbarMenuId(null);
    },
    priority: 80,
  });

  useEffect(() => {
    if (!isCreateMenuOpen) return;

    const closeMenu = () => setIsCreateMenuOpen(false);
    window.addEventListener('click', closeMenu);
    return () => {
      window.removeEventListener('click', closeMenu);
    };
  }, [isCreateMenuOpen]);

  useEscapeDismissLayer({
    enabled: isCreateMenuOpen,
    onDismiss: () => setIsCreateMenuOpen(false),
    priority: 80,
  });

  const selectAutomation = (item: AutomationItem) => {
    setSelectedAutomationId(item.id);
    setIsAutomationFormOpen(false);
    setAutomationError('');
  };

  const editAutomation = (item: AutomationItem) => {
    setSelectedAutomationId(item.id);
    openAutomationForm(item);
    setAutomationError('');
  };

  const openManualComposer = (template?: AutomationTemplate) => {
    const initialModel =
      modelSource === null
        ? { provider: '', model: '' }
        : (modelSource?.current ?? {
            provider: appSettings.modelProvider,
            model: appSettings.modelName,
          });
    setSelectedAutomationId(null);
    setAutomationError('');
    setIsAutomationFormOpen(false);
    setAutomationForm((current: AutomationFormState) => ({
      ...current,
      id: '',
      name: template ? t[template.nameKey] || template.nameFallback : '',
      description: template ? t[template.promptKey] || template.promptFallback : '',
      command: '',
      agentPrompt: template ? t[template.promptKey] || template.promptFallback : '',
      modelProvider: initialModel.provider,
      modelName: initialModel.model,
      modelIntelligence: appSettings.modelIntelligence,
      modelSpeed: appSettings.modelSpeed,
      modelThinkingMode: appSettings.modelThinkingMode,
      enabled: true,
      schedule: template?.schedule ?? 'manual',
      intervalMinutes: '60',
      cronExpression: template?.cronExpression ?? '',
      rrule: template?.rrule ?? 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      heartbeat: '',
    }));
    setIsCreateMenuOpen(false);
    setIsTemplateBrowserOpen(false);
    setHelpAnchor(null);
    setIsManualComposerOpen(true);
  };

  const createAutomationFromTemplate = (template: AutomationTemplate) => {
    openManualComposer(template);
  };

  const startCreateWithChat = () => {
    setIsCreateMenuOpen(false);
    setIsManualComposerOpen(false);
    setHelpAnchor(null);
    const prompt =
      t.automationChatCreatePrompt ||
      [
        '帮我通过聊天创建一个自动化。',
        '请按 Oria 自动化的创建流程，先确认：自动化名称、要定期执行的任务、运行频率、运行项目、使用模型和推理策略。',
        '信息完整后，请调用自动化保存能力，把它加入自动化列表，并告诉我下一次运行时间。',
      ].join('\n');
    void onCreateWithChat?.(prompt);
  };

  const closeManualComposer = () => setIsManualComposerOpen(false);

  const saveManualComposer = async () => {
    const saved = await saveAutomation();
    if (saved) {
      setIsManualComposerOpen(false);
    }
  };

  const quickTemplates = [
    automationTemplates[0],
    automationTemplates[1],
    automationTemplates[3],
  ].filter(Boolean);

  return {
    selectedAutomationId,
    selectedAutomation,
    activeAutomations,
    pausedAutomations,
    canSaveAutomation,
    rowMenuId,
    setRowMenuId,
    scheduleMenuOpen,
    setScheduleMenuOpen,
    toolbarMenuId,
    setToolbarMenuId,
    isCreateMenuOpen,
    setIsCreateMenuOpen,
    isTemplateBrowserOpen,
    setIsTemplateBrowserOpen,
    isManualComposerOpen,
    setIsManualComposerOpen,
    helpAnchor,
    setHelpAnchor,
    closeAutomationForm,
    selectAutomation,
    editAutomation,
    openManualComposer,
    createAutomationFromTemplate,
    startCreateWithChat,
    closeManualComposer,
    saveManualComposer,
    quickTemplates,
  };
}
