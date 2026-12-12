import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  resolveReasoningCapability,
  reasoningOptions,
  reasoningIntentFromEffort,
  mapReasoningIntent,
  subscribeReasoningEffortRejections,
  getReasoningEffortRejectionRevision,
  type OriaCoreReasoningEffort,
  type OriaCoreReasoningModel,
} from '../../../shared/lib/oria-core/reasoningCapability';
import { formatBotUserError } from '../model/botErrorFormatting';
import { ChoiceSheet } from './ChoiceSheet';

export function BotReasoningChoice({
  model,
  confirmed,
  save,
  language,
  disabled,
}: {
  model: OriaCoreReasoningModel;
  confirmed?: OriaCoreReasoningEffort | null;
  save(value: OriaCoreReasoningEffort): Promise<void>;
  language: 'zh' | 'en';
  disabled: boolean;
}) {
  useSyncExternalStore(
    subscribeReasoningEffortRejections,
    getReasoningEffortRejectionRevision,
    getReasoningEffortRejectionRevision
  );
  const capability = resolveReasoningCapability(model);
  const options = reasoningOptions(capability, language);
  const key = JSON.stringify([model.provider, model.model]);
  const lastModel = useRef(key);
  const intent = useRef(confirmed ? reasoningIntentFromEffort(confirmed) : null);
  const [open, setOpen] = useState(false);
  const [mapError, setMapError] = useState('');
  const [retry, setRetry] = useState(0);
  const mapped = mapReasoningIntent(intent.current ?? 'balanced', capability);
  const value =
    confirmed && capability.efforts.includes(confirmed) ? confirmed : mapError ? null : mapped;
  const latestSave = useRef(save);
  latestSave.current = save;
  useEffect(() => {
    if (lastModel.current === key || disabled) return;
    lastModel.current = key;
    setMapError('');
    setOpen(false);
    if (!intent.current || !mapped || mapped === confirmed) return;
    void latestSave.current(mapped).catch((cause: unknown) => {
      if (lastModel.current === key)
        setMapError(cause instanceof Error ? cause.message : String(cause));
    });
  }, [key, mapped, confirmed, disabled, retry]);
  if (!options.length) return null;
  const title =
    language === 'zh' ? '新对话默认思考等级' : 'Default thinking effort (new conversations)';
  return (
    <div className="bot-profile-field">
      <span>{title}</span>
      <button
        type="button"
        aria-label={title}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {options.find((option) => option.effort === value)?.label ??
          (language === 'zh' ? '选择' : 'Choose')}
      </button>
      {mapError && (
        <p role="alert">
          {formatBotUserError(mapError, language)}{' '}
          <button
            type="button"
            onClick={() => {
              lastModel.current = '';
              setRetry((n) => n + 1);
            }}
          >
            {language === 'zh' ? '重试' : 'Retry'}
          </button>
        </p>
      )}
      {open && (
        <ChoiceSheet
          title={title}
          language={language}
          value={value ?? ''}
          disabled={disabled}
          options={options.map((option) => ({ value: option.effort, label: option.label }))}
          onClose={() => setOpen(false)}
          onSelect={async (next) => {
            const option = options.find((item) => item.effort === next);
            if (!option) return;
            await save(option.effort);
            intent.current = reasoningIntentFromEffort(option.effort);
            setMapError('');
          }}
        >
          <p>
            {language === 'zh'
              ? '已有对话保留各自的设置。'
              : 'Existing conversations keep their own setting.'}
          </p>
        </ChoiceSheet>
      )}
    </div>
  );
}
