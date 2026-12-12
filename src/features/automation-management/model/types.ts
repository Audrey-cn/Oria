import { createContext, createElement, useContext, type PropsWithChildren } from 'react';
import type { ModelPreferences } from '../../../types';

export interface AutomationModelIdentity {
  provider: string;
  model: string;
}

export interface AutomationModelOption extends AutomationModelIdentity {
  name: string;
  providerName: string;
}

export interface AutomationModelSource {
  profile: string | null;
  current: AutomationModelIdentity;
  options: readonly AutomationModelOption[];
  contains(identity: AutomationModelIdentity): boolean;
}

export type OriaCoreAuxiliaryModelSlot = 'compression' | 'vision' | 'other';

export interface OriaCoreAuxiliaryModelSource {
  profile: string | null;
  optionsFor(slot: OriaCoreAuxiliaryModelSlot): readonly AutomationModelOption[];
  contains(slot: OriaCoreAuxiliaryModelSlot, identity: AutomationModelIdentity): boolean;
}

interface OriaCoreModelCatalogPort {
  profile: string | null;
  current: AutomationModelIdentity;
  providers: readonly {
    slug: string;
    name: string;
    configured: boolean;
    models: readonly {
      provider: string;
      model: string;
      name: string;
    }[];
  }[];
}

const applicationPrivateProviderPattern = /^openai-compatible-\d+$/u;

function exactIdentityKey(identity: AutomationModelIdentity): string {
  return `${identity.provider}\u0000${identity.model}`;
}

function isCanonicalOriaCoreIdentity(identity: AutomationModelIdentity): boolean {
  return (
    identity.provider.trim() === identity.provider &&
    identity.provider.length > 0 &&
    identity.model.trim() === identity.model &&
    identity.model.length > 0 &&
    !applicationPrivateProviderPattern.test(identity.provider)
  );
}

export function createOriaCoreAutomationModelSource(
  catalog: OriaCoreModelCatalogPort
): AutomationModelSource {
  const options = catalog.providers
    .filter((provider) => provider.configured)
    .flatMap((provider) =>
      provider.models.map((model) => {
        if (model.provider !== provider.slug) {
          throw new Error('Oria Core automation catalog contains a mismatched provider identity.');
        }
        return {
          provider: model.provider,
          model: model.model,
          name: model.name,
          providerName: provider.name,
        };
      })
    );
  const identities = new Set<string>();
  for (const option of options) {
    if (!isCanonicalOriaCoreIdentity(option)) {
      throw new Error('Oria Core automation catalog contains a non-canonical model identity.');
    }
    const key = exactIdentityKey(option);
    if (identities.has(key)) {
      throw new Error('Oria Core automation catalog contains a duplicate model identity.');
    }
    identities.add(key);
  }
  if (
    !isCanonicalOriaCoreIdentity(catalog.current) ||
    !identities.has(exactIdentityKey(catalog.current))
  ) {
    throw new Error('Oria Core automation catalog current model is unavailable.');
  }
  return {
    profile: catalog.profile,
    current: { ...catalog.current },
    options,
    contains: (identity) =>
      isCanonicalOriaCoreIdentity(identity) && identities.has(exactIdentityKey(identity)),
  };
}

export function reconcileAutomationModelIdentity(
  source: AutomationModelSource,
  identity: AutomationModelIdentity
): AutomationModelIdentity {
  return source.contains(identity) ? identity : source.current;
}

export function readOriaCoreAuxiliaryModelOptions(
  source: OriaCoreAuxiliaryModelSource | null,
  slot: OriaCoreAuxiliaryModelSlot
): readonly AutomationModelOption[] {
  return source?.optionsFor(slot) ?? [];
}

const AutomationModelSourceContext = createContext<AutomationModelSource | null | undefined>(
  undefined
);

export function AutomationModelSourceProvider({
  source,
  children,
}: PropsWithChildren<{ source: AutomationModelSource | null }>) {
  return createElement(AutomationModelSourceContext.Provider, { value: source }, children);
}

