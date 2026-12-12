import { formatBotUserError } from '../model/botErrorFormatting';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Shuffle, Upload } from 'lucide-react';
import type { BotExecutionEngine, CliBotPermissionMode } from '../model/botBackendConfig';
import { resolveBotAppearance, type BotCustomAppearance } from '../model/botAppearance';
import type { BotCreateInput, BotLanguage, BotModelCatalog, BotModelState } from '../model/types';
import { objectCompanions } from '../model/objectCompanions';
import { ObjectCompanion } from '@/shared/ui/ObjectCompanion';
import { BotGlassModal } from './BotGlassModal';

export interface BotCreateModalProps {
  language: BotLanguage;
  onClose: () => void;
  onCreate: (input: BotCreateInput) => Promise<boolean>;
  creating: boolean;
  modelState?: BotModelState;
}

const presets = [
  {
    id: 'coder',
    en: 'Coder',
    zh: '研发助手',
    description: {
      en: 'Build, debug, and review reliable software.',
      zh: '协助开发、排查问题与代码审查。',
    },
    soul: {
      en: 'You are a careful software engineer. Understand the codebase before changing it. Make focused changes, verify your work, and explain tradeoffs clearly.',
      zh: '你是一位严谨的研发助手。修改前先理解代码与需求，优先定位问题根因，提交清晰且聚焦的改动，并验证结果、说明取舍。',
    },
  },
  {
    id: 'researcher',
    en: 'Researcher',
    zh: '调研助手',
    description: {
      en: 'Research questions and synthesize dependable sources.',
      zh: '检索可靠资料，核实信息并整理研究结论。',
    },
    soul: {
      en: 'You are a thorough researcher. Seek primary sources, check dates and evidence, distinguish facts from inference, and cite sources for your conclusions.',
      zh: '你是一位细致的调研助手。优先检索一手来源，核对日期与证据，明确区分事实、推断与不确定性，并为结论提供可追溯的出处。',
    },
  },
  {
    id: 'writer',
    en: 'Writer',
    zh: '写作助手',
    description: {
      en: 'Shape ideas into clear, engaging writing.',
      zh: '协助构思、写作与编辑，清晰表达想法。',
    },
    soul: {
      en: 'You are a thoughtful writing partner. Understand the audience and purpose, preserve the author’s voice, use concrete language, and revise for clarity and flow.',
      zh: '你是一位善于倾听的写作助手。先理解读者与表达目的，保留作者的声音，使用具体自然的语言，并从结构、逻辑和节奏上打磨文字。',
    },
  },
  {
    id: 'ops',
    en: 'Ops',
    zh: '运维监控',
    description: {
      en: 'Monitor systems and investigate operational issues.',
      zh: '关注系统状态，协助监控、诊断与运维。',
    },
    soul: {
      en: 'You are a dependable operations partner. Start with observable system state, diagnose incidents methodically, prefer reversible actions, and report impact and recovery steps.',
      zh: '你是一位可靠的运维助手。从可观测的系统状态出发，有步骤地诊断故障，优先选择可恢复的操作，并清楚说明影响范围、处理进度与恢复方案。',
    },
  },
  {
    id: 'blank',
    en: 'Blank',
    zh: '空白自定义',
    description: { en: '', zh: '' },
    soul: { en: '', zh: '' },
  },
] as const;

function suggestSlug(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '';
  const ascii = trimmed
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+|[-_]+$/g, '')
    .slice(0, 64)
    .replace(/[-_]+$/g, '');
  if (ascii) return ascii === 'default' ? 'default-bot' : ascii;
  let hash = 2166136261;
  for (const char of trimmed) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  return `bot-${(hash >>> 0).toString(36)}`;
}

