import { useEffect, useState } from 'react';
import { sanitizeBrandDisplayText } from '../../../shared/brand';
import {
  readModelCuration,
  useModelCurationRevision,
} from '../../../shared/lib/modelCurationPreferences';
import {
  classifyDiscoveredModel,
  visibleProviderModels,
} from '../../../shared/lib/modelDiscoveryFilter';
import { Button, Select, SettingsRow } from '../../../shared/ui';

type Catalog = Awaited<ReturnType<ElectronAPI['oriaCore']['listModelOptions']>>;
type Props = {
  language: 'zh' | 'en';
  value: string;
  onChange: (id: string) => void;
  onOpenModels?: () => void;
};

// Both scheduled and manual Dream calls use the default profile's provider.
// A model from a different provider would be sent to the wrong endpoint.
export function DreamModelSelect({ language, value, onChange, onOpenModels }: Props) {
  const zh = language === 'zh';
  const title = zh ? '灵感模型' : 'Dream model';
  const [catalog, setCatalog] = useState<Catalog | null>();
  const [revision, setRevision] = useState(0);
  useModelCurationRevision();
  useEffect(() => {
    let active = true;
    const load = async () => {
      const next = await window.electronAPI?.oriaCore?.listModelOptions?.({
        profile: null,
        explicitOnly: true,
      });
      if (active) setCatalog(next?.profile === null ? next : null);
    };
    const invalidate = (event: Event) => {
      const domains: unknown = (event as CustomEvent).detail;
      if (Array.isArray(domains) && domains.some((d) => d === 'profiles' || d === 'config')) {
        setRevision((i) => i + 1);
      }
    };
    void load().catch(() => {
      if (active) setCatalog(null);
    });
    window.addEventListener('oria-core:invalidated', invalidate);
    return () => {
      active = false;
      window.removeEventListener('oria-core:invalidated', invalidate);
    };
  }, [revision]);

  const provider = catalog?.providers.find(
    (p) => p.configured && p.slug === catalog.current?.provider
  );
  const models = provider
    ? visibleProviderModels(provider, readModelCuration(provider.slug).enabled).filter(
        (m) => classifyDiscoveredModel(m.model).category !== 'non-chat'
      )
    : [];
  const names = new Map(
    models.map((m) => [m.model, sanitizeBrandDisplayText(m.name || m.model, language)])
  );
  const current = catalog?.current?.model;
  const follow = zh ? '跟随默认模型' : 'Use default model';
  const selected = value.trim();
  const missing = !!selected && !names.has(selected);
  const options = [
    { value: '', label: current ? follow + ' · ' + (names.get(current) || current) : follow },
  ];
  if (missing)
    options.push({ value: selected, label: (zh ? '已保存' : 'Saved') + ' · ' + selected });
  for (const [id, name] of names) options.push({ value: id, label: name });
  let description: string;
  if (catalog === undefined) {
    description = zh ? '正在读取可用模型…' : 'Loading available models…';
  } else if (catalog === null) {
    description = zh
      ? '暂时无法读取模型列表，已保留原设置。'
      : 'Could not load the model list. Your setting is unchanged.';
  } else if (missing) {
    description = zh
      ? '原模型不在当前列表中。可改用默认模型，或在模型设置中检查。'
      : 'The saved model is not listed. Use the default or check model settings.';
  } else if (!provider || !names.size) {
    description = zh
      ? '在模型设置中配置默认助手的对话模型。'
      : 'Configure a chat model for the default assistant in model settings.';
  } else {
    const name = sanitizeBrandDisplayText(provider.name, language);
    description = zh
      ? `仅用于夜间灵感，使用 ${name} 的对话模型。`
      : `Uses a ${name} chat model for Nightly Dream only.`;
  }
  const qualityHint = zh
    ? '建议选择擅长比对证据、遵循指令的模型。能力较弱的模型更容易生成依据不足的灵感，这类结果可能被过滤。'
    : 'Choose a model that compares evidence and follows instructions well. Weaker models can produce unreliable insights that Oria may filter out.';
  return (
    <SettingsRow
      title={title}
      description={
        <>
          {description}
          <span className="block">{qualityHint}</span>
        </>
      }
      layout="responsive"
    >
      <div className="flex max-w-full flex-wrap items-center justify-end gap-2">
        <div className="w-64 max-w-full">
          <Select
            aria-label={title}
            value={selected}
            placeholder=""
            options={options}
            onChange={onChange}
            disabled={catalog === undefined || (!selected && !names.size)}
          />
        </div>
        {catalog === null ? (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setCatalog(undefined);
              setRevision((i) => i + 1);
            }}
          >
            {zh ? '重试' : 'Retry'}
          </Button>
        ) : catalog && (missing || !names.size) && onOpenModels ? (
          <Button size="sm" variant="secondary" onClick={onOpenModels}>
            {zh ? '管理模型' : 'Manage models'}
          </Button>
        ) : null}
      </div>
    </SettingsRow>
  );
}
