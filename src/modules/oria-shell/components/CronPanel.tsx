import { CronRedelivery } from '../../../shared/ui/CronRedelivery';
import { formatOriaCoreComposerError } from '../../../shared/lib/oria-core/composer-errors';
import { cronRunView } from '../../../shared/lib/cronRunStatus';
import { Loader2, Pencil, Play, Plus, Trash2, X, Zap } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

import { sanitizeBrandDisplayText } from '../../../shared/brand';
import {
  readModelCuration,
  useModelCurationRevision,
} from '../../../shared/lib/modelCurationPreferences';
import {
  classifyDiscoveredModel,
  visibleProviderModels,
} from '../../../shared/lib/modelDiscoveryFilter';
import {
  CronDeliverySelect,
  CronSchedulePicker,
  SettingsActionGroup,
  SettingsRow,
  SettingsRowStack,
  SettingsStateRow,
} from '../../../shared/ui';
import {
  CRON_DEFAULT_DELIVER,
  cronDeliverSource,
  cronDeliveryDirty,
  cronScheduleCopy,
  defaultCronScheduleDraft,
  validSchedule,
  resolveCronDeliver,
  resolveCronScheduleDraft,
  type CronScheduleDraft,
} from '../../../shared/lib/cronScheduleDraft';
import Toggle from '../../../shared/ui/Toggle';
import { useOriaCoreModelCatalog } from '../hooks/useOriaCoreModelCatalog';
import type {
  OriaCoreCapabilityHubsController,
  HubAutomationBlueprint,
  HubAutomationBlueprintField,
  HubCronDeliveryTarget,
} from '../hooks/useOriaCoreCapabilityHubs';
import { AutomationRecipesGrid } from './AutomationRecipesGrid';
import {
  OriaCoreHubDetailState,
  OriaCoreHubEmptyState,
  OriaCoreHubErrorState,
  OriaCoreHubLoadingState,
  HubPanelChrome,
  type HubPanelChromeCopy,
} from './HubPanelChrome';

const hubCopy = {
  en: {
    title: 'Cron Jobs',
    close: 'Close Cron panel',
    refresh: 'Refresh cron jobs',
    loading: 'Loading cron jobs…',
    failed: 'Failed to load the cron inventory.',
    retry: 'Retry',
    jobsView: 'Jobs',
    blueprintsView: 'Templates',
    viewAria: 'Cron view',
    enabled: 'Enabled',
    paused: 'Paused',
    schedule: 'Schedule',
    prompt: 'Prompt',
    deliver: 'Deliver',
    model: 'Model',
    provider: 'Provider',
    lastRun: 'Last run',
    nextRun: 'Next run',
    lastError: 'Last error',
    never: 'never',
    newJob: 'New job',
    createTitle: 'Create cron job',
    editTitle: 'Edit cron job',
    name: 'Name',
    nameOptional: 'Name (optional)',
    promptRequired: 'Prompt is required.',
    scheduleRequired: 'Schedule is required.',
    scheduleHint: 'e.g. 0 9 * * *',
    modelId: 'Model ID',
    followModel: 'Use this assistant’s primary model',
    customModel: 'Custom model…',
    savedModel: 'Current setting',
    loadingModels: 'Loading models…',
    modelsError: 'Could not load the model list.',
    providerOptional: 'Provider (optional)',
    workdir: 'Working directory',
    approvalPolicy: 'Approval policy',
    terminalBackend: 'Tool execution environment',
    terminalLoadFailed: 'Could not load execution environments.',
    inheritTerminalBackend: 'Use profile environment',
    inheritApproval: 'Use profile policy',
    denyApproval: 'Deny unapproved actions',
    workdirOptional: 'Working directory (optional)',
    workdirHint: 'Enter an absolute path on the Oria Core host.',
    create: 'Create',
    update: 'Save changes',
    saving: 'Saving…',
    cancel: 'Cancel',
    edit: 'Edit job',
    pause: 'Pause job',
    resume: 'Resume job',
    trigger: 'Run now',
    resumeAndRun: 'Resume schedule and run now',
    runConfirmTitle: 'Run this job now?',
    resumeRunConfirmTitle: 'Resume the schedule and run now?',
    runKeepsSchedule: 'Runs once now; the existing schedule is unchanged.',
    runResumesSchedule: 'The job is paused. Running it now resumes its schedule and runs once.',
    runSavedTarget: 'Saved delivery target',
    runConfirm: 'Confirm run',
    runBlockedDraft: 'Save or discard the edits above before running.',
    runOncePaused: 'Run once (keep paused)',
    runOncePausedConfirmTitle: 'Run this paused job once?',
    runOncePausedKeepsPaused:
      'Runs once now with the saved prompt and delivery. The schedule is not resumed; the job stays paused.',
    runOncePausedConfirm: 'Run once, keep paused',
    runOncePausedUnavailable:
      'This engine cannot run a paused job once without resuming its schedule. Update the engine.',
    runOncePausedFailed:
      'Could not run once from the saved job; the schedule was not resumed. Try again.',
    runResult: 'Last run result',
    deliveryStatus: 'Delivery',
    delete: 'Delete job',
    deleting: 'Deleting…',
    confirmDelete: 'Confirm',
    mutationFailed: 'The cron mutation failed.',
    loadingTargets: 'Loading delivery targets…',
    blueprintGallery: 'Runtime blueprints',
    configureBrief: 'Set up morning briefing',
    blueprintMissingRequired: 'Fill in the required fields before creating the job.',
    instantiate: 'Instantiate',
    instantiating: 'Instantiating…',
    backToTemplates: 'Back to templates',
    category: 'Category',
    tags: 'Tags',
    required: 'required',
    optional: 'optional',
    blueprintsLoading: 'Loading blueprints…',
  },
  zh: {
    title: '定时任务',
    close: '关闭定时任务面板',
    refresh: '刷新定时任务',
    loading: '正在加载定时任务…',
    failed: '定时任务清单加载失败。',
    retry: '重试',
    jobsView: '任务',
    blueprintsView: '自动化模板',
    viewAria: '定时任务视图',
    enabled: '运行中',
    paused: '已暂停',
    schedule: '调度',
    prompt: '提示词',
    deliver: '投递目标',
    model: '模型',
    provider: '供应商',
    lastRun: '上次运行',
    nextRun: '下次运行',
    lastError: '最近错误',
    never: '从未',
    newJob: '新建任务',
    createTitle: '创建定时任务',
    editTitle: '编辑定时任务',
    name: '名称',
    nameOptional: '名称（可选）',
    promptRequired: '提示词不能为空。',
    scheduleRequired: '调度表达式不能为空。',
    scheduleHint: '例如 0 9 * * *',
    modelId: '模型 ID',
    followModel: '跟随此助手的主模型',
    customModel: '自定义模型…',
    savedModel: '当前设置',
    loadingModels: '正在加载模型…',
    modelsError: '暂时无法读取模型列表。',
    providerOptional: '供应商（可选）',
    workdir: '工作目录',
    approvalPolicy: '审批策略',
    terminalBackend: '工具执行环境',
    terminalLoadFailed: '暂时无法加载执行环境。',
    inheritTerminalBackend: '使用配置档环境',
    inheritApproval: '使用配置档策略',
    denyApproval: '拒绝未获批准的操作',
    workdirOptional: '工作目录（可选）',
    workdirHint: '请输入 Oria Core 主机上的绝对路径。',
    create: '创建',
    update: '保存修改',
    saving: '正在保存…',
    cancel: '取消',
    edit: '编辑任务',
    pause: '暂停任务',
    resume: '恢复任务',
    trigger: '立即运行',
    resumeAndRun: '恢复定时并立即运行',
    runConfirmTitle: '立即运行这个任务？',
    resumeRunConfirmTitle: '恢复定时并立即运行？',
    runKeepsSchedule: '立即运行一次，现有定时计划不变。',
    runResumesSchedule: '任务已暂停。现在运行会恢复定时计划，并立即执行一次。',
    runSavedTarget: '已保存的投递目标',
    runConfirm: '确认运行',
    runBlockedDraft: '请先保存或取消上方的修改，再运行任务。',
    runOncePaused: '仅运行一次（保持暂停）',
    runOncePausedConfirmTitle: '按已存任务运行一次？',
    runOncePausedKeepsPaused: '按已存任务和目标运行一次。不会恢复排程，任务保持暂停。',
    runOncePausedConfirm: '运行一次（保持暂停）',
    runOncePausedUnavailable: '当前引擎无法在不恢复排程的情况下运行一次，请更新引擎。',
    runOncePausedFailed: '未能按已存任务运行一次，排程未恢复，请重试。',
    runResult: '上次运行结果',
    deliveryStatus: '投递状态',
    delete: '删除任务',
    deleting: '正在删除…',
    confirmDelete: '确认',
    mutationFailed: '定时任务操作失败。',
    loadingTargets: '正在加载投递目标…',
    blueprintGallery: '运行时模板',
    configureBrief: '设置晨间简报',
    blueprintMissingRequired: '请先填写必填字段再创建任务。',
    instantiate: '创建任务',
    instantiating: '正在创建…',
    backToTemplates: '返回自动化模板',
    category: '分类',
    tags: '标签',
    required: '必填',
    optional: '可选',
    blueprintsLoading: '正在加载模板…',
  },
} as const;

