import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  getReasoningEffortRejectionRevision,
  mapReasoningIntent,
  reasoningIntentFromEffort,
  reasoningOptions,
  resolveReasoningCapability,
  subscribeReasoningEffortRejections,
  type OriaCoreReasoningEffort,
  type OriaCoreReasoningIntent,
  type OriaCoreReasoningModel,
} from '../../../shared/lib/oria-core/reasoningCapability';

export function OriaCoreProfileReasoningControl({
  selectedProfile,
  model,
  language,
  disabled,
  layout = 'stacked',
}: {
  selectedProfile: string | null;
  model: OriaCoreReasoningModel;
  language: 'en' | 'zh';
  disabled: boolean;
  layout?: 'stacked' | 'inline';
}) {
  const [selected, setSelected] = useState<OriaCoreReasoningEffort | null>(null);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState<'load' | 'save' | null>(null);
  const generationRef = useRef(0);
  const ownerRef = useRef<{ profile: string | null; modelKey: string } | null>(null);
  const intentRef = useRef<OriaCoreReasoningIntent | null>(null);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  useSyncExternalStore(
    subscribeReasoningEffortRejections,
    getReasoningEffortRejectionRevision,
    getReasoningEffortRejectionRevision
  );
  const capability = resolveReasoningCapability(model);
  const options = reasoningOptions(capability, language);
  const modelKey = JSON.stringify([model.provider, model.model]);
  const effortsKey = JSON.stringify(capability.efforts);
  const binary = capability.kind === 'binary';
  const label =
    language === 'zh' ? '新对话默认思考等级' : 'Default thinking effort (new conversations)';
  const scopeHint =
    language === 'zh'
      ? '此设置仅影响新对话，已有对话保留各自的设置。'
      : 'This default applies to new conversations. Existing chats keep their own setting.';
  const description = !binary
    ? scopeHint
    : language === 'zh'
      ? `当前模型只能开启或关闭思考。切换到支持多档推理的模型后，可以选择思考等级。${scopeHint}`
      : `This model lets you turn thinking on or off. Models with multiple effort levels show all available options. ${scopeHint}`;
  const saveError =
    language === 'zh'
      ? '默认思考等级未保存，请重试。'
      : 'Default thinking effort was not saved. Please try again.';
  const loadError =
    language === 'zh'
      ? '暂时无法读取默认思考等级，请稍后重试。'
      : 'Default thinking effort could not be loaded. Please try again later.';

  useEffect(() => {
    const generation = ++generationRef.current;
    const previous = ownerRef.current;
    const switchedModel = previous?.profile === selectedProfile && previous.modelKey !== modelKey;
    if (previous?.profile !== selectedProfile) intentRef.current = null;
    ownerRef.current = { profile: selectedProfile, modelKey };
    setSelected(null);
    setError(null);
    if (!capability.efforts.length) {
      setPending(false);
      return;
    }
    setPending(true);
    void (async () => {
      let operation: 'load' | 'save' = 'load';
      try {
        const profile = await window.electronAPI.oriaCore.describeProfile({
          profile: selectedProfile,
        });
        if (generation !== generationRef.current) return;
        const confirmed = profile.reasoningEffort ?? null;
        if (!intentRef.current && confirmed)
          intentRef.current = reasoningIntentFromEffort(confirmed);
        const effort =
          switchedModel && intentRef.current
            ? mapReasoningIntent(intentRef.current, capability)
            : confirmed && capability.efforts.includes(confirmed)
              ? confirmed
              : confirmed
                ? mapReasoningIntent(reasoningIntentFromEffort(confirmed), capability)
                : mapReasoningIntent('balanced', capability);
        if (
          switchedModel &&
          intentRef.current &&
          effort &&
          effort !== confirmed &&
          !disabledRef.current
        ) {
          // A mapped value is only confirmed after the Profile accepts it.
          setSelected(confirmed && capability.efforts.includes(confirmed) ? confirmed : null);
          operation = 'save';
          const result = await window.electronAPI.oriaCore.configureProfile({
            profile: selectedProfile,
            reasoningEffort: effort,
          });
          if (!result.ok || result.applied.reasoning !== true) throw new Error(saveError);
        }
        if (generation === generationRef.current) setSelected(effort);
      } catch {
        if (generation !== generationRef.current) return;
        setError(operation);
      } finally {
        if (generation === generationRef.current) setPending(false);
      }
    })();
    return () => {
      generationRef.current += 1;
    };
    // The exact identity and effort list are the authority fence, not catalog object identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProfile, modelKey, effortsKey]);

  const select = async (effort: OriaCoreReasoningEffort) => {
    if (disabled || pending || !capability.efforts.includes(effort)) return;
    const generation = ++generationRef.current;
    setPending(true);
    setError(null);
    try {
      const result = await window.electronAPI.oriaCore.configureProfile({
        profile: selectedProfile,
        reasoningEffort: effort,
      });
      if (!result.ok || result.applied.reasoning !== true) throw new Error(saveError);
      if (generation === generationRef.current) {
        intentRef.current = reasoningIntentFromEffort(effort);
        setSelected(effort);
      }
    } catch {
      if (generation !== generationRef.current) return;
      setError('save');
    } finally {
      if (generation === generationRef.current) setPending(false);
    }
  };

  if (!options.length) return null;
  const inline = layout === 'inline';
  return (
    <div className={inline ? 'min-w-0' : 'bot-profile-field min-w-0'}>
      <div className={inline ? 'flex flex-wrap items-center gap-2' : 'space-y-2'}>
        <div
          className={inline ? 'shrink-0 text-xs text-text-500' : 'bot-profile-field-label'}
          title={inline ? label : undefined}
        >
          {inline ? (language === 'zh' ? '默认思考' : 'Reasoning') : label}
        </div>
        <div
          data-model-reasoning-track
          role="group"
          aria-label={label}
          aria-description={description}
          title={description}
          aria-busy={pending}
          className="inline-flex min-h-8 max-w-full flex-wrap items-stretch rounded-full border border-[var(--oria-border-subtle)] bg-control p-0.5 text-xs shadow-[inset_0_1px_2px_rgb(0_0_0_/_0.06)]"
        >
          {options.map(({ effort, label: effortLabel }) => (
            <button
              key={effort}
              type="button"
              data-model-reasoning-effort={effort}
              aria-label={`${label}${binary ? (language === 'zh' ? '：' : ': ') : ' '}${effortLabel}`}
              aria-pressed={selected === effort}
              disabled={disabled || pending}
              onClick={() => void select(effort)}
              className={`relative inline-flex min-h-[26px] items-center justify-center rounded-full px-3 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/15 disabled:opacity-50 motion-reduce:transition-none ${selected === effort ? 'bg-[light-dark(#fff,rgb(255_255_255_/_0.11))] font-medium text-text-100 shadow-[var(--oria-card-top-sheen),0_1px_2px_rgb(0_0_0_/_0.12)]' : 'bg-transparent text-text-400 hover:text-text-200'}`}
            >
              {effortLabel}
            </button>
          ))}
        </div>
      </div>
      {error ? (
        <p role="alert" className="text-[11px] text-danger">
          {error === 'save' ? saveError : loadError}
        </p>
      ) : null}
    </div>
  );
}
