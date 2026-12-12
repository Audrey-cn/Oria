import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Button, Select } from '../../../shared/ui';
import { SettingsDisclosureCard } from '../../../shared/ui/SettingsPage';
import { tLang } from '@/shared/i18n';
import { isUnavailableCatalogStandIn } from '@/shared/lib/oria-core/modelCatalogIdentity';
import type {
  OriaCoreModelCenterController,
  PublicOriaCoreAdvancedModelSettings,
} from './OriaCoreModelCenterHelpers';

export const AUXILIARY_MODEL_TASKS = [
  { task: 'vision', zh: '视觉理解', en: 'Vision' },
  { task: 'web_extract', zh: '网页提取', en: 'Web extract' },
  { task: 'compression', zh: '上下文压缩', en: 'Context compression' },
  { task: 'skills_hub', zh: '技能中心', en: 'Skills hub' },
  { task: 'approval', zh: '安全审批', en: 'Safety approval' },
  { task: 'mcp', zh: 'MCP 工具', en: 'MCP tools' },
  { task: 'title_generation', zh: '标题生成', en: 'Title generation' },
  { task: 'triage_specifier', zh: '需求分流', en: 'Triage & spec' },
  { task: 'kanban_decomposer', zh: '看板拆解', en: 'Task decomposer' },
  { task: 'profile_describer', zh: '角色描述', en: 'Profile describer' },
  { task: 'curator', zh: '记忆整理', en: 'Memory curator' },
] as const;