const DESKTOP_DELIVER_DEFAULT = 'local';

// The runtime supplies English copy. Keep its field names, defaults and validation intact.
function localizeBlueprint(
  blueprint: HubAutomationBlueprint,
  language: 'zh' | 'en'
): HubAutomationBlueprint {
  if (language !== 'zh' || blueprint.key !== 'morning-brief') return blueprint;
  return {
    ...blueprint,
    title: '晨间简报',
    description: '每天汇总当天的日程、当地天气和紧急事项。',
    category: '每日',
    tags: ['早报'],
    fields: blueprint.fields.map((field) => {
      if (field.name === 'time')
        return { ...field, label: '运行时间', help: '每天按本地时间运行。' };
      if (field.name === 'deliver') {
        return {
          ...field,
          label: '投递目标',
          help: 'local 仅保存在本地。要接收消息，请选择已连接的频道。',
        };
      }
      return field;
    }),
  };
}

function deliverDefault(deliveryTargets: HubCronDeliveryTarget[] | null): string {
  if (deliveryTargets?.some((target) => target.id === DESKTOP_DELIVER_DEFAULT)) {
    return DESKTOP_DELIVER_DEFAULT;
  }
  return CRON_DEFAULT_DELIVER;
}

function seedBlueprintValues(
  blueprint: HubAutomationBlueprint,
  deliveryTargets: HubCronDeliveryTarget[] | null
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of blueprint.fields) {
    const seeded = field.default ?? '';
    if (field.name === 'deliver' && (seeded === '' || seeded === 'origin')) {
      values[field.name] = deliverDefault(deliveryTargets);
    } else {
      values[field.name] = seeded;
    }
  }
  return values;
}

function missingBlueprintRequiredFields(
  blueprint: HubAutomationBlueprint,
  values: Record<string, string>
): string[] {
  return blueprint.fields
    .filter((field) => !field.optional && !(values[field.name] ?? '').trim())
    .map((field) => field.name);
}

function deliveryTargetName(targets: HubCronDeliveryTarget[] | null, id: string) {
  return targets?.find((target) => target.id === id)?.name || id;
}

function fieldOptions(
  field: HubAutomationBlueprintField,
  deliveryTargets: HubCronDeliveryTarget[] | null
): string[] {
  if (field.name === 'deliver' && deliveryTargets?.length) {
    return deliveryTargets.map((target) => target.id);
  }
  return field.options;
}

function BlueprintFieldControl({
  field,
  value,
  deliveryTargets,
  dataAttribute,
  onChange,
}: {
  field: HubAutomationBlueprintField;
  value: string;
  deliveryTargets: HubCronDeliveryTarget[] | null;
  dataAttribute: string;
  onChange(next: string): void;
}) {
  const options = fieldOptions(field, deliveryTargets);
  const optionLabel = (id: string) =>
    field.name === 'deliver' ? deliveryTargetName(deliveryTargets, id) : id;
  if (field.type === 'time') {
    return (
      <input
        type="time"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        data-oria-core-blueprint-field={dataAttribute}
        className="mt-1 w-full rounded-md border border-border bg-surface-950 px-2 py-1.5 text-xs text-text-100 outline-none focus:border-accent"
      />
    );
  }
  if (field.type === 'enum' || field.type === 'weekdays') {
    if (field.strict && options.length) {
      return (
        <select
          value={value}
          onChange={(event) => onChange(event.target.value)}
          data-oria-core-blueprint-field={dataAttribute}
          className="mt-1 w-full rounded-md border border-border bg-surface-950 px-2 py-1.5 text-xs text-text-100 outline-none focus:border-accent"
        >
          {options.map((option) => (
            <option key={option} value={option}>
              {optionLabel(option)}
            </option>
          ))}
        </select>
      );
    }
    const datalistId = `blueprint-options-${field.name}`;
    return (
      <>
        <input
          list={options.length ? datalistId : undefined}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          data-oria-core-blueprint-field={dataAttribute}
          className="mt-1 w-full rounded-md border border-border bg-surface-950 px-2 py-1.5 text-xs text-text-100 outline-none focus:border-accent"
        />
        {options.length ? (
          <datalist id={datalistId}>
            {options.map((option) => (
              <option key={option} value={option} label={optionLabel(option)} />
            ))}
          </datalist>
        ) : null}
      </>
    );
  }
  return (
    <input
      type="text"
      value={value}
      placeholder={field.help || field.label}
      onChange={(event) => onChange(event.target.value)}
      data-oria-core-blueprint-field={dataAttribute}
      className="mt-1 w-full rounded-md border border-border bg-surface-950 px-2 py-1.5 text-xs text-text-100 outline-none focus:border-accent"
    />
  );
}

