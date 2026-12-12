import { Check, Search } from 'lucide-react';
import { useState } from 'react';
import { visibleProviderModels } from '../lib/modelDiscoveryFilter';
import { readModelCuration, useModelCurationRevision } from '../lib/modelCurationPreferences';

type Provider = Awaited<
  ReturnType<ElectronAPI['oriaCore']['listModelOptions']>
>['providers'][number];
type Model = Provider['models'][number];
type Identity = Pick<Model, 'provider' | 'model'>;

export const MODEL_CHOICE_PANEL_CLASS =
  'flex max-h-[min(420px,60vh)] w-[340px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-[10px] border border-border-subtle surface-floating shadow-popover';

export function ModelChoiceList({
  providers,
  available = [],
  current,
  language,
  disabled,
  onSelect,
  onOnce,
  onSearch,
  onConnect,
}: {
  providers: readonly Provider[];
  available?: readonly Provider[];
  current: Identity | null;
  language: 'en' | 'zh';
  disabled: boolean;
  onSelect(model: Model): void;
  onOnce?(model: Model): void;
  onSearch?(): void;
  onConnect?(provider: Provider): void;
}) {
  const zh = language === 'zh';
  const [query, setQuery] = useState('');
  useModelCurationRevision();
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const matches = (...fields: string[]) =>
    fields.some((field) => field.toLocaleLowerCase().includes(normalizedQuery));
  const groups = providers
    .filter(({ configured }) => configured)
    .map((provider) => ({
      provider,
      models: visibleProviderModels(provider, readModelCuration(provider.slug).enabled),
    }))
    .filter(({ models }) => models.length > 0);
  const activeProvider = providers.find(({ slug }) => slug === current?.provider);
  const activeModel = activeProvider?.models.find(
    (model) => model.provider === current?.provider && model.model === current?.model
  );
  const activeEnabled = activeModel && groups.some(({ models }) => models.includes(activeModel));
  const unavailableLabel = zh ? '当前目录中不可用' : 'Unavailable in the current catalog';
  const row = (
    identity: Identity,
    providerName: string,
    model: Model | undefined,
    pinned: boolean
  ) => {
    const key = `${identity.provider}\u0000${identity.model}`;
    const unavailable = !model;
    return (
      <div key={key} className="group flex items-center gap-1">
        <button
          type="button"
          role="menuitemradio"
          aria-checked={pinned}
          aria-label={`${zh ? '模型' : 'Model'} ${identity.model}${unavailable ? ` (${unavailableLabel})` : ''}`}
          data-model-menu-item
          data-oria-core-model-option={key}
          disabled={disabled || unavailable}
          onClick={() => model && onSelect(model)}
          className={`flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs ${pinned ? 'bg-control-active text-text-100' : 'text-text-300 hover:bg-control-hover'} disabled:opacity-60`}
        >
          <span className="flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden="true">
            {pinned ? <Check size={13} /> : null}
          </span>
          <span className="min-w-0 flex-1 truncate font-mono">{identity.model}</span>
          {pinned ? (
            <span
              className="max-w-[40%] truncate text-[10px] text-text-500"
              title={unavailable ? unavailableLabel : providerName}
            >
              {unavailable ? unavailableLabel : providerName}
            </span>
          ) : null}
        </button>
        {model && onOnce && !pinned ? (
          <button
            type="button"
            data-oria-core-model-once={key}
            disabled={disabled}
            aria-label={
              zh ? `仅下一条使用 ${identity.model}` : `Use ${identity.model} for next message only`
            }
            onClick={() => onOnce(model)}
            className="rounded px-1.5 py-1 text-[10px] text-text-400 opacity-0 group-hover:opacity-100 focus:opacity-100"
          >
            1×
          </button>
        ) : null}
      </div>
    );
  };
  return (
    <>
      {groups.reduce((total, group) => total + group.models.length, 0) >= 8 ? (
        <label className="relative m-2 block shrink-0">
          <Search
            size={13}
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-500"
          />
          <input
            type="search"
            aria-label={zh ? '搜索模型' : 'Search models'}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              if (event.target.value.trim()) onSearch?.();
            }}
            className="h-8 w-full rounded-md border border-border bg-control pl-8 pr-2 text-xs text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
          />
        </label>
      ) : null}
      {current ? (
        <div className="shrink-0 border-b border-border-subtle p-1" data-model-choice-pinned>
          {row(
            current,
            activeProvider?.name ?? current.provider,
            activeEnabled ? activeModel : undefined,
            true
          )}
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto p-1">
        {groups.length === 0 && (
          <p className="px-3 py-2 text-xs text-text-400">
            {zh ? '尚未连接模型，请先添加服务商' : 'No models connected yet'}
          </p>
        )}
        {groups.map(({ provider, models }) => {
          const visible = models.filter(
            (model) =>
              !(model.provider === current?.provider && model.model === current?.model) &&
              matches(model.model, model.name, provider.name, provider.slug)
          );
          if (!visible.length) return null;
          return (
            <div key={provider.slug} role="group" aria-label={provider.name}>
              <div className="px-2 pb-0.5 pt-2 text-[10px] font-medium uppercase text-text-500">
                {provider.name}
              </div>
              {visible.map((model) => row(model, provider.name, model, false))}
            </div>
          );
        })}
        {normalizedQuery
          ? available
              .filter(
                (provider) =>
                  !provider.configured &&
                  matches(
                    provider.name,
                    provider.slug,
                    ...provider.models.flatMap((model) => [model.model, model.name])
                  )
              )
              .map((provider) => (
                <button
                  key={provider.slug}
                  type="button"
                  role="menuitem"
                  data-oria-core-provider-unconfigured={provider.slug}
                  disabled={!onConnect}
                  onClick={() => onConnect?.(provider)}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-2 text-left text-xs text-text-400 hover:bg-control-hover"
                >
                  <span className="truncate">{provider.name}</span>
                  <span className="shrink-0 text-[10px]">
                    {zh ? '未连接 · 去连接' : 'Not connected · Connect'}
                  </span>
                </button>
              ))
          : null}
      </div>
    </>
  );
}