export function useAutomationModelSource(): AutomationModelSource | null | undefined {
  return useContext(AutomationModelSourceContext);
}

export type AutomationModelStrategyPreset = 'balanced' | 'fast' | 'deep';

export function automationModelStrategyPreset(
  preferences: ModelPreferences
): AutomationModelStrategyPreset {
  if (
    preferences.intelligence === 'standard' &&
    preferences.speed === 'fast' &&
    preferences.thinking === 'auto'
  ) {
    return 'fast';
  }
  if (
    preferences.intelligence === 'high' &&
    preferences.speed === 'standard' &&
    preferences.thinking === 'on'
  ) {
    return 'deep';
  }
  return 'balanced';
}

export function automationModelStrategyLabel(
  labels: {
    balancedStrategy: string;
    fastStrategy: string;
    deepStrategy: string;
  },
  preset: AutomationModelStrategyPreset
) {
  if (preset === 'fast') return labels.fastStrategy;
  if (preset === 'deep') return labels.deepStrategy;
  return labels.balancedStrategy;
}

export type AutomationTrigger =
  | {
      kind: 'inbox-status';
      status: 'todo' | 'in-progress' | 'needs-review' | 'done';
      itemTypes?: string[];
    }
  | { kind: 'file-change'; path: string; events?: Array<'add' | 'change' | 'unlink'> }
  | { kind: 'session-end'; sessionId?: string };

export type AutomationStatus =
  'pending' | 'running' | 'success' | 'error' | 'interrupted' | 'needs-review';

export interface AutomationItem {
  id: string;
  name: string;
  description: string;
  command: string;
  agentPrompt?: string;
  modelProvider?: string;
  modelName?: string;
  modelIntelligence?: 'standard' | 'high';
  modelSpeed?: 'standard' | 'fast';
  modelThinkingMode?: 'auto' | 'on';
  enabled: boolean;
  schedule: 'manual' | 'interval' | 'cron' | 'rrule';
  intervalMinutes?: number;
  cronExpression?: string;
  rrule?: string;
  heartbeat?: number;
  lastHeartbeatAt?: string;
  createdAt: string;
  updatedAt: string;
  nextRunAt?: string;
  status: AutomationStatus;
  recoveryPolicy?: 'needs-review' | 'retry-safe';
  lastRunAt?: string;
  lastOutput?: string;
  lastError?: string;
  lastErrorCode?: string;
  lastAuthorizationReason?: string;
  runHistory?: Array<{
    id: string;
    attempt?: number;
    source?: 'manual' | 'schedule' | 'event' | 'recovery';
    recoveryPolicy?: 'needs-review' | 'retry-safe';
    startedAt: string;
    finishedAt?: string;
    status: AutomationStatus;
    output?: string;
    error?: string;
    errorCode?: string;
    authorizationReason?: string;
    retryOfRunId?: string;
  }>;
  triggers?: AutomationTrigger[];
}

export interface AutomationFormState {
  id: string;
  name: string;
  description: string;
  command: string;
  agentPrompt: string;
  modelProvider: string;
  modelName: string;
  modelIntelligence: 'standard' | 'high';
  modelSpeed: 'standard' | 'fast';
  modelThinkingMode: 'auto' | 'on';
  enabled: boolean;
  schedule: 'manual' | 'interval' | 'cron' | 'rrule';
  intervalMinutes: string;
  cronExpression: string;
  rrule: string;
  heartbeat: string;
  triggers: AutomationTrigger[];
}

export function requiresUnattendedAuthorization(
  form: Pick<AutomationFormState, 'schedule'> &
    Partial<Pick<AutomationFormState, 'agentPrompt' | 'triggers'>>
): boolean {
  return form.schedule !== 'manual' || Boolean(form.triggers?.length);
}

export function resolveAutomationEnabledForSave(
  form: Pick<AutomationFormState, 'agentPrompt' | 'schedule' | 'enabled'> &
    Partial<Pick<AutomationFormState, 'triggers'>>
): boolean {
  return requiresUnattendedAuthorization(form) ? false : form.enabled;
}
