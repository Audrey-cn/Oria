import { useState } from 'react';
import {
  classifyDiscoveredModel,
  recommendedDiscoveredModels,
  type DiscoveredModel,
} from '@/shared/lib/modelDiscoveryFilter';

const englishKinds = {
  asr: 'Speech / ASR',
  tts: 'Speech / TTS',
  speech: 'Audio',
  embedding: 'Embedding',
  rerank: 'Reranking',
  moderation: 'Specialized',
  image: 'Image',
  video: 'Video',
  chat: '',
  unknown: 'Other',
};

export function DiscoveredModelCurator({
  models,
  checked,
  language,
  disabled,
  onChange,
}: {
  models: readonly DiscoveredModel[];
  checked: readonly string[];
  language: 'en' | 'zh';
  disabled?: boolean;
  onChange(models: string[]): void;
}) {
  const zh = language === 'zh';
  const [search, setSearch] = useState('');
  const classified = [...new Map(models.map((model) => [model.id, model])).values()].map(
    (model) => ({
      ...model,
      ...classifyDiscoveredModel(model.id, model.capabilities),
    })
  );
  const recommended = recommendedDiscoveredModels(models);
  const matches = (id: string) => id.toLowerCase().includes(search.trim().toLowerCase());
  const chat = classified.filter((model) => model.category === 'chat');
  const main = classified.filter(
    (model) => model.category === 'chat' || checked.includes(model.id)
  );
  const hidden = classified.filter(
    (model) => model.category !== 'chat' && !checked.includes(model.id)
  );
  const speech = hidden.filter(({ kind }) => ['asr', 'tts', 'speech'].includes(kind));
  const specialized = hidden.filter(
    ({ kind }) => !['chat', 'asr', 'tts', 'speech', 'unknown'].includes(kind)
  );
  const other = hidden.filter(({ kind }) => kind === 'unknown');
  const row = (model: (typeof classified)[number]) => {
    const selected = checked.includes(model.id);
    const label =
      model.category === 'chat'
        ? recommended.includes(model.id)
          ? zh
            ? '主力'
            : 'Recommended'
          : undefined
        : [selected ? (zh ? '手动' : 'Manual') : '', zh ? model.sublabel : englishKinds[model.kind]]
            .filter(Boolean)
            .join(' · ');
    return (
      <label
        key={model.id}
        className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-control-hover"
      >
        <input
          type="checkbox"
          checked={selected}
          disabled={disabled}
          aria-label={model.id}
          onChange={() =>
            onChange(selected ? checked.filter((id) => id !== model.id) : [...checked, model.id])
          }
          className="shrink-0 accent-accent"
        />
        <span title={model.id} className="min-w-0 flex-1 truncate font-mono text-text-200">
          {model.id}
        </span>
        {label ? <span className="shrink-0 text-[10px] text-text-500">{label}</span> : null}
      </label>
    );
  };
  return (
    <div data-discovered-model-curator className="space-y-2">
      <div className="flex flex-wrap items-center gap-1">
        <input
          type="search"
          aria-label={zh ? '搜索发现的模型' : 'Search discovered models'}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={zh ? '搜索模型' : 'Search models'}
          className="h-8 min-w-28 flex-1 rounded-md border border-border bg-control px-2 text-xs text-text-100"
        />
        {[
          { label: zh ? '仅选推荐主力' : 'Recommended', models: recommended },
          {
            label: zh ? '全选' : 'All',
            models: [...new Set([...checked, ...chat.map(({ id }) => id)])],
          },
          { label: zh ? '清空' : 'Clear', models: [] },
        ].map((action) => (
          <button
            key={action.label}
            type="button"
            disabled={disabled}
            onClick={() => onChange(action.models)}
            className="rounded-md px-2 py-1.5 text-xs text-text-300 hover:bg-control-hover disabled:opacity-50"
          >
            {action.label}
          </button>
        ))}
      </div>
      <div className="max-h-56 overflow-y-auto rounded-md border border-border-subtle p-1">
        {main.filter(({ id }) => matches(id)).map(row)}
        {[
          {
            models: speech,
            title: zh
              ? `已自动隐藏 ${speech.length} 个语音/专用模型（ASR/TTS）`
              : `${speech.length} speech models hidden by default (ASR/TTS)`,
          },
          {
            models: specialized,
            title: zh
              ? `已自动隐藏 ${specialized.length} 个嵌入/重排或其他专用模型`
              : `${specialized.length} specialized models hidden by default`,
          },
          {
            models: other,
            title: zh ? `其他模型（${other.length}）` : `Other models (${other.length})`,
          },
        ].map((group) => {
          const found = group.models.filter(({ id }) => matches(id));
          return found.length ? (
            <details key={group.title}>
              <summary className="cursor-pointer rounded px-2 py-1.5 text-xs text-text-500 hover:bg-control-hover">
                {group.title}
              </summary>
              {found.map(row)}
            </details>
          ) : null;
        })}
      </div>
      <p className="text-xs text-text-500" aria-live="polite">
        {zh
          ? `已选 ${checked.length} 个模型将出现在输入框下拉`
          : `${checked.length} selected for the composer`}
      </p>
    </div>
  );
}
