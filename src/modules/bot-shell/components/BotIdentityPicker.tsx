import { ChoiceSheet } from './ChoiceSheet';
import { formatBotUserError } from '../model/botErrorFormatting';
import { useId, useState, type CSSProperties, type Ref } from 'react';
import { getBotAppearance, type BotCustomAppearance } from '../model/botAppearance';
import { objectCompanions } from '../model/objectCompanions';
import { ObjectCompanion } from '@/shared/ui/ObjectCompanion';
import type { BotCardView, BotLanguage, BotModelState } from '../model/types';
import type { BotMotionState, BotStreamMotionState } from '../model/botMotion';

export interface BotIdentityPickerProps {
  previewState?: BotMotionState | BotStreamMotionState;
  onPreviewStateChange?: (state: BotMotionState | BotStreamMotionState) => void;
  onAppearanceOpenChange?: (open: boolean) => void;
  language: BotLanguage;
  bot: BotCardView;
  modelState: BotModelState;
  modelLabel?: string;
  modelDisabled?: boolean;
  showModel?: boolean;
  onUpdateAppearance: (patch: Partial<BotCustomAppearance>) => void;
  onSetModel: (
    provider: string,
    model: string,
    confirmExpensiveModel?: boolean
  ) => Promise<boolean>;
}

const stagePreviewStates = [
  { state: 'idle', en: 'Idle', zh: '待机' },
  { state: 'listening', en: 'Listen', zh: '聆听' },
  { state: 'thinking', en: 'Think', zh: '思考' },
  { state: 'searching', en: 'Search', zh: '检索' },
  { state: 'executing', en: 'Work', zh: '执行' },
  { state: 'collaborating', en: 'Sync', zh: '协同' },
  { state: 'awaiting-approval', en: 'Approve', zh: '审批' },
  { state: 'delivered', en: 'Done', zh: '交付' },
] as const;
const buttonStyle: CSSProperties = {
  border: '1px solid var(--oria-border-subtle)',
  borderRadius: 8,
  padding: '7px 9px',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
};

export interface BotModelSelectorProps {
  triggerRef?: Ref<HTMLButtonElement>;
  catalogHint?: string | null;
  language: BotLanguage;
  modelState: BotModelState;
  modelLabel?: string;
  modelDisabled?: boolean;
  onSetModel: (
    provider: string,
    model: string,
    confirmExpensiveModel?: boolean
  ) => Promise<boolean>;
}

