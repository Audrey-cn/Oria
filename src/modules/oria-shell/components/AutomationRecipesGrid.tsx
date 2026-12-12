import { ChevronDown, Clock3, Monitor, Route } from 'lucide-react';
import { useId, useState } from 'react';

import { ConnectorBrandIcon } from '../../../shared/ui/BrandServiceIcons';
import type {
  HubCronDeliveryTarget,
  HubCronJob,
  HubCronJobCreatePayload,
} from '../hooks/useOriaCoreCapabilityHubs.types';
import {
  automationRecipes,
  type AutomationRecipe,
  type AutomationRecipeLanguage,
} from '../model/automationRecipes';

const desktopTarget: HubCronDeliveryTarget = {
  id: 'local',
  name: 'Local',
  homeTargetSet: true,
  homeEnvVar: null,
};

const copy = {
  en: {
    delivery: 'Delivery target',
    desktop: 'Desktop notifications',
    desktopDetail: 'The desktop route saves job output locally.',
    local: 'Local only',
    connector: 'Requires Gmail connector',
    browser: 'Built-in browser',
    companion: 'Companion devices',
    enable: 'Enable',
    enabling: 'Enabling…',
    enabled: 'Enabled ✓',
    paused: 'Paused',
  },
  zh: {
    delivery: '投递目标',
    desktop: '桌面通知',
    desktopDetail: '桌面投递将任务结果保存在本地。',
    local: '纯本地',
    connector: '需 Gmail 连接器',
    browser: '内置浏览器',
    companion: '伴侣设备',
    enable: '一键启用',
    enabling: '正在启用…',
    enabled: '已启用 ✓',
    paused: '已暂停',
  },
} as const;

function isRecipeJob(job: HubCronJob, recipe: AutomationRecipe) {
  return (
    (job.schedule?.expr ?? job.scheduleDisplay) === recipe.schedule &&
    (job.prompt === recipe.copy.en.prompt || job.prompt === recipe.copy.zh.prompt)
  );
}

