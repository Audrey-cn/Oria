import { useCallback, useEffect, useRef, useState } from 'react';
import { useConfirmStore } from '../../../shared/ui/GlobalConfirmDialog';
import {
  reconcileAutomationModelIdentity,
  resolveAutomationEnabledForSave,
  type AutomationFormState,
  type AutomationItem,
  type AutomationModelSource,
} from './types';

interface UseAutomationManagementOptions {
  enabled: boolean;
  serviceEnabled?: boolean;
  labels: Record<string, string>;
  sessionId?: string;
  modelSource?: AutomationModelSource | null;
}

const emptyAutomationForm: AutomationFormState = {
  id: '',
  name: '',
  description: '',
  command: '',
  agentPrompt: '',
  modelProvider: '',
  modelName: '',
  modelIntelligence: 'standard',
  modelSpeed: 'standard',
  modelThinkingMode: 'auto',
  enabled: true,
  schedule: 'manual',
  intervalMinutes: '60',
  cronExpression: '',
  rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
  heartbeat: '',
  triggers: [],
};

function projectAutomationForModelSource(
  item: AutomationItem,
  source: AutomationModelSource | null | undefined
): AutomationItem {
  if (source === undefined) return item;
  if (
    source !== null &&
    item.modelProvider &&
    item.modelName &&
    source.contains({ provider: item.modelProvider, model: item.modelName })
  ) {
    return item;
  }
  if (!item.modelProvider && !item.modelName) return item;
  return { ...item, modelProvider: undefined, modelName: undefined };
}