export function CronPanel({
  controller,
  language,
  onClose,
  mode = 'dialog',
  projects,
}: {
  controller: OriaCoreCapabilityHubsController;
  language: 'zh' | 'en';
  onClose(): void;
  mode?: 'dialog' | 'embedded';
  projects: ReadonlyArray<{ name: string; rootPath: string }>;
}) {
  const profile = controller.cronProfile ?? null;
  const modelCatalog = useOriaCoreModelCatalog({ profile });
  useModelCurationRevision();
  const [profiles, setProfiles] = useState<string[]>([]);
  useEffect(() => {
    let current = true;
    const api = window.electronAPI?.oriaCore;
    void (async () => {
      try {
        const catalog = await api?.getProfileCatalog?.().catch(() => null);
        const names = catalog
          ? catalog.profiles.map((entry) => entry.profile)
          : ((await api?.listProfiles?.()) ?? []);
        if (current)
          setProfiles([...new Set(names.filter((name): name is string => Boolean(name)))]);
      } catch {
        // Default remains usable when an older host cannot list profiles.
      }
    })();
    return () => {
      current = false;
    };
  }, []);
  const profileLabel = profile ?? (language === 'zh' ? '默认 (Chief)' : 'Default (Chief)');
  const emptyCopy =
    language === 'zh'
      ? `${profile === null ? '默认助手（Chief）' : profile}暂未配置定时任务`
      : `No scheduled tasks configured for ${profileLabel}.`;
  const projectListId = useId();
  const [view, setView] = useState<'jobs' | 'blueprints'>('jobs');
  const [formOpen, setFormOpen] = useState(false);
  const [editJob, setEditJob] = useState<{
    id: string;
    schedule: string;
    workdir: string | null;
    denyApproval: boolean;
    terminalBackend: string;
    /** Saved delivery; an untouched draft must never rewrite it. */
    deliver: string;
  } | null>(null);
  const [scheduleDraft, setScheduleDraft] = useState<CronScheduleDraft>(() =>
    defaultCronScheduleDraft('')
  );
  const [form, setForm] = useState({
    name: '',
    prompt: '',
    schedule: '',
    deliver: '',
    model: '',
    provider: '',
    customModel: false,
    workdir: '',
    denyApproval: false,
    terminalBackend: '',
  });
  const catalog = formOpen ? modelCatalog.catalog : null;
  const groups = (catalog?.providers ?? [])
    .filter((provider) => provider.configured)
    .map((provider) => ({
      slug: provider.slug,
      name: sanitizeBrandDisplayText(provider.name, language),
      models: visibleProviderModels(provider, readModelCuration(provider.slug).enabled).filter(
        (option) => classifyDiscoveredModel(option.model).category !== 'non-chat'
      ),
    }))
    .filter((group) => group.models.length);
  const selectedModel = form.customModel
    ? 'custom'
    : form.model
      ? JSON.stringify([form.provider, form.model])
      : '';
  // The catalog may arrive late or no longer contain a saved job's provider.
  const unlistedModel =
    !form.customModel &&
    form.model &&
    !groups.some(
      (group) =>
        group.slug === form.provider && group.models.some((option) => option.model === form.model)
    );
  // The picker is the source of the draft; an untouched draft resolves back to the saved value.
  const draftSchedule = resolveCronScheduleDraft(scheduleDraft, 1);
  const scheduleValid = draftSchedule === editJob?.schedule || validSchedule(draftSchedule);
  const scheduleInvalid = !scheduleValid;
  const [terminalRequest, setTerminalRequest] = useState(0);
  const [terminalResult, setTerminalResult] = useState<{
    profile: typeof profile;
    backends:
      | Awaited<ReturnType<Window['electronAPI']['oriaCore']['getTerminalBackends']>>['backends']
      | null;
  }>();
  const result = terminalResult?.profile === profile ? terminalResult?.backends : undefined;
  const terminalBackends = result ?? [];
  useEffect(() => {
    if (!formOpen) return;
    let current = true;
    setTerminalResult(undefined);
    void window.electronAPI.oriaCore.getTerminalBackends({ profile }).then(
      ({ backends }) => {
        if (current) setTerminalResult({ profile, backends });
      },
      () => {
        if (current) setTerminalResult({ profile, backends: null });
      }
    );
    return () => {
      current = false;
    };
  }, [formOpen, profile, terminalRequest]);
  const [selectedBlueprint, setSelectedBlueprint] = useState<HubAutomationBlueprint | null>(null);
  const [blueprintValues, setBlueprintValues] = useState<Record<string, string>>({});
  const lastSaveCountRef = useRef(controller.cronMutation.saveCount);
  const copy: HubPanelChromeCopy = {
    close: hubCopy[language].close,
    refresh: hubCopy[language].refresh,
    loading: hubCopy[language].loading,
    empty: emptyCopy,
    failed: hubCopy[language].failed,
    retry: hubCopy[language].retry,
  };
  const t = hubCopy[language];
  const jobs = controller.lists.cron;
  const cron = controller.cronMutation;
  const detail = controller.detail?.hub === 'cron' ? controller.detail : null;
  const deliveryTargets = cron.deliveryTargets;
  const draftDeliver = resolveCronDeliver(form.deliver, deliveryTargets);
  const deliverChanged = cronDeliveryDirty(editJob?.deliver ?? '', form.deliver, deliveryTargets);
  const blueprints = cron.blueprints?.map((entry) => localizeBlueprint(entry, language));
  const [runTarget, setRunTarget] = useState<{
    id: string;
    mode: 'run' | 'resume' | 'once';
    profile: typeof profile;
    deliver: unknown;
    prompt: unknown;
  } | null>(null);
  const runJob =
    jobs?.find(
      (job) =>
        runTarget &&
        runTarget.profile === profile &&
        job.id === runTarget.id &&
        runTarget.prompt === job.prompt &&
        runTarget.deliver === job.deliver &&
        (runTarget.mode === 'run' ? job.enabled : job.enabled === false) &&
        (runTarget.mode !== 'once' ||
          (job.canRunOncePaused === true &&
            typeof window.electronAPI?.oriaCore?.runOncePausedHubCronJob === 'function'))
    ) ?? null;
  const runView = runJob
    ? cronRunView(
        {
          enabled: runJob.enabled,
          state: runJob.state,
          lastRunAt: runJob.lastRunAt,
          lastStatus: runJob.lastStatus,
          lastError: runJob.lastError,
          lastDeliveryError: runJob.lastDeliveryError,
          nextRunAt: runJob.nextRunAt,
          deliver: runJob.deliver,
        },
        language
      )
    : null;
  const editingThisJob = Boolean(formOpen && editJob && editJob.id === runTarget?.id);
  // The hook reports an unavailable endpoint; never fall back to trigger (that resumes the schedule).
  const canRunOncePaused = (jobId: string) =>
    typeof window.electronAPI?.oriaCore?.runOncePausedHubCronJob === 'function' &&
    Boolean(
      jobs?.find(
        (job) => job.id === jobId && job.enabled === false && job.canRunOncePaused === true
      )
    );
  const runOncePaused = (jobId: string) => controller.runOncePausedCronJob(jobId);
  const detailRun = detail
    ? cronRunView(
        {
          enabled: detail.detail.enabled,
          state: detail.detail.state,
          lastRunAt: detail.detail.lastRunAt,
          lastStatus: detail.detail.lastStatus,
          lastError: detail.detail.lastError,
          lastDeliveryError: detail.detail.lastDeliveryError,
          nextRunAt: detail.detail.nextRunAt,
          deliver: detail.detail.deliver,
        },
        language
      )
    : null;

  useEffect(() => {
    if (cron.saveCount !== lastSaveCountRef.current) {
      lastSaveCountRef.current = cron.saveCount;
      setFormOpen(false);
      setEditJob(null);
      setSelectedBlueprint(null);
      setBlueprintValues({});
      setRunTarget(null);
    }
  }, [cron.saveCount]);

  useEffect(() => {
    setFormOpen(false);
    setEditJob(null);
    setScheduleDraft(defaultCronScheduleDraft(''));
    setSelectedBlueprint(null);
    setBlueprintValues({});
    setRunTarget(null);
  }, [profile]);

  const startCreate = () => {
    setForm({
      name: '',
      prompt: '',
      schedule: '',
      deliver: '',
      model: '',
      provider: '',
      customModel: false,
      workdir: '',
      denyApproval: false,
      terminalBackend: '',
    });
    setEditJob(null);
    setScheduleDraft(defaultCronScheduleDraft(''));
    setFormOpen(true);
    setRunTarget(null);
  };

  const startEdit = (id: string, job: NonNullable<typeof jobs>[number]) => {
    const expression = job.schedule?.expr || job.scheduleDisplay || job.schedule?.display || '';
    setScheduleDraft(
      expression
        ? defaultCronScheduleDraft(expression)
        : { ...defaultCronScheduleDraft(''), mode: 'custom', custom: '' }
    );
    setForm({
      name: job.name ?? '',
      prompt: job.prompt ?? '',
      schedule: expression,
      deliver: job.deliver ?? '',
      model: job.model ?? '',
      provider: job.provider ?? '',
      customModel: false,
      workdir: job.workdir ?? '',
      denyApproval: job.approvalPolicy === 'deny',
      terminalBackend: job.terminalBackend ?? '',
    });
    setEditJob({
      id,
      schedule: expression,
      workdir: job.workdir ?? null,
      denyApproval: job.approvalPolicy === 'deny',
      terminalBackend: job.terminalBackend ?? '',
      deliver: job.deliver ?? '',
    });
    setFormOpen(true);
    setRunTarget(null);
  };

  const submitForm = () => {
    if (!form.prompt.trim() || !scheduleValid) return;
    const model = form.model.trim();
    const workdir = form.workdir.trim() || null;
    if (editJob) {
      // Unchanged fields stay out of the update so a saved schedule is never re-submitted.
      controller.updateCronJob(editJob.id, {
        name: form.name.trim() || undefined,
        prompt: form.prompt.trim(),
        ...(draftSchedule !== editJob.schedule ? { schedule: draftSchedule } : {}),
        ...(deliverChanged ? { deliver: draftDeliver } : {}),
        model: model || null,
        provider: model ? form.provider.trim() || null : null,
        ...(workdir !== editJob.workdir ? { workdir } : {}),
        ...(form.terminalBackend !== editJob.terminalBackend
          ? { terminal_backend: form.terminalBackend || null }
          : {}),
        ...(form.denyApproval !== editJob.denyApproval
          ? { approval_policy: form.denyApproval ? 'deny' : null }
          : {}),
      });
    } else {
      controller.createCronJob({
        name: form.name.trim() || undefined,
        prompt: form.prompt.trim(),
        schedule: draftSchedule,
        deliver: draftDeliver || CRON_DEFAULT_DELIVER,
        ...(model ? { model, provider: form.provider.trim() || undefined } : {}),
        ...(workdir ? { workdir } : {}),
        ...(form.denyApproval ? { approval_policy: 'deny' } : {}),
        ...(form.terminalBackend ? { terminal_backend: form.terminalBackend } : {}),
      });
    }
  };

  const openBlueprint = (blueprint: HubAutomationBlueprint) => {
    setSelectedBlueprint(blueprint);
    setBlueprintValues(seedBlueprintValues(blueprint, deliveryTargets));
  };

  const submitBlueprint = () => {
    if (!selectedBlueprint) return;
    if (missingBlueprintRequiredFields(selectedBlueprint, blueprintValues).length) return;
    controller.instantiateBlueprint(selectedBlueprint.key, blueprintValues);
  };

  const missingBlueprintFields = selectedBlueprint
    ? missingBlueprintRequiredFields(selectedBlueprint, blueprintValues)
    : [];

  return (
    <HubPanelChrome
      mode={mode}
      title={t.title}
      hideSectionTitle={mode === 'embedded'}
      language={language}
      copy={copy}
      refreshing={controller.loading}
      onClose={onClose}
      onRefresh={controller.refresh}
      tabs={
        detail
          ? undefined
          : [
              { value: 'jobs', label: t.jobsView },
              { value: 'blueprints', label: t.blueprintsView },
            ]
      }
      activeTab={view}
      onTabChange={(next) => setView(next === 'blueprints' ? 'blueprints' : 'jobs')}
      headerActions={
        <>
          <select
            aria-label={language === 'zh' ? '配置档' : 'Profile'}
            data-oria-core-cron-profile
            value={profile ?? ''}
            onChange={(event) => controller.setCronProfile(event.target.value || null)}
            className="max-w-44 rounded-md border border-border-subtle bg-control px-2 py-1 text-xs text-text-200"
          >
            <option value="">{language === 'zh' ? '默认 (Chief)' : 'Default (Chief)'}</option>
            {profiles.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          {!detail && view === 'jobs' ? (
            <button
              type="button"
              data-oria-core-cron-create-toggle
              onClick={startCreate}
              className="inline-flex items-center gap-1.5 rounded-md bg-control px-2.5 py-1 text-xs text-text-200 hover:bg-control-hover"
            >
              <Plus size={13} aria-hidden="true" />
              {t.newJob}
            </button>
          ) : null}
        </>
      }
      flushContent
    >
      {detail ? (
        <OriaCoreHubDetailState
          loading={controller.detailLoading}
          error={
            controller.detailError && formatOriaCoreComposerError(controller.detailError, language)
          }
          copy={copy}
        >
          <div data-oria-core-hub-detail className="p-4">
            <button
              type="button"
              onClick={controller.closeDetail}
              className="mb-2 rounded-md bg-control px-2 py-1 text-xs text-text-200 hover:bg-control-hover"
            >
              {language === 'zh' ? '返回列表' : 'Back to list'}
            </button>
            <dl className="space-y-2 text-[11px]">
              {(
                [
                  [t.schedule, detail.detail.scheduleDisplay],
                  [t.deliver, deliveryTargetName(deliveryTargets, detail.detail.deliver ?? '')],
                  [t.provider, detail.detail.provider],
                  [t.model, detail.detail.model],
                  [t.workdir, detail.detail.workdir],
                  [
                    t.approvalPolicy,
                    detail.detail.approvalPolicy === 'deny' ? t.denyApproval : null,
                  ],
                  [t.lastRun, detail.detail.lastRunAt ?? t.never],
                  [t.runResult, detailRun?.runLabel ?? null],
                  [
                    t.deliveryStatus,
                    detailRun
                      ? [detailRun.deliveryLabel, detailRun.errorText].filter(Boolean).join(' · ')
                      : null,
                  ],
                  [t.nextRun, detailRun?.nextLabel ?? detail.detail.nextRunAt ?? t.never],
                  [
                    t.lastError,
                    detail.detail.lastError &&
                      formatOriaCoreComposerError(detail.detail.lastError, language),
                  ],
                ] as Array<[string, string | null]>
              ).map(([label, value]) =>
                value ? (
                  <div key={label} className="flex gap-2">
                    <dt className="w-24 shrink-0 text-text-500">{label}</dt>
                    <dd className="min-w-0 break-words text-text-200">{value}</dd>
                  </div>
                ) : null
              )}
              {detail.detail.redelivery && (
                <CronRedelivery
                  key={JSON.stringify([profile, detail.name, detail.detail.redelivery.executionId])}
                  language={language}
                  profile={profile}
                  jobId={detail.name}
                  deliveryName={deliveryTargetName(deliveryTargets, detail.detail.deliver ?? '')}
                  redelivery={detail.detail.redelivery}
                  disabled={formOpen}
                  onRefresh={() => controller.openCronJobDetail(detail.name)}
                />
              )}
              {detail.detail.prompt ? (
                <div>
                  <dt className="mb-1 text-text-500">{t.prompt}</dt>
                  <dd className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-md border border-border-subtle bg-surface-950 p-3 text-text-200">
                    {detail.detail.prompt}
                  </dd>
                </div>
              ) : null}
            </dl>
          </div>
        </OriaCoreHubDetailState>
      ) : controller.loading && !jobs ? (
        <OriaCoreHubLoadingState copy={copy} />
      ) : controller.error && !jobs ? (
        <OriaCoreHubErrorState
          copy={copy}
          error={formatOriaCoreComposerError(controller.error, language)}
          onRetry={controller.refresh}
        />
      ) : (
        // embedded（Settings）下卡片由 chrome 包裹，行自带 px-4；dialog（能力中心悬浮窗）保留自身边距
        <div className={mode === 'embedded' ? 'space-y-3' : 'space-y-3 p-3'}>
          {cron.error ? (
            <div data-oria-core-cron-mutation-error>
              <SettingsStateRow
                state="error"
                title={t.mutationFailed}
                description={formatOriaCoreComposerError(cron.error, language)}
              />
            </div>
          ) : null}
          {view === 'jobs' ? (
            <>
              {formOpen ? (
                <form
                  data-oria-core-cron-form
                  onSubmit={(event) => {
                    event.preventDefault();
                    submitForm();
                  }}
                  className="space-y-2 rounded-md border border-border-subtle bg-panel-elevated/60 p-3"
                >
                  <p className="text-xs font-medium text-text-100">
                    {editJob ? t.editTitle : t.createTitle}
                  </p>
                  <label className="block">
                    <span className="text-[11px] text-text-500">{t.nameOptional}</span>
                    <input
                      value={form.name}
                      onChange={(event) =>
                        setForm((current) => ({ ...current, name: event.target.value }))
                      }
                      data-oria-core-cron-field-name
                      className="mt-1 w-full rounded-md border border-border bg-surface-950 px-2 py-1.5 text-xs text-text-100 outline-none focus:border-accent"
                    />
                  </label>
                  <label className="block">
                    <span className="text-[11px] text-text-500">
                      {t.prompt} <span className="text-danger">*</span>
                    </span>
                    <textarea
                      value={form.prompt}
                      onChange={(event) =>
                        setForm((current) => ({ ...current, prompt: event.target.value }))
                      }
                      rows={3}
                      data-oria-core-cron-field-prompt
                      className="mt-1 w-full rounded-md border border-border bg-surface-950 px-2 py-1.5 text-xs text-text-100 outline-none focus:border-accent"
                    />
                  </label>
                  <div>
                    <span className="text-[11px] text-text-500">
                      {cronScheduleCopy.schedule[language]} <span className="text-danger">*</span>
                    </span>
                    <CronSchedulePicker
                      value={scheduleDraft.weekday}
                      schedule={scheduleDraft}
                      language={language}
                      original={editJob?.schedule}
                      invalid={scheduleInvalid}
                      disabled={cron.saving}
                      onChange={setScheduleDraft}
                      fieldClassName="mt-1 w-full rounded-md border border-border bg-surface-950 px-2 py-1.5 text-xs text-text-100 outline-none focus:border-accent"
                      buttonClassName="rounded-full border border-border-subtle bg-control px-2 py-1 text-xs text-text-300 hover:bg-control-hover aria-pressed:border-accent aria-pressed:text-accent disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <span className="text-[11px] text-text-500">
                      {cronScheduleCopy.delivery[language]}
                    </span>
                    <CronDeliverySelect
                      value={form.deliver}
                      targets={deliveryTargets}
                      language={language}
                      loading={cron.deliveryTargetsLoading}
                      failed={Boolean(cron.error && !deliveryTargets)}
                      onRetry={controller.loadCronFormData}
                      disabled={cron.saving}
                      className="mt-1 w-full rounded-md border border-border bg-surface-950 px-2 py-1.5 text-xs text-text-100 outline-none focus:border-accent disabled:opacity-50"
                      onChange={(deliver) => setForm((current) => ({ ...current, deliver }))}
                    />
                  </div>
                  <label className="block">
                    <span className="text-[11px] text-text-500">{t.model}</span>
                    <select
                      data-oria-core-cron-model-catalog
                      value={selectedModel}
                      onChange={(event) => {
                        const { value, selectedOptions } = event.currentTarget;
                        if (value === 'custom') {
                          setForm((current) => ({ ...current, customModel: true }));
                          return;
                        }
                        const selected = selectedOptions[0];
                        if (!selected || selected.disabled) return;
                        const { provider = '', model = '' } = selected.dataset;
                        setForm((current) => ({ ...current, model, provider, customModel: false }));
                      }}
                      className="mt-1 w-full rounded-md border border-border bg-surface-950 px-2 py-1.5 text-xs text-text-100 outline-none focus:border-accent"
                    >
                      <option value="">{t.followModel}</option>
                      {unlistedModel && (
                        <option value={selectedModel} disabled>
                          {[t.savedModel, form.provider, form.model].filter(Boolean).join(' · ')}
                        </option>
                      )}
                      {groups.map((group) => (
                        <optgroup key={group.slug} label={group.name}>
                          {group.models.map((model) => (
                            <option
                              key={model.model}
                              value={JSON.stringify([group.slug, model.model])}
                              data-provider={group.slug}
                              data-model={model.model}
                            >
                              {group.name} ·{' '}
                              {sanitizeBrandDisplayText(model.name || model.model, language)}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                      <option value="custom">{t.customModel}</option>
                    </select>
                  </label>
                  {modelCatalog.loading && !catalog ? (
                    <p className="text-[11px] text-text-500">{t.loadingModels}</p>
                  ) : modelCatalog.error ? (
                    <p className="text-[11px] text-text-500">
                      {t.modelsError}{' '}
                      <button
                        type="button"
                        className="text-accent hover:underline"
                        onClick={() => void modelCatalog.refresh({ force: true })}
                      >
                        {t.retry}
                      </button>
                    </p>
                  ) : null}
                  {form.customModel && (
                    <div className="flex gap-2">
                      <label className="min-w-0 flex-1">
                        <span className="text-[11px] text-text-500">{t.modelId}</span>
                        <input
                          value={form.model}
                          onChange={(event) =>
                            setForm((current) => ({ ...current, model: event.target.value }))
                          }
                          data-oria-core-cron-field-model
                          className="mt-1 w-full rounded-md border border-border bg-surface-950 px-2 py-1.5 text-xs text-text-100 outline-none focus:border-accent"
                        />
                      </label>
                      <label className="min-w-0 flex-1">
                        <span className="text-[11px] text-text-500">{t.providerOptional}</span>
                        <input
                          value={form.provider}
                          onChange={(event) =>
                            setForm((current) => ({ ...current, provider: event.target.value }))
                          }
                          data-oria-core-cron-field-provider
                          className="mt-1 w-full rounded-md border border-border bg-surface-950 px-2 py-1.5 text-xs text-text-100 outline-none focus:border-accent"
                        />
                      </label>
                    </div>
                  )}
                  <label className="block">
                    <span className="text-[11px] text-text-500">{t.workdirOptional}</span>
                    <input
                      value={form.workdir}
                      onChange={(event) =>
                        setForm((current) => ({ ...current, workdir: event.target.value }))
                      }
                      list={projects.length ? projectListId : undefined}
                      data-oria-core-cron-field-workdir
                      maxLength={4096}
                      className="mt-1 w-full rounded-md border border-border bg-surface-950 px-2 py-1.5 text-xs text-text-100 outline-none focus:border-accent"
                    />
                    {projects.length ? (
                      <datalist id={projectListId}>
                        {projects.map((project) => (
                          <option
                            key={project.rootPath}
                            value={project.rootPath}
                            label={project.name}
                          />
                        ))}
                      </datalist>
                    ) : null}
                    <span className="mt-0.5 block text-[10px] text-text-500">{t.workdirHint}</span>
                  </label>
                  <label className="block">
                    <span className="text-[11px] text-text-500">{t.terminalBackend}</span>
                    <select
                      value={form.terminalBackend}
                      onChange={(event) => {
                        const terminalBackend = event.target.value;
                        setForm((current) => ({ ...current, terminalBackend }));
                      }}
                      data-oria-core-cron-field-terminal-backend
                      className="mt-1 w-full rounded-md border border-border bg-surface-950 px-2 py-1.5 text-xs text-text-100 outline-none focus:border-accent"
                    >
                      <option value="">{t.inheritTerminalBackend}</option>
                      {terminalBackends
                        .filter(
                          (backend) =>
                            backend.status === 'ready' || backend.name === form.terminalBackend
                        )
                        .map((backend) => (
                          <option key={backend.name} value={backend.name}>
                            {backend.label}
                          </option>
                        ))}
                      {form.terminalBackend &&
                      !terminalBackends.some((backend) => backend.name === form.terminalBackend) ? (
                        <option value={form.terminalBackend}>{form.terminalBackend}</option>
                      ) : null}
                    </select>
                  </label>
                  {result === null && (
                    <p role="status" className="text-[11px] text-text-500">
                      {t.terminalLoadFailed}{' '}
                      <button
                        type="button"
                        className="text-accent hover:underline"
                        onClick={() => setTerminalRequest((n) => n + 1)}
                      >
                        {t.retry}
                      </button>
                    </p>
                  )}
                  <label className="block">
                    <span className="text-[11px] text-text-500">{t.approvalPolicy}</span>
                    <select
                      value={form.denyApproval ? 'deny' : 'inherit'}
                      onChange={(event) =>
                        setForm((current) => ({
                          ...current,
                          denyApproval: event.target.value === 'deny',
                        }))
                      }
                      data-oria-core-cron-field-approval
                      className="mt-1 w-full rounded-md border border-border bg-surface-950 px-2 py-1.5 text-xs text-text-100 outline-none focus:border-accent"
                    >
                      <option value="inherit">{t.inheritApproval}</option>
                      <option value="deny">{t.denyApproval}</option>
                    </select>
                  </label>
                  {!form.prompt.trim() ? (
                    <p className="text-[10px] text-text-500">{t.promptRequired}</p>
                  ) : null}
                  {!draftSchedule ? (
                    <p className="text-[10px] text-text-500">{t.scheduleRequired}</p>
                  ) : null}
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      data-oria-core-cron-save
                      disabled={cron.saving || !form.prompt.trim() || !scheduleValid}
                      className="inline-flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1.5 text-xs text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                    >
                      {cron.saving ? (
                        <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                      ) : null}
                      {cron.saving ? t.saving : editJob ? t.update : t.create}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setFormOpen(false);
                        setEditJob(null);
                      }}
                      disabled={cron.saving}
                      className="rounded-md bg-control px-2.5 py-1.5 text-xs text-text-300 hover:bg-control-hover disabled:opacity-50"
                    >
                      {t.cancel}
                    </button>
                  </div>
                </form>
              ) : null}
              {runJob && runView && (
                <div
                  data-oria-core-cron-run-confirm
                  className="space-y-2 rounded-md border border-border-subtle bg-panel-elevated/60 p-3"
                >
                  <p className="text-xs font-medium text-text-100">
                    {runJob.enabled
                      ? t.runConfirmTitle
                      : runTarget?.mode === 'once'
                        ? t.runOncePausedConfirmTitle
                        : t.resumeRunConfirmTitle}
                  </p>
                  <p className="text-[11px] text-text-400">
                    {runJob.enabled
                      ? t.runKeepsSchedule
                      : runTarget?.mode === 'once'
                        ? t.runOncePausedKeepsPaused
                        : t.runResumesSchedule}
                  </p>
                  <p className="text-[11px] text-text-400">
                    {t.runSavedTarget}:{' '}
                    {cronDeliverSource(runJob.deliver, deliveryTargets) === 'runtime'
                      ? deliveryTargetName(deliveryTargets, runJob.deliver ?? '')
                      : cronDeliverSource(runJob.deliver, deliveryTargets) === 'local-default'
                        ? cronScheduleCopy.deliverySourceDefault[language]
                        : `${cronScheduleCopy.deliverySourceUnknown[language]}: ${runJob.deliver}`}
                  </p>
                  <p className="text-[11px] text-text-400">
                    {runView.runLabel}
                    {runView.deliveryLabel ? ` · ${runView.deliveryLabel}` : ''}
                    {runView.errorText
                      ? ` · ${formatOriaCoreComposerError(runView.errorText, language)}`
                      : ''}
                  </p>
                  {deliverChanged && formOpen ? (
                    <p data-oria-core-cron-run-delivery-draft className="text-[11px] text-danger">
                      {language === 'zh'
                        ? '投递目标的修改尚未保存，先保存或取消后再运行。'
                        : 'The delivery change is unsaved. Save or cancel it before running.'}
                    </p>
                  ) : null}
                  {editingThisJob ? (
                    <p className="text-[11px] text-danger">{t.runBlockedDraft}</p>
                  ) : null}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      data-oria-core-cron-confirm-run
                      disabled={
                        Boolean(cron.triggering[runJob.id]) ||
                        editingThisJob ||
                        (deliverChanged && formOpen)
                      }
                      data-oria-core-cron-confirm-run-once-paused={
                        !runJob.enabled && runTarget?.mode === 'once' ? '' : undefined
                      }
                      onClick={() => {
                        setRunTarget(null);
                        if (!runJob.enabled && runTarget?.mode === 'once') {
                          runOncePaused(runJob.id);
                          return;
                        }
                        controller.triggerCronJob(runJob.id);
                      }}
                      className="rounded-md bg-accent px-2.5 py-1.5 text-xs text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                    >
                      {!runJob.enabled && runTarget?.mode === 'once'
                        ? t.runOncePausedConfirm
                        : runTarget?.mode === 'resume'
                          ? language === 'zh'
                            ? '恢复定时并立即运行'
                            : 'Resume schedule and run now'
                          : runView.kind === 'delivery_failed'
                            ? language === 'zh'
                              ? '重新生成并投递'
                              : 'Regenerate and deliver'
                            : t.runConfirm}
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(cron.triggering[runJob.id])}
                      onClick={() => setRunTarget(null)}
                      className="rounded-md bg-control px-2.5 py-1.5 text-xs text-text-300 hover:bg-control-hover disabled:opacity-50"
                    >
                      {t.cancel}
                    </button>
                  </div>
                </div>
              )}
              {!jobs?.length ? (
                <OriaCoreHubEmptyState copy={copy} />
              ) : (
                <div data-oria-core-hub-list data-oria-core-cron-row-stack>
                  <SettingsRowStack>
                    {jobs.map((job) => {
                      const busy = Boolean(cron.pausing[job.id] || cron.triggering[job.id]);
                      const confirming = cron.deleteTarget === job.id;
                      const run = cronRunView(
                        {
                          enabled: job.enabled,
                          state: job.state,
                          lastRunAt: job.lastRunAt,
                          lastStatus: job.lastStatus,
                          lastError: job.lastError,
                          lastDeliveryError: job.lastDeliveryError,
                          nextRunAt: job.nextRunAt,
                          deliver: job.deliver,
                        },
                        language
                      );
                      const blockedByDraft = formOpen && editJob?.id === job.id && !!editJob;
                      return (
                        <SettingsRow
                          key={job.id}
                          title={
                            <button
                              type="button"
                              onClick={() => controller.openCronJobDetail(job.id)}
                              className="min-w-0 text-left"
                            >
                              {job.name || job.id}
                            </button>
                          }
                          description={[
                            job.scheduleDisplay ||
                              job.schedule?.display ||
                              job.schedule?.expr ||
                              '—',
                            cronDeliverSource(job.deliver, deliveryTargets) === 'runtime'
                              ? deliveryTargetName(deliveryTargets, job.deliver ?? '')
                              : cronDeliverSource(job.deliver, deliveryTargets) === 'local-default'
                                ? cronScheduleCopy.deliverySourceDefault[language]
                                : `${cronScheduleCopy.deliverySourceUnknown[language]}: ${job.deliver}`,
                            run.runLabel,
                            run.deliveryLabel,
                            run.nextLabel,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        >
                          <SettingsActionGroup>
                            <button
                              type="button"
                              data-oria-core-cron-edit
                              aria-label={`${t.edit} ${job.name || job.id}`}
                              title={t.edit}
                              onClick={() => startEdit(job.id, job)}
                              disabled={busy || cron.deleting}
                              className="rounded p-1 text-text-500 transition-colors hover:bg-control-hover hover:text-text-100 disabled:opacity-50"
                            >
                              <Pencil size={13} aria-hidden="true" />
                            </button>
                            <Toggle
                              checked={job.enabled}
                              aria-label={job.enabled ? t.pause : t.resume}
                              onChange={() =>
                                job.enabled
                                  ? controller.pauseCronJob(job.id)
                                  : controller.resumeCronJob(job.id)
                              }
                              disabled={busy || cron.deleting}
                            />
                            <button
                              type="button"
                              data-oria-core-cron-trigger
                              aria-label={`${job.enabled ? t.trigger : t.resumeAndRun} ${
                                job.name || job.id
                              }`}
                              title={
                                blockedByDraft
                                  ? t.runBlockedDraft
                                  : job.enabled
                                    ? t.trigger
                                    : t.resumeAndRun
                              }
                              onClick={() =>
                                setRunTarget({
                                  id: job.id,
                                  mode: job.enabled ? 'run' : 'resume',
                                  profile,
                                  deliver: job.deliver,
                                  prompt: job.prompt,
                                })
                              }
                              disabled={busy || cron.deleting || blockedByDraft}
                              className="rounded p-1 text-text-500 transition-colors hover:bg-control-hover hover:text-text-100 disabled:opacity-50"
                            >
                              <Zap size={13} aria-hidden="true" />
                            </button>
                            {!job.enabled && canRunOncePaused(job.id) ? (
                              <button
                                type="button"
                                data-oria-core-cron-run-once-paused
                                aria-label={`${t.runOncePaused} ${job.name || job.id}`}
                                title={blockedByDraft ? t.runBlockedDraft : t.runOncePaused}
                                onClick={() =>
                                  setRunTarget({
                                    id: job.id,
                                    mode: 'once',
                                    profile,
                                    deliver: job.deliver,
                                    prompt: job.prompt,
                                  })
                                }
                                disabled={busy || cron.deleting || blockedByDraft}
                                className="rounded p-1 text-text-500 transition-colors hover:bg-control-hover hover:text-text-100 disabled:opacity-50"
                              >
                                <Play size={13} aria-hidden="true" />
                              </button>
                            ) : null}
                            {confirming ? (
                              <span
                                data-oria-core-cron-delete-confirm
                                className="flex items-center gap-1.5"
                              >
                                <button
                                  type="button"
                                  data-oria-core-cron-confirm-delete
                                  onClick={controller.confirmCronDelete}
                                  disabled={cron.deleting}
                                  className="rounded bg-danger/10 px-2 py-1 text-[10px] text-danger hover:bg-danger/20 disabled:opacity-50"
                                >
                                  {cron.deleting ? t.deleting : t.confirmDelete}
                                </button>
                                <button
                                  type="button"
                                  onClick={controller.cancelCronDelete}
                                  disabled={cron.deleting}
                                  className="rounded bg-control px-2 py-1 text-[10px] text-text-300 hover:bg-control-hover disabled:opacity-50"
                                >
                                  {t.cancel}
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                data-oria-core-cron-delete
                                aria-label={`${t.delete} ${job.name || job.id}`}
                                title={t.delete}
                                onClick={() => controller.requestCronDelete(job.id)}
                                disabled={busy || cron.deleting}
                                className="rounded p-1 text-text-500 transition-colors hover:bg-danger/10 hover:text-danger disabled:opacity-50"
                              >
                                <Trash2 size={13} aria-hidden="true" />
                              </button>
                            )}
                          </SettingsActionGroup>
                        </SettingsRow>
                      );
                    })}
                  </SettingsRowStack>
                </div>
              )}
            </>
          ) : selectedBlueprint ? (
            <div className="space-y-2">
              <button
                type="button"
                data-oria-core-blueprint-back
                onClick={() => setSelectedBlueprint(null)}
                className="inline-flex items-center gap-1.5 rounded-md bg-control px-2 py-1 text-xs text-text-200 hover:bg-control-hover"
              >
                <X size={12} aria-hidden="true" />
                {t.backToTemplates}
              </button>
              <form
                data-oria-core-blueprint-form
                onSubmit={(event) => {
                  event.preventDefault();
                  submitBlueprint();
                }}
                className="space-y-2 rounded-md border border-border-subtle bg-panel-elevated/60 p-3"
              >
                <p className="text-sm font-medium text-text-100">{selectedBlueprint.title}</p>
                <p className="text-[11px] text-text-400">{selectedBlueprint.description}</p>
                <p className="text-[10px] text-text-500">
                  {t.category}: {selectedBlueprint.category}
                  {selectedBlueprint.tags.length
                    ? ` · ${t.tags}: ${selectedBlueprint.tags.join(', ')}`
                    : ''}
                </p>
                {selectedBlueprint.fields.map((field) => (
                  <label className="block" key={field.name}>
                    <span className="text-[11px] text-text-500">
                      {field.label}
                      {field.optional ? ` (${t.optional})` : ` (${t.required})`}
                    </span>
                    <BlueprintFieldControl
                      field={field}
                      value={blueprintValues[field.name] ?? ''}
                      deliveryTargets={deliveryTargets}
                      dataAttribute={field.name}
                      onChange={(next) =>
                        setBlueprintValues((current) => ({ ...current, [field.name]: next }))
                      }
                    />
                    {field.help && field.type !== 'text' ? (
                      <span className="mt-0.5 block text-[10px] text-text-500">{field.help}</span>
                    ) : null}
                  </label>
                ))}
                {missingBlueprintFields.length ? (
                  <p data-oria-core-blueprint-required-missing className="text-[10px] text-danger">
                    {t.blueprintMissingRequired}
                  </p>
                ) : null}
                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    data-oria-core-blueprint-instantiate
                    disabled={cron.instantiating || missingBlueprintFields.length > 0}
                    className="inline-flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1.5 text-xs text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                  >
                    {cron.instantiating ? (
                      <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                    ) : null}
                    {cron.instantiating ? t.instantiating : t.instantiate}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedBlueprint(null)}
                    disabled={cron.instantiating}
                    className="rounded-md bg-control px-2.5 py-1.5 text-xs text-text-300 hover:bg-control-hover disabled:opacity-50"
                  >
                    {t.cancel}
                  </button>
                </div>
              </form>
            </div>
          ) : (
            <>
              <AutomationRecipesGrid
                key={profile ?? ''}
                language={language}
                deliveryTargets={deliveryTargets}
                jobs={jobs}
                saving={cron.saving}
                workdir={projects.length === 1 ? projects[0]?.rootPath : undefined}
                onEnable={controller.createCronJob}
              />
              {cron.blueprintsLoading && !cron.blueprints ? (
                <p className="py-6 text-center text-xs text-text-400">{t.blueprintsLoading}</p>
              ) : blueprints?.length ? (
                <div data-oria-core-blueprint-gallery>
                  <h3 className="px-4 pb-2 text-xs font-medium text-text-400">
                    {t.blueprintGallery}
                  </h3>
                  <SettingsRowStack>
                    {blueprints.map((blueprint) => (
                      <SettingsRow
                        key={blueprint.key}
                        title={blueprint.title}
                        description={blueprint.description}
                      >
                        <button
                          type="button"
                          data-oria-core-blueprint-select
                          onClick={() => openBlueprint(blueprint)}
                          className="rounded-md bg-control px-2.5 py-1.5 text-xs text-text-200 hover:bg-control-hover"
                        >
                          {blueprint.key === 'morning-brief' ? t.configureBrief : t.instantiate}
                        </button>
                      </SettingsRow>
                    ))}
                  </SettingsRowStack>
                </div>
              ) : null}
            </>
          )}
        </div>
      )}
    </HubPanelChrome>
  );
}