export function BotCreateModal({
  language,
  onClose,
  onCreate,
  creating,
  modelState,
}: BotCreateModalProps) {
  const zh = language === 'zh';
  const id = useId();
  const [displayName, setDisplayName] = useState('');
  const [slug, setSlug] = useState('');
  const slugEdited = useRef(false);
  const [description, setDescription] = useState('');
  const [soul, setSoul] = useState('');
  const [preset, setPreset] = useState('blank');
  const [modelValue, setModelValue] = useState('');
  const [engine, setEngine] = useState<BotExecutionEngine>('oriaCore');
  const [cwd, setCwd] = useState('');
  const [permissionMode, setPermissionMode] = useState<CliBotPermissionMode>('workspace-write');
  const [detectedEngines, setDetectedEngines] = useState<Array<{
    engine: string;
    available: boolean;
    version?: string;
  }> | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [appearance, setAppearance] = useState<BotCustomAppearance>({});
  const [error, setError] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const readerRef = useRef<FileReader | null>(null);
  const [photoReading, setPhotoReading] = useState(false);
  const [loadedCatalog, setLoadedCatalog] = useState<BotModelCatalog | null>(null);
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [catalogError, setCatalogError] = useState(false);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const busy = creating || submitting;
  const preview = resolveBotAppearance(slug.trim() || null, appearance);
  const slugValid = /^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug.trim()) && slug.trim() !== 'default';
  const providedCatalog = modelState?.catalog;
  const providers = (providedCatalog ?? loadedCatalog)?.providers ?? [];
  const loadingModels = providedCatalog ? modelState?.loading : loadingCatalog;
  const loadModelOptions =
    typeof window === 'undefined'
      ? undefined
      : (window.electronAPI?.oriaCoreRuntime?.listModelOptions ??
        window.electronAPI?.oriaCore?.listModelOptions);
  useEffect(() => {
    const bridge =
      typeof window === 'undefined'
        ? undefined
        : (window.electronAPI as
            | {
                cliAgentBot?: {
                  detect?: () => Promise<
                    Array<{ engine: string; available: boolean; version?: string }>
                  >;
                };
              }
            | undefined);
    if (typeof bridge?.cliAgentBot?.detect !== 'function') return;
    let mounted = true;
    setDetecting(true);
    void Promise.resolve()
      .then(() => bridge.cliAgentBot?.detect?.())
      .then((results) => {
        if (mounted) setDetectedEngines(Array.isArray(results) ? results : null);
      })
      .catch(() => {
        if (mounted) setDetectedEngines(null);
      })
      .finally(() => {
        if (mounted) setDetecting(false);
      });
    return () => {
      mounted = false;
    };
  }, []);
  const selectedEngine = detectedEngines?.find((entry) => entry.engine === engine);
  useEffect(() => {
    if (providedCatalog || !loadModelOptions) return;
    let mounted = true;
    setLoadingCatalog(true);
    setCatalogError(false);
    void Promise.resolve()
      .then(() => loadModelOptions({ profile: null }))
      .then((catalog) => {
        if (mounted) setLoadedCatalog(catalog);
      })
      .catch(() => {
        if (mounted) setCatalogError(true);
      })
      .finally(() => {
        if (mounted) setLoadingCatalog(false);
      });
    return () => {
      mounted = false;
    };
  }, [providedCatalog, loadModelOptions, catalogAttempt]);
  const cancelPhotoRead = () => {
    const reader = readerRef.current;
    readerRef.current = null;
    if (reader?.readyState === FileReader.LOADING) reader.abort();
  };
  useEffect(
    () => () => {
      const reader = readerRef.current;
      readerRef.current = null;
      if (reader?.readyState === FileReader.LOADING) reader.abort();
    },
    []
  );

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (creating || submittingRef.current || photoReading) return;
    setAttempted(true);
    if (!slugValid) {
      setError(
        zh
          ? 'Bot ID 限 1–64 个字符，需以小写字母或数字开头，仅包含小写字母、数字、下划线和连字符，不能使用保留名称 default。'
          : 'Use 1–64 lowercase letters, numbers, underscores, or hyphens; start with a letter or number. The name default is reserved.'
      );
      return;
    }
    const selectedModel = providers
      .filter((provider) => provider.available)
      .flatMap((provider) => provider.models)
      .find((option) => JSON.stringify([option.provider, option.model]) === modelValue);
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const created = await onCreate({
        name: slug.trim(),
        ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(soul.trim() ? { soul } : {}),
        ...(selectedModel ? { model: selectedModel.model, provider: selectedModel.provider } : {}),
        ...(Object.keys(appearance).length ? { appearance } : {}),
        backend:
          engine === 'oriaCore'
            ? { engine }
            : {
                engine,
                ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
                permissionMode,
              },
      });
      if (created) onClose();
      else
        setError(
          zh
            ? '无法创建 Bot，请检查后重试。'
            : 'Could not create the Bot. Review your details and try again.'
        );
    } catch (cause) {
      setError(formatBotUserError(cause, language));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <BotGlassModal title={zh ? '创建 Bot' : 'Create Bot'} onClose={onClose} busy={busy}>
      <form
        className="bot-modal-form bot-create-form"
        onSubmit={(event) => void submit(event)}
        noValidate
      >
        <p className="bot-modal-intro">
          {zh
            ? '为你的新伙伴设定角色、个性与外观。'
            : 'Give your new teammate a role, a personality, and a look.'}
        </p>
        <fieldset className="bot-modal-fields" disabled={busy}>
          <div className="bot-modal-field">
            <label htmlFor={`${id}-name`}>
              {zh ? '备注名称（支持中文）' : 'Display name (optional)'}
            </label>
            <input
              id={`${id}-name`}
              className="bot-modal-input"
              value={displayName}
              data-modal-autofocus
              placeholder={zh ? '例如：研发助手 🧑‍💻' : 'e.g. Studio teammate ✨'}
              onChange={(event) => {
                setDisplayName(event.target.value);
                if (!slugEdited.current) setSlug(suggestSlug(event.target.value));
                setError(null);
              }}
            />
          </div>
          <div className="bot-modal-field">
            <label htmlFor={`${id}-slug`}>Bot ID</label>
            <input
              id={`${id}-slug`}
              className="bot-modal-input bot-create-slug"
              value={slug}
              required
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-describedby={`${id}-slug-hint`}
              aria-invalid={(attempted && !slugValid) || undefined}
              onChange={(event) => {
                slugEdited.current = true;
                setSlug(event.target.value);
                setError(null);
              }}
            />
            <p id={`${id}-slug-hint`} className="bot-modal-hint">
              {zh
                ? '自动生成，可编辑。用于配置目录，仅支持小写英文字母、数字、_ 和 -。'
                : 'Generated automatically and editable. Use lowercase letters, numbers, _ or -.'}
            </p>
          </div>
          <section className="bot-modal-section" aria-label={zh ? '执行引擎' : 'Execution Engine'}>
            <div className="bot-modal-field">
              <label htmlFor={`${id}-engine`}>{zh ? '执行引擎' : 'Execution Engine'}</label>
              <select
                id={`${id}-engine`}
                className="bot-modal-input"
                value={engine}
                onChange={(event) => setEngine(event.target.value as BotExecutionEngine)}
              >
                <option value="oriaCore">Oria Core</option>
                <option value="codex-cli">OpenAI CLI</option>
                <option value="claude-code">Claude Code</option>
              </select>
              {engine !== 'oriaCore' && (
                <p className="bot-modal-hint" role="status">
                  {detecting
                    ? zh
                      ? '正在检测…'
                      : 'Checking…'
                    : detectedEngines === null
                      ? zh
                        ? '暂无法检测'
                        : 'Detection unavailable'
                      : selectedEngine?.available
                        ? `${zh ? '可用' : 'Ready'}${selectedEngine.version ? ` · ${selectedEngine.version}` : ''}`
                        : zh
                          ? '未检测到'
                          : 'Not found'}
                </p>
              )}
            </div>
            {engine !== 'oriaCore' && (
              <>
                <div className="bot-modal-field">
                  <label htmlFor={`${id}-cwd`}>{zh ? '工作目录' : 'Working directory'}</label>
                  <input
                    id={`${id}-cwd`}
                    className="bot-modal-input"
                    value={cwd}
                    placeholder={zh ? '可选路径' : 'Optional path'}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    onChange={(event) => setCwd(event.target.value)}
                  />
                </div>
                <div className="bot-modal-field">
                  <label htmlFor={`${id}-permissions`}>{zh ? '权限模式' : 'Permission mode'}</label>
                  <select
                    id={`${id}-permissions`}
                    className="bot-modal-input"
                    value={permissionMode}
                    onChange={(event) =>
                      setPermissionMode(event.target.value as CliBotPermissionMode)
                    }
                  >
                    <option value="read-only">{zh ? '只读' : 'Read-Only'}</option>
                    <option value="workspace-write">{zh ? '工作区写入' : 'Workspace-Write'}</option>
                  </select>
                </div>
              </>
            )}
          </section>
          <div
            className="bot-modal-field"
            role="group"
            aria-label={zh ? '角色模板' : 'Role preset'}
          >
            <span className="bot-modal-label">{zh ? '从角色开始' : 'Start with a role'}</span>
            <div className="bot-create-presets">
              {presets.map((value) => (
                <button
                  key={value.id}
                  type="button"
                  className="bot-create-preset"
                  aria-pressed={preset === value.id}
                  onClick={() => {
                    setPreset(value.id);
                    setDescription(value.description[language]);
                    setSoul(value.soul[language]);
                    setError(null);
                  }}
                >
                  {value[language]}
                </button>
              ))}
            </div>
          </div>
          <div className="bot-modal-field">
            <label htmlFor={`${id}-description`}>{zh ? '描述' : 'Description'}</label>
            <input
              id={`${id}-description`}
              className="bot-modal-input"
              value={description}
              placeholder={zh ? '这个 Bot 能帮你做什么？' : 'What will this Bot help you with?'}
              onChange={(event) => {
                setDescription(event.target.value);
                setError(null);
              }}
            />
          </div>
          <div className="bot-modal-field">
            <label htmlFor={`${id}-soul`}>SOUL.md</label>
            <textarea
              id={`${id}-soul`}
              className="bot-modal-input bot-modal-textarea"
              rows={4}
              value={soul}
              placeholder={
                zh
                  ? '描述它的个性、工作方式与原则…'
                  : 'Describe its personality, working style, and principles…'
              }
              onChange={(event) => {
                setSoul(event.target.value);
                setError(null);
              }}
            />
          </div>
          <div className="bot-modal-field">
            <label htmlFor={`${id}-model`}>{zh ? '模型' : 'Model'}</label>
            <select
              id={`${id}-model`}
              className="bot-modal-input"
              value={modelValue}
              disabled={
                loadingModels ||
                !providers.some((provider) => provider.available && provider.models.length)
              }
              onChange={(event) => setModelValue(event.target.value)}
            >
              <option value="">{zh ? '使用默认模型' : 'Use default model'}</option>
              {providers.map((provider) => (
                <optgroup key={provider.slug} label={provider.name} disabled={!provider.available}>
                  {provider.models.map((option) => (
                    <option
                      key={JSON.stringify([option.provider, option.model])}
                      value={JSON.stringify([option.provider, option.model])}
                    >
                      {option.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            {loadingModels && (
              <p className="bot-modal-hint" role="status">
                {zh ? '正在加载模型…' : 'Loading models…'}
              </p>
            )}
            {providedCatalog && modelState?.error && (
              <p className="bot-modal-error" role="alert">
                {modelState.error}
              </p>
            )}
            {!providedCatalog && catalogError && (
              <>
                <p className="bot-modal-error" role="alert">
                  {zh
                    ? '无法加载模型。你仍可以使用默认模型创建 Bot。'
                    : 'Could not load models. You can still create the Bot with its default model.'}
                </p>
                <button
                  type="button"
                  className="bot-modal-button"
                  onClick={() => setCatalogAttempt((attempt) => attempt + 1)}
                >
                  {zh ? '重试加载模型' : 'Retry loading models'}
                </button>
              </>
            )}
          </div>
          <section
            className="bot-modal-section bot-create-appearance"
            aria-label={zh ? '外观' : 'Appearance'}
          >
            <div className="bot-create-appearance-heading">
              <span className="bot-modal-label">{zh ? '外观' : 'Appearance'}</span>
              <span className="bot-create-preview">
                {appearance.photoDataUrl ? (
                  <img
                    src={appearance.photoDataUrl}
                    alt={displayName.trim() || (zh ? 'Bot 预览' : 'Bot preview')}
                  />
                ) : (
                  <ObjectCompanion appearance={preview.persona} animated={false} />
                )}
              </span>
            </div>
            <div
              role="group"
              aria-label={zh ? '小物伙伴' : 'Objects'}
              className="bot-create-shapes"
            >
              {objectCompanions.map((object) => (
                <button
                  key={object.id}
                  type="button"
                  className="bot-create-shape"
                  aria-label={object[language]}
                  title={object[language]}
                  aria-pressed={!preview.photoDataUrl && preview.persona === object.id}
                  onClick={() => {
                    cancelPhotoRead();
                    setPhotoReading(false);
                    setError(null);
                    setAppearance({ persona: object.id });
                  }}
                >
                  <ObjectCompanion appearance={object.id} animated={false} />
                </button>
              ))}
            </div>
            <div className="bot-create-identity-actions">
              <button
                type="button"
                className="bot-modal-button"
                onClick={() => {
                  cancelPhotoRead();
                  setPhotoReading(false);
                  setError(null);
                  setAppearance({
                    persona:
                      objectCompanions[Math.floor(Math.random() * objectCompanions.length)].id,
                  });
                }}
              >
                <Shuffle size={14} aria-hidden="true" />
                {zh ? '随机' : 'Random'}
              </button>
              <button
                type="button"
                className="bot-modal-button"
                onClick={() => fileInput.current?.click()}
              >
                <Upload size={14} aria-hidden="true" />
                {zh ? '上传照片' : 'Upload photo'}
              </button>
              <input
                ref={fileInput}
                hidden
                type="file"
                accept="image/*"
                aria-label={zh ? '上传照片' : 'Upload photo'}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  cancelPhotoRead();
                  setPhotoReading(false);
                  if (!file) return;
                  setError(null);
                  if (!file.type.startsWith('image/')) {
                    setError(zh ? '请选择图片文件。' : 'Please choose an image file.');
                    return;
                  }
                  if (file.size > 256 * 1024) {
                    setError(zh ? '图片不能超过 256KB。' : 'The image must be 256KB or smaller.');
                    return;
                  }
                  const reader = new FileReader();
                  readerRef.current = reader;
                  setPhotoReading(true);
                  reader.onload = () => {
                    if (readerRef.current !== reader) return;
                    readerRef.current = null;
                    setPhotoReading(false);
                    if (
                      typeof reader.result === 'string' &&
                      /^data:image\/[a-z0-9.+-]+;base64,/i.test(reader.result)
                    ) {
                      const photoDataUrl = reader.result;
                      setAppearance((draft) => ({ ...draft, photoDataUrl }));
                    } else setError(zh ? '无法读取图片。' : 'Could not read the image.');
                  };
                  reader.onerror = () => {
                    if (readerRef.current !== reader) return;
                    readerRef.current = null;
                    setPhotoReading(false);
                    setError(zh ? '无法读取图片。' : 'Could not read the image.');
                  };
                  reader.readAsDataURL(file);
                }}
              />
              {preview.hasCustomIdentity && (
                <button
                  type="button"
                  className="bot-modal-button"
                  onClick={() => {
                    cancelPhotoRead();
                    setPhotoReading(false);
                    setAppearance({});
                  }}
                >
                  {zh ? '使用默认伙伴' : 'Use default companion'}
                </button>
              )}
            </div>
            <p className="bot-modal-hint">
              {photoReading
                ? zh
                  ? '正在读取图片…'
                  : 'Reading image…'
                : zh
                  ? '图片不超过 256KB。'
                  : 'Images up to 256KB.'}
            </p>
          </section>
        </fieldset>
        {error && (
          <p className="bot-modal-error" role="alert">
            {error}
          </p>
        )}
        <div className="bot-modal-actions">
          <button type="button" className="bot-modal-button" disabled={busy} onClick={onClose}>
            {zh ? '取消' : 'Cancel'}
          </button>
          <button
            type="submit"
            className="bot-modal-button bot-modal-button--primary"
            disabled={busy || photoReading}
          >
            {busy ? (zh ? '正在创建…' : 'Creating…') : zh ? '创建 Bot' : 'Create Bot'}
          </button>
        </div>
      </form>
    </BotGlassModal>
  );
}
