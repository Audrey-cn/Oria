import { useEffect, useMemo, useState } from 'react';
import {
  MODEL_LABELS,
  PROVIDER_LABELS,
  getProviderModelItems,
  isComposerSelectableProvider,
  loadProviderCards,
  type ProviderCardItem,
} from '../../../shared/ui/modelSelectorData';
import type { AppSettings } from '../../../types';
import type { AutomationModelOption, AutomationModelSource } from './types';

function providerName(card: ProviderCardItem): string {
  const kind = card.providerType || card.providerId;
  return (
    card.displayName || PROVIDER_LABELS[kind] || PROVIDER_LABELS[card.providerId] || card.providerId
  );
}

function optionsFromCards(cards: readonly ProviderCardItem[]): AutomationModelOption[] {
  const seen = new Set<string>();
  const options: AutomationModelOption[] = [];
  for (const card of cards) {
    for (const model of getProviderModelItems(card)) {
      const key = `${card.providerId}\u0000${model.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      options.push({
        provider: card.providerId,
        model: model.id,
        name: model.name || MODEL_LABELS[model.id] || model.id,
        providerName: providerName(card),
      });
    }
  }
  return options;
}

export function useLegacyAutomationModelSource(
  appSettings: Pick<AppSettings, 'modelProvider' | 'modelName'>,
  enabled: boolean
): AutomationModelSource {
  const current = useMemo(
    () => ({ provider: appSettings.modelProvider, model: appSettings.modelName }),
    [appSettings.modelName, appSettings.modelProvider]
  );
  const [loadedOptions, setLoadedOptions] = useState<AutomationModelOption[]>([]);

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    void loadProviderCards(current.provider).then((cards) => {
      if (disposed) return;
      setLoadedOptions(
        optionsFromCards(
          cards.filter((card) => isComposerSelectableProvider(card, current.provider))
        )
      );
    });
    return () => {
      disposed = true;
    };
  }, [current.provider, enabled]);

  return useMemo(() => {
    const currentKey = `${current.provider}\u0000${current.model}`;
    const options = loadedOptions.some(
      (option) => `${option.provider}\u0000${option.model}` === currentKey
    )
      ? loadedOptions
      : [
          {
            ...current,
            name: MODEL_LABELS[current.model] || current.model,
            providerName: PROVIDER_LABELS[current.provider] || current.provider,
          },
          ...loadedOptions,
        ];
    const identities = new Set(options.map((option) => `${option.provider}\u0000${option.model}`));
    return {
      profile: null,
      current,
      options,
      contains: (identity) => identities.has(`${identity.provider}\u0000${identity.model}`),
    };
  }, [current, loadedOptions]);
}
