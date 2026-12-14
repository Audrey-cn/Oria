import { useId, useRef, useState } from 'react';
import type { BotMotionState, BotStreamMotionState } from '../model/botMotion';
import type { BotCardView, BotLanguage } from '../model/types';
import type { BotShellController } from '../hooks/useBotShell';
import { useBotProfileSettings } from '../hooks/useBotProfileSettings';
import {
  revokeBotFullAccessLease,
  setBotBasePermissionPosture,
  useBotPermissionPolicy,
} from '../model/botPermissionPolicy';
import {
  BOT_CUSTODY_RETRY_OPTIONS,
  readBotCustodyRetryPreset,
  writeBotCustodyRetryPreset,
  type BotCustodyRetryPreset,
} from '../model/botCustodySettings';
import type { CliBotPermissionMode } from '../model/botBackendConfig';
import { BotIdentityPicker, BotModelSelector } from './BotIdentityPicker';
import { BotProfileAdvanced } from './BotProfileAdvanced';
import { BotProfileCapabilities } from './BotProfileCapabilities';
import { BotReasoningChoice } from './BotReasoningChoice';
import { ChoiceSheet } from './ChoiceSheet';
import './bot-profile-settings.css';
import '../../../shared/ui/form-controls.css';
interface SettingsProps {
  previewState?: BotMotionState | BotStreamMotionState;
  onPreviewStateChange?: (state: BotMotionState | BotStreamMotionState) => void;
  onAppearanceOpenChange?: (open: boolean) => void;
  language: BotLanguage;
  controller: BotShellController;
  onDirtyChange?: (isDirty: boolean, discard: () => void) => void;
}

/** A selected identity owns its drafts and all of its pending runtime results. */
export function BotProfileSettingsPanel(props: SettingsProps) {
  const bot = props.controller.selectedBot;
  if (!bot) return null;
  return (
    <ProfileSettingsForm
      key={JSON.stringify([bot.id, bot.profile, bot.sessionId])}
      {...props}
      bot={bot}
    />
  );
}