/** Routing belongs to the selected Profile; provider choices come from the global library. */
export function OriaCoreModelAdvancedSettings({
  controller,
  language,
  selectedProfile,
}: {
  controller: OriaCoreModelCenterController;
  language: 'en' | 'zh';
  selectedProfile: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<PublicOriaCoreAdvancedModelSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const generationRef = useRef(0);
  const profileRef = useRef(selectedProfile);
  profileRef.current = selectedProfile;
  const savingRef = useRef(false);
  const saveGenerationRef = useRef(0);
  const loadAdvancedModelSettings = controller.loadAdvancedModelSettings;

  useEffect(() => {
    generationRef.current += 1;
    saveGenerationRef.current += 1;
    setSettings(null);
    setLoading(false);
    setSaving(false);
    savingRef.current = false;
    setError('');
    return () => {
      generationRef.current += 1;
    };
  }, [selectedProfile]);

  const load = useCallback(async () => {
    const generation = ++generationRef.current;
    const owner = selectedProfile;
    setLoading(true);
    setError('');
    try {
      const next = await loadAdvancedModelSettings(owner);
      if (generation === generationRef.current && profileRef.current === owner) {
        if (next.profile !== owner)
          throw new Error('Oria Core returned routing for a different Profile');
        setSettings(next);
      }
    } catch (cause) {
      if (generation === generationRef.current && profileRef.current === owner)
        setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (generation === generationRef.current && profileRef.current === owner) setLoading(false);
    }
  }, [loadAdvancedModelSettings, selectedProfile]);

  useEffect(() => {
    if (open) void load();
  }, [open, load, controller.catalog?.current?.provider, controller.catalog?.current?.model]);

  const save = async (task: string, provider: string | null, model: string | null) => {
    if (savingRef.current || controller.stale || controller.mutation.pending || loading) return;
    const generation = generationRef.current;
    const saveGeneration = ++saveGenerationRef.current;
    const owner = selectedProfile;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      await controller.setAuxiliaryModel({ task, provider, model });
      if (generation === generationRef.current && profileRef.current === owner) await load();
    } catch (cause) {
      if (generation === generationRef.current && profileRef.current === owner)
        setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (profileRef.current === owner && saveGeneration === saveGenerationRef.current) {
        savingRef.current = false;
        setSaving(false);
      }
    }
  };

  const currentSettings = settings?.profile === selectedProfile ? settings : null;
  const providers = (controller.catalog?.providers ?? [])
    .filter((provider) => provider.configured)
    .map((provider) => ({
      ...provider,
      models: provider.models.filter(
        (model) => model.provider === provider.slug && !isUnavailableCatalogStandIn(model)
      ),
    }))
    .filter((provider) => provider.models.length > 0);
  const disabled =
    controller.stale ||
    controller.loading ||
    controller.mutation.pending ||
    loading ||
    saving ||
    !currentSettings;
  const autoLabel = language === 'zh' ? '自动（跟随主模型）' : 'Auto (follow main)';

  return (
    <SettingsDisclosureCard
      cardClassName="bg-[var(--oria-surface-card)]"
      heading={language === 'zh' ? '辅助任务模型路由' : 'Auxiliary task model routing'}
      detailsProps={{
        'data-oria-core-advanced-model-settings': true,
        open,
        onToggle: (event) => setOpen(event.currentTarget.open),
      }}
      contentClassName="space-y-3"
    >
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-text-500">
          {language === 'zh'
            ? '未指定时跟随当前 Bot 的主模型。'
            : 'Tasks follow this profile’s main model unless overridden.'}
        </p>
        <Button
          variant="ghost"
          size="sm"
          loading={loading}
          disabled={saving || controller.mutation.pending}
          onClick={() => void load()}
        >
          <RefreshCw size={13} />
          {tLang(language, 'oriaCoreModelCenter.refreshAdvanced')}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
      {loading ? (
        <p role="status" className="text-xs text-text-500">
          {tLang(language, 'oriaCoreModelCenter.advancedLoading')}
        </p>
      ) : null}
      <div className="space-y-2">
        {AUXILIARY_MODEL_TASKS.map(({ task, ...labels }) => {
          const route = currentSettings?.auxiliary.tasks.find((entry) => entry.task === task);
          // model.advanced includes implicit routes and persists cleared overrides as auto.
          // These sentinels follow the main route; they are never literal provider identities.
          const configuredProvider = route?.provider.trim() ?? '';
          const providerSlug =
            configuredProvider === 'auto' || configuredProvider === 'main'
              ? ''
              : configuredProvider;
          const provider = providers.find((entry) => entry.slug === providerSlug);
          const main = controller.catalog?.current ?? currentSettings?.auxiliary.main;
          const models = providerSlug
            ? (provider?.models ?? [])
            : (providers.find((entry) => entry.slug === main?.provider)?.models ?? []);
          const modelValue = providerSlug
            ? route?.model || provider?.models[0]?.model || ''
            : (main?.model ?? '');
          const providerOptions = [
            { value: '', label: autoLabel },
            ...providers.map((entry) => ({ value: entry.slug, label: entry.name })),
          ];
          if (providerSlug && !provider)
            providerOptions.push({
              value: providerSlug,
              label: `${providerSlug} (${language === 'zh' ? '不可用' : 'unavailable'})`,
            });
          const modelOptions = models.map((model) => ({ value: model.model, label: model.name }));
          if (modelValue && !modelOptions.some((entry) => entry.value === modelValue))
            modelOptions.push({ value: modelValue, label: modelValue });
          return (
            <details
              key={task}
              data-auxiliary-model-task={task}
              className="rounded-md border border-border-subtle px-2"
            >
              <summary className="cursor-pointer py-2 text-xs text-text-400">
                {labels[language]} ·{' '}
                {providerSlug ? `${provider?.name ?? providerSlug} / ${modelValue}` : autoLabel}
              </summary>
              <div className="grid gap-2 pb-2 sm:grid-cols-2">
                <Select
                  id={`oria-core-auxiliary-${task}-provider`}
                  aria-label={`${labels[language]} · ${language === 'zh' ? '服务商' : 'Provider'}`}
                  value={providerSlug}
                  options={providerOptions}
                  placeholder=""
                  disabled={disabled}
                  onChange={(slug) => {
                    const next = providers.find((entry) => entry.slug === slug);
                    void save(task, slug || null, next?.models[0]?.model ?? null);
                  }}
                />
                <Select
                  id={`oria-core-auxiliary-${task}-model`}
                  aria-label={`${labels[language]} · ${language === 'zh' ? '模型' : 'Model'}`}
                  value={modelValue}
                  options={modelOptions}
                  placeholder={language === 'zh' ? '选择模型' : 'Select model'}
                  disabled={disabled || !providerSlug || !provider}
                  onChange={(model) => void save(task, providerSlug, model)}
                />
              </div>
            </details>
          );
        })}
      </div>
    </SettingsDisclosureCard>
  );
}