export function BotModelSelector({
  triggerRef,
  catalogHint,
  language,
  modelState: model,
  modelLabel,
  modelDisabled,
  onSetModel,
}: BotModelSelectorProps) {
  const zh = language === 'zh';
  const id = useId();
  const providers = model.catalog?.providers ?? [];
  const models = providers.flatMap((provider) => provider.models);
  const selectionValue = model.selection
    ? JSON.stringify([model.selection.provider, model.selection.model])
    : '';
  const [open, setOpen] = useState(false);
  const label = modelLabel ?? (zh ? '模型' : 'Model');
  const current = models.find(
    (option) => JSON.stringify([option.provider, option.model]) === selectionValue
  );
  const disabled =
    modelDisabled ||
    model.loading ||
    model.saving ||
    !providers.some((provider) => provider.available && provider.models.length);
  const options = providers.flatMap((provider) =>
    provider.models.map((option) => ({
      value: JSON.stringify([option.provider, option.model]),
      label: option.name,
      description: provider.name,
      disabled: !provider.available,
    }))
  );
  if (model.selection && !current) {
    options.unshift({
      value: selectionValue,
      label: model.selection.model,
      description: zh ? '已保存，当前不可用' : 'Saved, currently unavailable',
      disabled: true,
    });
  }
  const feedback = (
    <>
      <p role="status" aria-live="polite" className="bot-info-detail" style={{ marginTop: 8 }}>
        {model.saving
          ? zh
            ? '正在保存模型…'
            : 'Saving model…'
          : model.loading
            ? zh
              ? '正在加载模型…'
              : 'Loading models…'
            : model.feedback === 'deferred'
              ? zh
                ? '将在下一轮使用所选模型。'
                : 'Selected model will apply on the next turn.'
              : model.feedback === 'saved'
                ? zh
                  ? '模型已更新。'
                  : 'Model updated.'
                : !models.length && !model.error
                  ? catalogHint || (zh ? '暂无可用模型。' : 'No models available.')
                  : ''}
      </p>
      {model.confirmation && (
        <div style={{ marginTop: 8 }}>
          <p>{model.confirmation.message}</p>
          <button
            type="button"
            style={buttonStyle}
            disabled={model.saving}
            onClick={() => {
              if (model.confirmation)
                void onSetModel(model.confirmation.provider, model.confirmation.model, true);
            }}
          >
            {zh ? '确认' : 'Confirm'}
          </button>
        </div>
      )}
      {model.error && (
        <p role="alert" className="bot-error">
          {model.error}
        </p>
      )}
    </>
  );
  return (
    <div className="bot-profile-field">
      <label htmlFor={id}>{label}</label>
      <button
        type="button"
        id={id}
        ref={triggerRef}
        aria-label={label}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {current?.name ?? model.selection?.model ?? (zh ? '选择模型' : 'Choose a model')}
      </button>
      {open ? (
        <ChoiceSheet
          title={label}
          language={language}
          value={selectionValue}
          options={options}
          disabled={modelDisabled || model.loading || model.saving}
          onClose={() => setOpen(false)}
          onSelect={(key) => {
            const option = models.find(
              (item) => JSON.stringify([item.provider, item.model]) === key
            );
            return option ? onSetModel(option.provider, option.model) : false;
          }}
        >
          {feedback}
        </ChoiceSheet>
      ) : (
        feedback
      )}
    </div>
  );
}

/** Reset drafts whenever the active identity changes. */
export function BotIdentityPicker(props: BotIdentityPickerProps) {
  return <IdentityForm key={`${props.bot.id}:${props.bot.displayName}`} {...props} />;
}

