import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Button, Select } from '../../../shared/ui';
import { isUnavailableCatalogStandIn } from '@/shared/lib/oria-core/modelCatalogIdentity';
import type { PublicOriaCoreModelProvider } from './OriaCoreModelCenterHelpers';

type FallbackModel = { provider: string; model: string };

/** Native fallback order belongs to this Profile; choices come from the shared library. */
export function OriaCoreFallbackModelsControl({
  selectedProfile,
  providers,
  language,
  disabled,
}: {
  selectedProfile: string | null;
  providers: readonly PublicOriaCoreModelProvider[];
  language: 'en' | 'zh';
  disabled: boolean;
}) {
  const [models, setModels] = useState<FallbackModel[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState<'load' | 'save' | null>(null);
  const generationRef = useRef(0);
  const busyRef = useRef(true);
  const profileRef = useRef(selectedProfile);
  profileRef.current = selectedProfile;

  const load = useCallback(async () => {
    const generation = ++generationRef.current;
    busyRef.current = true;
    setPending(true);
    setLoaded(false);
    setModels([]);
    setError(null);
    try {
      const next = await window.electronAPI.oriaCore.getFallbackModels({
        profile: selectedProfile,
      });
      if (generation !== generationRef.current || profileRef.current !== selectedProfile) return;
      setModels(next);
      setLoaded(true);
    } catch {
      if (generation !== generationRef.current || profileRef.current !== selectedProfile) return;
      setError('load');
    } finally {
      if (generation === generationRef.current && profileRef.current === selectedProfile) {
        busyRef.current = false;
        setPending(false);
      }
    }
  }, [selectedProfile]);

  useEffect(() => {
    void load();
    return () => {
      generationRef.current += 1;
    };
  }, [load]);

  const save = async (next: FallbackModel[]) => {
    if (disabled || busyRef.current || !loaded || next.length > 3) return;
    const generation = ++generationRef.current;
    const owner = selectedProfile;
    busyRef.current = true;
    setPending(true);
    setError(null);
    try {
      await window.electronAPI.oriaCore.setFallbackModels({ profile: owner, models: next });
      if (generation === generationRef.current && profileRef.current === owner) setModels(next);
    } catch {
      if (generation === generationRef.current && profileRef.current === owner) setError('save');
    } finally {
      if (generation === generationRef.current && profileRef.current === owner) {
        busyRef.current = false;
        setPending(false);
      }
    }
  };

  const choices = providers
    .filter((provider) => provider.configured && provider.slug.toLowerCase() !== 'auto')
    .map((provider) => ({
      ...provider,
      models: provider.models.filter((model) => !isUnavailableCatalogStandIn(model)),
    }))
    .filter((provider) => provider.models.length > 0);
  const nextRoute = choices
    .flatMap((provider) =>
      provider.models.map((model) => ({ provider: provider.slug, model: model.model }))
    )
    .find(
      (route) =>
        !models.some((model) => model.provider === route.provider && model.model === route.model)
    );
  const controlsDisabled = disabled || pending || !loaded;
  const label = language === 'zh' ? '备用模型（Fallback）' : 'Fallback models';
  const move = (index: number, offset: number) => {
    const next = [...models];
    const target = index + offset;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    void save(next);
  };

  return (
    <div
      data-oria-core-fallback-models
      aria-busy={pending}
      className="mt-3 space-y-2 border-t border-[var(--oria-border-hairline)] pt-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-text-400">{label}</span>
        <Button
          data-fallback-add
          variant="ghost"
          size="sm"
          disabled={controlsDisabled || models.length >= 3 || !nextRoute}
          onClick={() => nextRoute && void save([...models, nextRoute])}
        >
          <Plus size={13} aria-hidden />
          {language === 'zh' ? '添加备用' : 'Add fallback'}
        </Button>
      </div>
      {models.map((route, index) => {
        const provider = choices.find((entry) => entry.slug === route.provider);
        const providerOptions = choices.map((entry) => ({ value: entry.slug, label: entry.name }));
        if (!provider)
          providerOptions.push({
            value: route.provider,
            label: `${route.provider} (${language === 'zh' ? '不可用' : 'unavailable'})`,
          });
        const modelOptions = (provider?.models ?? []).map((model) => ({
          value: model.model,
          label: model.name,
        }));
        if (!modelOptions.some((option) => option.value === route.model))
          modelOptions.push({
            value: route.model,
            label: `${route.model} (${language === 'zh' ? '不可用' : 'unavailable'})`,
          });
        const replace = (replacement: FallbackModel) =>
          void save(models.map((entry, slot) => (slot === index ? replacement : entry)));
        return (
          <div
            key={index}
            data-fallback-index={index}
            className="grid items-center gap-2 grid-cols-[auto_minmax(0,1fr)_auto] sm:grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)_auto]"
          >
            <span className="text-[11px] tabular-nums text-text-500">{index + 1}</span>
            <Select
              id={`oria-core-fallback-${index}-provider`}
              aria-label={`${label} ${index + 1} · ${language === 'zh' ? '服务商' : 'Provider'}`}
              value={route.provider}
              options={providerOptions}
              disabled={controlsDisabled}
              onChange={(slug) => {
                const next = choices.find((entry) => entry.slug === slug);
                if (next) replace({ provider: next.slug, model: next.models[0].model });
              }}
            />
            <div className="col-start-2 min-w-0 sm:col-start-auto">
              <Select
                id={`oria-core-fallback-${index}-model`}
                aria-label={`${label} ${index + 1} · ${language === 'zh' ? '模型' : 'Model'}`}
                value={route.model}
                options={modelOptions}
                disabled={controlsDisabled || !provider}
                onChange={(model) => {
                  if (provider?.models.some((entry) => entry.model === model))
                    replace({ provider: route.provider, model });
                }}
              />
            </div>
            <div className="col-start-3 row-start-1 row-span-2 flex items-center gap-0.5 sm:col-start-auto sm:row-span-1">
              <Button
                data-fallback-move-up={index}
                variant="ghost"
                size="sm"
                aria-label={`${language === 'zh' ? '上移备用模型' : 'Move fallback up'} ${index + 1}`}
                disabled={controlsDisabled || index === 0}
                onClick={() => move(index, -1)}
              >
                <ArrowUp size={13} aria-hidden />
              </Button>
              <Button
                data-fallback-move-down={index}
                variant="ghost"
                size="sm"
                aria-label={`${language === 'zh' ? '下移备用模型' : 'Move fallback down'} ${index + 1}`}
                disabled={controlsDisabled || index === models.length - 1}
                onClick={() => move(index, 1)}
              >
                <ArrowDown size={13} aria-hidden />
              </Button>
              <Button
                data-fallback-remove={index}
                variant="ghost"
                size="sm"
                aria-label={`${language === 'zh' ? '移除备用模型' : 'Remove fallback'} ${index + 1}`}
                disabled={controlsDisabled}
                onClick={() => void save(models.filter((_, slot) => slot !== index))}
              >
                <Trash2 size={13} aria-hidden />
              </Button>
            </div>
          </div>
        );
      })}
      {error ? (
        <p role="alert" className="text-xs text-text-400">
          {error === 'load'
            ? language === 'zh'
              ? '备用模型暂时无法加载，请重试。'
              : 'Could not load fallback models. Please retry.'
            : language === 'zh'
              ? '备用模型未保存，请重试。'
              : 'Fallback models were not saved. Please retry.'}
        </p>
      ) : null}
      {!loaded && !pending ? (
        <Button variant="ghost" size="sm" disabled={disabled} onClick={() => void load()}>
          {language === 'zh' ? '重试' : 'Retry'}
        </Button>
      ) : null}
    </div>
  );
}