export function useAutomationManagement({
  enabled,
  serviceEnabled = true,
  labels: t,
  sessionId,
  modelSource,
}: UseAutomationManagementOptions) {
  const [automations, setAutomations] = useState<AutomationItem[]>([]);
  const [isAutomationFormOpen, setIsAutomationFormOpen] = useState(false);
  const [automationForm, setAutomationForm] = useState<AutomationFormState>(emptyAutomationForm);
  const [automationError, setAutomationError] = useState('');
  const [automationReadError, setAutomationReadError] = useState('');
  const [isAutomationInitialLoading, setIsAutomationInitialLoading] = useState(false);
  const [isAutomationStale, setIsAutomationStale] = useState(false);
  const [isAutomationActioning, setIsAutomationActioning] = useState(false);
  const [healthStatuses, setHealthStatuses] = useState<
    Record<string, 'healthy' | 'stale' | 'dead'>
  >({});
  const readGenerationRef = useRef(0);
  const hasLastGoodRegistryRef = useRef(false);

  const refreshHealthStatuses = useCallback(async (items: AutomationItem[], generation: number) => {
    const api = window.electronAPI?.automations;
    const healthResults: Record<string, 'healthy' | 'stale' | 'dead'> = {};
    for (const item of items) {
      if (item.heartbeat && api?.checkHealth) {
        try {
          healthResults[item.id] = await api.checkHealth(item.id);
        } catch {
          healthResults[item.id] = 'dead';
        }
      }
    }
    if (generation === readGenerationRef.current) setHealthStatuses(healthResults);
  }, []);

  const acceptRegistry = useCallback(
    (items: AutomationItem[], generation: number) => {
      if (generation !== readGenerationRef.current) return;
      hasLastGoodRegistryRef.current = true;
      setAutomations(items.map((item) => projectAutomationForModelSource(item, modelSource)));
      setAutomationReadError('');
      setIsAutomationInitialLoading(false);
      setIsAutomationStale(false);
      void refreshHealthStatuses(items, generation);
    },
    [modelSource, refreshHealthStatuses]
  );

  const refreshAutomations = useCallback(async () => {
    if (!serviceEnabled) return;
    const generation = readGenerationRef.current + 1;
    readGenerationRef.current = generation;
    if (!hasLastGoodRegistryRef.current) {
      setIsAutomationInitialLoading(true);
      setAutomationReadError('');
      setIsAutomationStale(false);
    }
    const api = window.electronAPI?.automations;
    if (!api?.list) {
      if (generation !== readGenerationRef.current) return;
      setAutomationReadError(t.pluginNoDesktop);
      setIsAutomationInitialLoading(false);
      setIsAutomationStale(hasLastGoodRegistryRef.current);
      return;
    }

    try {
      const registry = await api.list();
      acceptRegistry(registry.automations, generation);
    } catch (error) {
      if (generation !== readGenerationRef.current) return;
      setAutomationReadError(error instanceof Error ? error.message : t.automationFetchError);
      setIsAutomationInitialLoading(false);
      setIsAutomationStale(hasLastGoodRegistryRef.current);
    }
  }, [acceptRegistry, serviceEnabled, t.automationFetchError, t.pluginNoDesktop]);

  useEffect(() => {
    if (enabled) {
      void refreshAutomations();
    }
  }, [enabled, refreshAutomations]);

  useEffect(() => {
    if (!enabled || !serviceEnabled) return;
    const api = window.electronAPI?.automations;
    if (!api?.onUpdated) return;
    return api.onUpdated((registry) => {
      const generation = readGenerationRef.current + 1;
      readGenerationRef.current = generation;
      acceptRegistry(registry.automations, generation);
    });
  }, [acceptRegistry, enabled, serviceEnabled]);

  useEffect(() => {
    if (modelSource === undefined) return;
    setAutomationForm((current) => {
      const nextIdentity = modelSource
        ? reconcileAutomationModelIdentity(modelSource, {
            provider: current.modelProvider,
            model: current.modelName,
          })
        : { provider: '', model: '' };
      return current.modelProvider === nextIdentity.provider &&
        current.modelName === nextIdentity.model
        ? current
        : {
            ...current,
            modelProvider: nextIdentity.provider,
            modelName: nextIdentity.model,
          };
    });
  }, [modelSource]);

  const openAutomationForm = useCallback(
    (automation?: AutomationItem) => {
      const nextForm = !automation
        ? emptyAutomationForm
        : {
            id: automation.id,
            name: automation.name,
            description: automation.description,
            command: automation.command,
            agentPrompt: automation.agentPrompt || '',
            modelProvider: automation.modelProvider || '',
            modelName: automation.modelName || '',
            modelIntelligence: automation.modelIntelligence || 'standard',
            modelSpeed: automation.modelSpeed || 'standard',
            modelThinkingMode: automation.modelThinkingMode || 'auto',
            enabled: automation.enabled,
            schedule: automation.schedule,
            intervalMinutes: String(automation.intervalMinutes || 5),
            cronExpression: automation.cronExpression || '',
            rrule: automation.rrule || '',
            heartbeat: String(automation.heartbeat || ''),
            triggers: automation.triggers ?? [],
          };
      const identity =
        modelSource === undefined
          ? null
          : modelSource
            ? reconcileAutomationModelIdentity(modelSource, {
                provider: nextForm.modelProvider,
                model: nextForm.modelName,
              })
            : { provider: '', model: '' };
      setAutomationForm(
        identity
          ? { ...nextForm, modelProvider: identity.provider, modelName: identity.model }
          : nextForm
      );
      setIsAutomationFormOpen(true);
    },
    [modelSource]
  );

  const saveAutomation = useCallback(async () => {
    if (!serviceEnabled) {
      setAutomationError(t.pluginNoDesktop);
      return false;
    }
    const api = window.electronAPI?.automations;
    if (!api) {
      setAutomationError(t.pluginNoDesktop);
      return false;
    }

    if (modelSource === null) {
      setAutomationError(
        t.automationModelUnavailable || 'The model catalog is unavailable for this Profile.'
      );
      return false;
    }
    if (modelSource) {
      const selectedIdentity = {
        provider: automationForm.modelProvider,
        model: automationForm.modelName,
      };
      const exactOption = modelSource.options.some(
        (option) =>
          option.provider === selectedIdentity.provider && option.model === selectedIdentity.model
      );
      if (!exactOption || !modelSource.contains(selectedIdentity)) {
        setAutomationError(
          t.automationModelInvalid || 'Select a model from the current Profile catalog.'
        );
        return false;
      }
    }

    const prompt = automationForm.agentPrompt.trim();
    const fallbackCommand = prompt
      ? `echo ${JSON.stringify('Oria automation prompt queued for agent execution.')}`
      : '';
    const normalized = {
      name: automationForm.name.trim(),
      description: automationForm.description.trim(),
      command: automationForm.command.trim() || fallbackCommand,
      agentPrompt: prompt || undefined,
      modelProvider: automationForm.modelProvider || undefined,
      modelName: automationForm.modelName || undefined,
      modelIntelligence: automationForm.modelIntelligence,
      modelSpeed: automationForm.modelSpeed,
      modelThinkingMode: automationForm.modelThinkingMode,
      enabled: resolveAutomationEnabledForSave(automationForm),
      schedule: automationForm.schedule as 'manual' | 'interval' | 'cron' | 'rrule',
      intervalMinutes:
        automationForm.schedule === 'interval' ? Number(automationForm.intervalMinutes) : undefined,
      cronExpression:
        automationForm.schedule === 'cron' ? automationForm.cronExpression.trim() : undefined,
      rrule: automationForm.schedule === 'rrule' ? automationForm.rrule.trim() : undefined,
      heartbeat:
        automationForm.heartbeat && Number(automationForm.heartbeat) > 0
          ? Number(automationForm.heartbeat)
          : undefined,
      triggers: automationForm.triggers.length > 0 ? automationForm.triggers : undefined,
    };

    if (!normalized.name || (!normalized.command && !prompt)) {
      setAutomationError('Name and prompt are required');
      return false;
    }

    if (
      normalized.schedule === 'interval' &&
      (normalized.intervalMinutes === undefined ||
        !Number.isFinite(normalized.intervalMinutes) ||
        normalized.intervalMinutes <= 0)
    ) {
      setAutomationError('Please enter a valid interval (1~43200)');
      return false;
    }

    if (
      normalized.schedule === 'cron' &&
      (!normalized.cronExpression || normalized.cronExpression.trim().split(/\s+/).length !== 5)
    ) {
      setAutomationError('Please enter a valid cron expression (e.g. 0 9 * * 1-5)');
      return false;
    }

    if (
      normalized.schedule === 'rrule' &&
      (!normalized.rrule || !normalized.rrule.includes('FREQ='))
    ) {
      setAutomationError('Please enter a valid RRULE (e.g. FREQ=DAILY;BYHOUR=9)');
      return false;
    }

    try {
      setIsAutomationActioning(true);
      if (automationForm.id) {
        await api.update({ id: automationForm.id, ...normalized });
      } else {
        await api.add(normalized);
      }
      setAutomationError('');
      setIsAutomationFormOpen(false);
      await refreshAutomations();
      return true;
    } catch (error) {
      setAutomationError(error instanceof Error ? error.message : t.automationFetchError);
      return false;
    } finally {
      setIsAutomationActioning(false);
    }
  }, [automationForm, modelSource, refreshAutomations, serviceEnabled, t]);

  const setAutomationEnabled = useCallback(
    async (id: string, isEnabled: boolean) => {
      if (!serviceEnabled) {
        setAutomationError(t.pluginNoDesktop);
        return;
      }
      const api = window.electronAPI?.automations;
      if (!api?.setEnabled) {
        setAutomationError(t.pluginNoDesktop);
        return;
      }

      try {
        setIsAutomationActioning(true);
        await api.setEnabled(id, isEnabled);
        await refreshAutomations();
      } catch (error) {
        setAutomationError(error instanceof Error ? error.message : t.automationFetchError);
      } finally {
        setIsAutomationActioning(false);
      }
    },
    [refreshAutomations, serviceEnabled, t.automationFetchError, t.pluginNoDesktop]
  );

  const runAutomation = useCallback(
    async (id: string) => {
      if (!serviceEnabled) {
        setAutomationError(t.pluginNoDesktop);
        return;
      }
      const api = window.electronAPI?.automations;
      if (!api?.runNow) {
        setAutomationError(t.pluginNoDesktop);
        return;
      }
      if (!sessionId) {
        setAutomationError(
          t.automationWorkspaceRequired || 'Open a project task to run this automation.'
        );
        return;
      }

      try {
        setIsAutomationActioning(true);
        const next = await api.runNow(id, sessionId);
        setAutomations((current) =>
          current.map((item) =>
            item.id === next.id ? projectAutomationForModelSource(next, modelSource) : item
          )
        );
      } catch (error) {
        setAutomationError(error instanceof Error ? error.message : t.automationFetchError);
      } finally {
        setIsAutomationActioning(false);
      }
    },
    [
      modelSource,
      serviceEnabled,
      sessionId,
      t.automationFetchError,
      t.automationWorkspaceRequired,
      t.pluginNoDesktop,
    ]
  );

  const removeAutomation = useCallback(
    async (id: string) => {
      if (!serviceEnabled) {
        setAutomationError(t.pluginNoDesktop);
        return;
      }
      const api = window.electronAPI?.automations;
      if (!api?.remove) {
        setAutomationError(t.pluginNoDesktop);
        return;
      }
      if (!(await useConfirmStore.getState().showConfirm({ message: t.confirmDeleteAutomation }))) {
        return;
      }

      try {
        setIsAutomationActioning(true);
        await api.remove(id);
        await refreshAutomations();
      } catch (error) {
        setAutomationError(error instanceof Error ? error.message : t.automationFetchError);
      } finally {
        setIsAutomationActioning(false);
      }
    },
    [
      refreshAutomations,
      serviceEnabled,
      t.automationFetchError,
      t.confirmDeleteAutomation,
      t.pluginNoDesktop,
    ]
  );

  const checkHealth = useCallback(
    async (id: string) => {
      if (!serviceEnabled) return;
      const api = window.electronAPI?.automations;
      if (!api?.checkHealth) return;
      try {
        const status = await api.checkHealth(id);
        setHealthStatuses((current) => ({ ...current, [id]: status }));
      } catch {
        setHealthStatuses((current) => ({ ...current, [id]: 'dead' }));
      }
    },
    [serviceEnabled]
  );

  return {
    automations,
    automationError,
    automationReadError,
    isAutomationInitialLoading:
      enabled && !hasLastGoodRegistryRef.current && !automationReadError
        ? true
        : isAutomationInitialLoading,
    isAutomationStale,
    retryAutomations: refreshAutomations,
    isAutomationFormOpen,
    setIsAutomationFormOpen,
    automationForm,
    setAutomationForm,
    isAutomationActioning,
    setAutomationError,
    openAutomationForm,
    saveAutomation,
    runAutomation,
    removeAutomation,
    setAutomationEnabled,
    healthStatuses,
    checkHealth,
  };
}