function IdentityForm({
  language,
  bot,
  previewState,
  onPreviewStateChange,
  onAppearanceOpenChange,
  modelState: model,
  modelLabel,
  modelDisabled,
  showModel = true,
  onUpdateAppearance,
  onSetModel,
}: BotIdentityPickerProps) {
  const zh = language === 'zh';
  const appearanceSlug = bot.sessionId ? bot.id : bot.profile;
  const appearance = bot.appearance ?? getBotAppearance(appearanceSlug);
  const selectedObject = !appearance.photoDataUrl
    ? objectCompanions.find(({ id }) => id === appearance.persona)
    : undefined;
  const id = useId();
  const [open, setOpen] = useState(false);
  const toggle = (next: boolean) => {
    setOpen(next);
    onAppearanceOpenChange?.(next);
  };
  const [name, setName] = useState(appearance.displayName ?? '');
  const [error, setError] = useState<string | null>(null);
  const run = (action: () => void) => {
    setError(null);
    try {
      action();
    } catch (cause) {
      setError(formatBotUserError(cause, language));
    }
  };
  const saveName = () => {
    const trimmed = name.trim();
    if (trimmed === (appearance.displayName ?? '')) {
      setName(trimmed);
      return;
    }
    run(() => onUpdateAppearance({ displayName: trimmed || undefined }));
    setName(trimmed);
  };
  const currentAppearanceLabel = appearance.photoDataUrl
    ? zh
      ? '自定义头像'
      : 'Custom photo'
    : selectedObject?.[language];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="bot-profile-field">
        <span className="bot-profile-field-label">{zh ? '形象' : 'Appearance'}</span>
        <button
          type="button"
          aria-label={zh ? '形象' : 'Appearance'}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => toggle(true)}
        >
          {currentAppearanceLabel ?? (zh ? '默认伙伴' : 'Default companion')}
        </button>
        {open && (
          <ChoiceSheet
            title={zh ? '形象' : 'Appearance'}
            language={language}
            value={selectedObject?.id ?? ''}
            options={objectCompanions.map((object) => ({
              value: object.id,
              label: object[language],
              icon: (
                <ObjectCompanion
                  appearance={object.id}
                  state={object.id === selectedObject?.id ? (previewState ?? 'idle') : 'idle'}
                  animated={object.id === selectedObject?.id && !!previewState}
                  interactive={false}
                />
              ),
            }))}
            onSelect={(value) => {
              const object = objectCompanions.find((item) => item.id === value);
              if (object) onUpdateAppearance({ persona: object.id, photoDataUrl: undefined });
            }}
            onClose={() => toggle(false)}
          >
            <div
              className="bot-identity-card bot-identity-preview"
              data-preview-state={previewState}
            >
              <p className="bot-identity-label">{zh ? '状态预览' : 'State preview'}</p>
              <div
                role="group"
                aria-label={zh ? '预览状态' : 'Preview state'}
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                  gap: 3,
                  width: '100%',
                  padding: 3,
                  borderRadius: 10,
                  background: 'var(--oria-chip-bg, rgba(255, 255, 255, 0.03))',
                  border: '1px solid var(--oria-chip-border, rgba(255, 255, 255, 0.06))',
                }}
              >
                {stagePreviewStates.map(({ state, en, zh: chinese }) => {
                  const active = previewState === state;
                  return (
                    <button
                      key={state}
                      type="button"
                      aria-label={zh ? chinese : en}
                      aria-pressed={active}
                      data-preview-state={state}
                      onClick={() => onPreviewStateChange?.(state)}
                      style={{
                        border: 'none',
                        borderRadius: 7,
                        padding: '4px 4px',
                        fontSize: 11,
                        fontWeight: active ? 600 : 400,
                        color: active
                          ? 'var(--oria-chip-text, #f8fafc)'
                          : 'var(--oria-chip-muted, rgba(226, 232, 240, 0.56))',
                        background: active
                          ? 'var(--oria-chip-active-bg, rgba(255, 255, 255, 0.12))'
                          : 'transparent',
                        cursor: 'pointer',
                        transition: 'background 150ms ease, color 150ms ease',
                      }}
                    >
                      {zh ? chinese : en}
                    </button>
                  );
                })}
              </div>
            </div>

            {selectedObject && appearance.previousIdentity && (
              <button
                type="button"
                style={buttonStyle}
                onClick={() =>
                  run(() =>
                    onUpdateAppearance({
                      persona: undefined,
                      photoDataUrl: undefined,
                      ...appearance.previousIdentity,
                    })
                  )
                }
              >
                {zh ? '恢复原形象' : 'Restore previous appearance'}
              </button>
            )}
            {appearance.hasCustomIdentity && (
              <button
                type="button"
                style={buttonStyle}
                onClick={() =>
                  run(() =>
                    onUpdateAppearance({
                      persona: undefined,
                      photoDataUrl: undefined,
                    })
                  )
                }
              >
                {zh ? '使用默认伙伴' : 'Use default companion'}
              </button>
            )}
          </ChoiceSheet>
        )}
      </div>
      {!bot.sessionId && <p className="bot-profile-id">ID · {bot.profile ?? 'default'}</p>}
      <div>
        <label htmlFor={`${id}-name`} style={{ display: 'block', marginBottom: 8 }}>
          {zh ? '名称' : 'Name'}
        </label>
        <input
          id={`${id}-name`}
          type="text"
          value={name}
          placeholder={
            zh ? '输入中文名称或昵称，如「架构师」「小星」' : 'Enter a display name or nickname'
          }
          onChange={(event) => setName(event.target.value)}
          onBlur={saveName}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              saveName();
            }
          }}
        />
      </div>
      {showModel && (
        <BotModelSelector
          language={language}
          modelState={model}
          modelLabel={modelLabel}
          modelDisabled={modelDisabled}
          onSetModel={onSetModel}
        />
      )}
      {error && (
        <p role="alert" className="bot-error">
          {error}
        </p>
      )}
    </div>
  );
}