function AutomationRecipeCard({
  recipe,
  language,
  targets,
  desktopDetailId,
  job,
  saving,
  pending,
  onEnable,
}: {
  recipe: AutomationRecipe;
  language: AutomationRecipeLanguage;
  targets: HubCronDeliveryTarget[];
  desktopDetailId: string;
  job?: HubCronJob;
  saving: boolean;
  pending: boolean;
  onEnable(deliver: string): void;
}) {
  const titleId = useId();
  const [deliver, setDeliver] = useState(desktopTarget.id);
  const t = copy[language];
  const { title, description, scheduleLabel } = recipe.copy[language];
  const target = targets.find((option) => option.id === (job?.deliver ?? deliver));
  const deliveryId = target?.id ?? job?.deliver ?? desktopTarget.id;
  const targetLabel = (option: HubCronDeliveryTarget) =>
    option.id === desktopTarget.id ? t.desktop : option.name;

  return (
    <article
      aria-labelledby={titleId}
      data-oria-core-automation-recipe={recipe.id}
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border-subtle bg-panel-elevated p-3.5 shadow-[var(--oria-card-top-sheen)]"
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-control">
          <ConnectorBrandIcon id={recipe.requiredConnector ?? recipe.icon} size={18} />
        </span>
        <div className="min-w-0">
          <h3
            id={titleId}
            className="text-[length:var(--oria-text-header)] leading-[var(--oria-text-header-lh)] font-medium text-text-100"
          >
            {title}
          </h3>
          <p className="mt-0.5 text-[length:var(--oria-text-caption)] leading-[var(--oria-text-caption-lh)] text-text-400">
            {description}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-[length:var(--oria-text-micro)] leading-[var(--oria-text-micro-lh)]">
        <span className="inline-flex items-center gap-1 rounded-full bg-control px-2 py-0.5 text-text-300 tabular-nums">
          <Clock3 size={12} aria-hidden="true" />
          {scheduleLabel}
        </span>
        <span className="rounded-full border border-border-subtle px-2 text-text-400">
          {t[recipe.safety]}
        </span>
      </div>
      <div className="mt-auto flex min-w-0 items-center gap-2 border-t border-border-subtle pt-3">
        <div className="relative min-w-0 flex-1">
          <span className="pointer-events-none absolute inset-y-0 left-2 flex items-center text-text-400">
            {deliveryId === desktopTarget.id ? (
              <Monitor size={14} aria-hidden="true" />
            ) : (
              <ConnectorBrandIcon
                id={deliveryId}
                name={target?.name}
                size={14}
                fallback={<Route size={14} aria-hidden="true" />}
              />
            )}
          </span>
          <select
            aria-label={t.delivery}
            aria-describedby={deliveryId === desktopTarget.id ? desktopDetailId : undefined}
            value={deliveryId}
            onChange={(event) => setDeliver(event.target.value)}
            disabled={Boolean(job) || pending}
            className="h-8 w-full appearance-none rounded-md border border-border-subtle bg-control pr-6 pl-7 text-[length:var(--oria-text-caption)] text-text-200 enabled:hover:bg-control-hover focus-visible:outline-1 focus-visible:outline-accent"
          >
            {targets.map((option) => (
              <option key={option.id} value={option.id}>
                {targetLabel(option)}
              </option>
            ))}
            {!target && job?.deliver ? <option value={deliveryId}>{deliveryId}</option> : null}
          </select>
          <ChevronDown
            size={12}
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-text-400"
          />
        </div>
        <span aria-live="polite" aria-atomic="true" className="shrink-0">
          <button
            type="button"
            disabled={Boolean(job) || saving}
            onClick={() => onEnable(deliveryId)}
            className="h-8 whitespace-nowrap rounded-md border border-border-subtle bg-control px-2.5 text-[length:var(--oria-text-caption)] font-medium text-text-100 enabled:hover:bg-control-hover focus-visible:outline-1 focus-visible:outline-accent disabled:text-text-400"
          >
            {job ? (job.enabled ? t.enabled : t.paused) : pending ? t.enabling : t.enable}
          </button>
        </span>
      </div>
    </article>
  );
}

export function AutomationRecipesGrid({
  language,
  deliveryTargets,
  jobs,
  saving,
  workdir,
  onEnable,
}: {
  language: AutomationRecipeLanguage;
  deliveryTargets: HubCronDeliveryTarget[] | null;
  jobs: HubCronJob[] | null;
  saving: boolean;
  workdir?: string;
  onEnable(payload: HubCronJobCreatePayload): void;
}) {
  const desktopDetailId = useId();
  const [pendingRecipe, setPendingRecipe] = useState<string>();
  const targets = [
    desktopTarget,
    ...(deliveryTargets?.filter(
      (target) => target.id !== desktopTarget.id && target.homeTargetSet
    ) ?? []),
  ];

  return (
    <div data-oria-core-automation-recipes className="@container space-y-2 p-3">
      <div className="grid grid-cols-1 gap-3 @min-[34rem]:grid-cols-2">
        {automationRecipes.map((recipe) => (
          <AutomationRecipeCard
            key={recipe.id}
            recipe={recipe}
            language={language}
            targets={targets}
            desktopDetailId={desktopDetailId}
            job={jobs?.find((job) => isRecipeJob(job, recipe))}
            saving={saving}
            pending={saving && pendingRecipe === recipe.id}
            onEnable={(deliver) => {
              setPendingRecipe(recipe.id);
              onEnable({
                name: recipe.copy[language].title,
                prompt: recipe.copy[language].prompt,
                schedule: recipe.schedule,
                deliver,
                ...(recipe.usesWorkspace && workdir ? { workdir } : {}),
              });
            }}
          />
        ))}
      </div>
      <p id={desktopDetailId} className="text-[length:var(--oria-text-micro)] text-text-400">
        {copy[language].desktopDetail}
      </p>
    </div>
  );
}