function ProfileSettingsForm({
  language,
  controller: c,
  bot,
  onDirtyChange,
  previewState,
  onPreviewStateChange,
  onAppearanceOpenChange,
}: SettingsProps & { bot: BotCardView }) {
  const zh = language === 'zh';
  const [policySheetOpen, setPolicySheetOpen] = useState(false);
  const modelTrigger = useRef<HTMLButtonElement>(null);
  const { posture } = useBotPermissionPolicy(bot.id);
  const [showProcess, setShowProcess] = useState(
    () =>
      typeof window !== 'undefined' &&
      window.localStorage.getItem('oria-bot-show-process:v1') === '1'
  );
  const [custodyRetryPreset, setCustodyRetryPreset] = useState<BotCustodyRetryPreset>(() =>
    readBotCustodyRetryPreset(bot.id)
  );
  const id = useId();
  const cliSession = c.activeSessionId?.startsWith('cli-bot:') ?? false;

  const editor = useBotProfileSettings(c, bot, language, onDirtyChange);
  const {
    exclusiveState,
    busy,
    original,
    draft,
    backend,
    supportsEditor,
    changeBackend,
    changeProfile,
    setExclusiveModel,
    saveProfile,
    profileSaving,
    profileDirty,
    engineSaveBlocked,
    profileFeedback,
    profileError,
  } = editor;
  const editable = bot.kind === 'direct' && !bot.sessionId;
  const needsModel =
    !cliSession &&
    !busy &&
    !editor.loading &&
    !exclusiveState.loading &&
    !exclusiveState.saving &&
    !exclusiveState.selection &&
    exclusiveState.catalog?.providers.some((p) => p.available && p.models.length) &&
    (!supportsEditor || original);
  const policyOptions = [
    { value: 'autonomous', label: zh ? '自治巡航（默认）' : 'Autonomous (Default)' },
    { value: 'supervised', label: zh ? '逐步审批' : 'Supervised' },
  ] as const;
  return (
    <div className="bot-profile-settings">
      {(needsModel || editor.loadError) && (
        <section className="bot-attention" aria-labelledby={`${id}-attention`}>
          <h3 id={`${id}-attention`}>{zh ? '需要关注' : 'Needs attention'}</h3>
          {editor.loadError && (
            <>
              <p role="alert">{editor.loadError}</p>
              <button type="button" onClick={editor.retry}>
                {zh ? '重试资料' : 'Retry profile'}
              </button>
            </>
          )}
          {needsModel && (
            <>
              <p>{zh ? '尚未选择模型。' : 'No model selected.'}</p>
              <button type="button" onClick={() => modelTrigger.current?.click()}>
                {zh ? '选择模型' : 'Choose a model'}
              </button>
            </>
          )}
        </section>
      )}
      <section
        className="bot-profile-section bot-profile-identity"
        aria-labelledby={`${id}-identity`}
      >
        <h3 id={`${id}-identity`}>{zh ? '身份与指令' : 'Identity & instructions'}</h3>
        <BotIdentityPicker
          previewState={previewState}
          onPreviewStateChange={onPreviewStateChange}
          onAppearanceOpenChange={onAppearanceOpenChange}
          language={language}
          bot={bot}
          showModel={false}
          modelState={exclusiveState}
          modelLabel={supportsEditor ? (zh ? '专属模型' : 'Exclusive model') : undefined}
          modelDisabled={supportsEditor ? busy || !original : undefined}
          onUpdateAppearance={c.updateBotAppearance}
          onSetModel={supportsEditor ? setExclusiveModel : c.setBotModel}
        />
        {editor.loading && <p>{zh ? '正在加载资料…' : 'Loading profile…'}</p>}
        {supportsEditor && draft && (
          <>
            <label htmlFor={`${id}-soul`}>{zh ? '人格设定' : 'Persona'}</label>
            <textarea
              id={`${id}-soul`}
              rows={8}
              className="bot-profile-soul"
              placeholder={zh ? '描述角色的人格与行为方式…' : 'Describe the persona and behavior…'}
              value={draft.soul}
              onChange={(event) => changeProfile({ soul: event.target.value })}
            />
          </>
        )}
      </section>
      <section className="bot-profile-section" aria-labelledby={`${id}-model`}>
        <h3 id={`${id}-model`}>{zh ? '模型与思考' : 'Model & thinking'}</h3>
        {cliSession ? (
          <p>{zh ? '模型由 CLI 引擎管理。' : 'The CLI engine manages the model.'}</p>
        ) : (
          <>
            <BotModelSelector
              triggerRef={modelTrigger}
              catalogHint={supportsEditor ? c.modelState.error : undefined}
              language={language}
              modelState={exclusiveState}
              modelLabel={supportsEditor ? (zh ? '专属模型' : 'Exclusive model') : undefined}
              modelDisabled={busy || (supportsEditor && !original)}
              onSetModel={supportsEditor ? setExclusiveModel : c.setBotModel}
            />
            {supportsEditor && original && exclusiveState.selection && (
              <BotReasoningChoice
                model={
                  exclusiveState.catalog?.providers
                    .flatMap((p) => p.models)
                    .find(
                      (m) =>
                        m.provider === exclusiveState.selection?.provider &&
                        m.model === exclusiveState.selection.model
                    ) ?? exclusiveState.selection
                }
                confirmed={original.reasoningEffort}
                save={editor.saveReasoning}
                language={language}
                disabled={busy}
              />
            )}
          </>
        )}
      </section>
      <section className="bot-profile-section" aria-labelledby={`${id}-capabilities`}>
        <h3 id={`${id}-capabilities`}>{zh ? '可用能力' : 'Capabilities'}</h3>
        <BotProfileCapabilities editor={editor} zh={zh} />
      </section>
      <section className="bot-profile-section" aria-labelledby={`${id}-policy`}>
        <h3 id={`${id}-policy`}>{zh ? '自主与权限' : 'Autonomy & permissions'}</h3>
        <label htmlFor={`${id}-preset`}>{zh ? '权限级别' : 'Permissions'}</label>
        <button
          id={`${id}-preset`}
          type="button"
          aria-haspopup="dialog"
          onClick={() => setPolicySheetOpen(true)}
        >
          {policyOptions.find((o) => o.value === posture)?.label}
        </button>
        {policySheetOpen && (
          <ChoiceSheet
            title={zh ? '权限级别' : 'Permissions'}
            language={language}
            value={posture}
            options={policyOptions}
            onClose={() => setPolicySheetOpen(false)}
            onSelect={(value) => {
              if (value === 'autonomous' || value === 'supervised') {
                setBotBasePermissionPosture(bot.id, value);
                revokeBotFullAccessLease(bot.id);
              }
            }}
          />
        )}
        <details className="bot-profile-preferences">
          <summary className="bot-disclosure-summary">
            {zh ? '交互与执行偏好' : 'Interaction & Execution'}
          </summary>
          {editable && backend.engine !== 'oriaCore' && (
            <>
              <label htmlFor={`${id}-permissions`}>{zh ? '权限模式' : 'Permission mode'}</label>
              <select
                id={`${id}-permissions`}
                className="bot-modal-input"
                value={backend.permissionMode ?? 'workspace-write'}
                onChange={(event) =>
                  changeBackend({ permissionMode: event.target.value as CliBotPermissionMode })
                }
              >
                <option value="read-only">{zh ? '只读' : 'Read-Only'}</option>
                <option value="workspace-write">{zh ? '工作区写入' : 'Workspace-Write'}</option>
              </select>
            </>
          )}
          {bot.kind === 'direct' && (
            <>
              <label htmlFor={`${id}-custody-retries`}>
                {zh ? '托管熔断上限' : 'Custody retry ceiling'}
              </label>
              <select
                id={`${id}-custody-retries`}
                className="bot-modal-input"
                aria-describedby={`${id}-custody-retries-hint`}
                value={custodyRetryPreset}
                onChange={(event) => {
                  const next = event.target.value as BotCustodyRetryPreset;
                  setCustodyRetryPreset(next);
                  writeBotCustodyRetryPreset(bot.id, next);
                }}
              >
                {BOT_CUSTODY_RETRY_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label[language]}
                  </option>
                ))}
              </select>
              <small id={`${id}-custody-retries-hint`} className="bot-info-detail">
                {zh
                  ? '跟随档位默认时：标准托管 5 次、过夜托管 8 次；连续失败达到上限后自动熔断停止并汇总原因。'
                  : 'Default follows the tier (5 for Standard, 8 for Overnight) and stops with a failure summary once reached.'}
              </small>
            </>
          )}
          <label className="bot-profile-switch-row">
            <span>
              <span>
                {zh ? '在对话中显示思考与工具过程' : 'Show thinking & tool trace in chat'}
              </span>
              <small>
                {zh
                  ? '实时展开思考步骤与工具调用细节'
                  : 'Show reasoning steps and tool calls inline'}
              </small>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label={zh ? '在对话中显示思考与工具过程' : 'Show thinking & tool trace in chat'}
              checked={showProcess}
              aria-checked={showProcess}
              onChange={(event) => {
                setShowProcess(event.target.checked);
                try {
                  window.localStorage.setItem(
                    'oria-bot-show-process:v1',
                    event.target.checked ? '1' : '0'
                  );
                  window.dispatchEvent(new CustomEvent('oria:bot-process-pref'));
                } catch {
                  /* Storage may be unavailable. */
                }
              }}
            />
          </label>
          {bot.kind === 'direct' && !bot.sessionId && backend.engine === 'oriaCore' && (
            <label className="bot-profile-switch-row">
              <span>
                <span>{zh ? '启用工程严格模式' : 'Enable Engineering Strict Mode'}</span>
                <small>
                  {zh
                    ? '本轮使用文件工具修改已有文件前须先读取，长终端日志只显示摘要'
                    : 'Read existing files before editing with file tools this turn. Summarize long terminal logs.'}
                </small>
              </span>
              <input
                type="checkbox"
                role="switch"
                aria-label={zh ? '启用工程严格模式' : 'Enable Engineering Strict Mode'}
                checked={backend.engineeringStrictMode ?? false}
                aria-checked={backend.engineeringStrictMode ?? false}
                onChange={(event) => changeBackend({ engineeringStrictMode: event.target.checked })}
              />
            </label>
          )}
        </details>
      </section>
      <BotProfileAdvanced
        editor={editor}
        cliSession={cliSession}
        editable={editable}
        profile={bot.profile}
        zh={zh}
      />
      {(editable || (supportsEditor && draft)) && (
        <>
          <div className="bot-profile-save-row">
            <button
              type="button"
              disabled={busy || !profileDirty || engineSaveBlocked}
              onClick={() => {
                void saveProfile();
              }}
            >
              {profileSaving ? (zh ? '正在保存…' : 'Saving…') : zh ? '保存资料' : 'Save profile'}
            </button>
            {profileFeedback && <span role="status">{profileFeedback}</span>}
          </div>
          {profileError && (
            <p role="alert" className="bot-error">
              {profileError}
            </p>
          )}
        </>
      )}
      <p className="bot-profile-memory-link">
        {zh ? '相关记忆 · 统一归档于记忆星图' : 'Memories · Managed in Memory Starmap'}
      </p>
    </div>
  );
}
