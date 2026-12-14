import { Suspense, useEffect, useId, useRef, useState } from 'react';
import { Check, Minus } from 'lucide-react';
import { ObjectCompanion } from '@/shared/ui/ObjectCompanion';
import type { BotShellController } from '../hooks/useBotShell';
import {
  DEFAULT_COMPANION_CHANGED_EVENT,
  getCachedCompanionConfig,
  readCompanionConfig,
  type BotSshConfigInput,
} from '../hooks/useBotEnvironment';
import { getBotAppearance } from '../model/botAppearance';
import {
  buildCustomRoutineDefaults,
  buildCustomTeamPrompt,
  dismissBotGuidedOnboarding,
  hasSpecialistBots,
  markBotGuidedOnboardingStarted,
  onboardingRoutinePresets,
  onboardingStepNumber,
  onboardingStyleOptions,
  onboardingTeamPresets,
  saveChiefCollabPreferences,
  updateBotGuidedOnboarding,
  upsertOnboardingReceipt,
  type BotGuidedOnboardingRecord,
  type BotOnboardingReceipt,
} from '../model/botGuidedOnboarding';
import type { BotCardView, BotLanguage } from '../model/types';
import type { BotRoutineCreateDefaults } from './BotRoutineModal';
import { LazyBotRoutineModal } from './LazyBotRoutineModal';

export interface BotGuidedOnboardingProps {
  language: BotLanguage;
  controller: BotShellController;
  bot: BotCardView;
  record: BotGuidedOnboardingRecord;
  disabled?: boolean;
  onSendCustomWorkflow: (prompt: string) => void;
  onOpenRemoteDeviceSettings: (
    onSettled: (result: { saved: boolean; hostLabel?: string }) => void
  ) => void;
  onFocusComposer: () => void;
}

function formatHostSummary(config: BotSshConfigInput): { label: string; address: string } {
  const host = config.sshHost.trim();
  const label = config.deviceAlias?.trim() || host;
  const userPrefix = config.sshUser?.trim() ? `${config.sshUser.trim()}@` : '';
  const portSuffix = config.sshPort && config.sshPort !== 22 ? `:${config.sshPort}` : '';
  return { label, address: `${userPrefix}${host}${portSuffix}` };
}

function ReceiptLine({ receipt }: { receipt: BotOnboardingReceipt }) {
  return (
    <div
      className={`ncc-proposal-receipt bot-onboarding-receipt${
        receipt.status === 'skipped' ? ' bot-onboarding-receipt--skipped' : ''
      }`}
      data-onboarding-receipt={receipt.step}
      data-onboarding-status={receipt.status}
    >
      <span className="bot-onboarding-receipt-icon" aria-hidden="true">
        {receipt.status === 'skipped' ? (
          <Minus size={12} strokeWidth={1.75} />
        ) : (
          <Check size={12} strokeWidth={2.2} />
        )}
      </span>
      <span className="ncc-receipt-name">{receipt.label}</span>
    </div>
  );
}

export function BotGuidedOnboarding({
  language,
  controller: c,
  bot,
  record,
  disabled = false,
  onSendCustomWorkflow,
  onOpenRemoteDeviceSettings,
  onFocusComposer,
}: BotGuidedOnboardingProps) {
  const zh = language === 'zh';
  const groupId = useId();
  const appearance = bot.appearance ?? getBotAppearance(null);

  const [teamChoice, setTeamChoice] = useState<string>('');
  const [customWorkflow, setCustomWorkflow] = useState('');
  const [teamBusy, setTeamBusy] = useState(false);
  const [teamError, setTeamError] = useState('');

  const [styleChoice, setStyleChoice] = useState<string>('');
  const [styleNote, setStyleNote] = useState('');
  const [styleBusy, setStyleBusy] = useState(false);

  const [existingHost, setExistingHost] = useState<BotSshConfigInput | null>(() => {
    const cached = getCachedCompanionConfig(null);
    return cached?.sshHost ? cached : null;
  });
  const [envChoice, setEnvChoice] = useState<string>(() =>
    existingHost?.sshHost ? 'existing' : 'local'
  );
  const envChoiceTouchedRef = useRef(false);
  const [awaitingDevice, setAwaitingDevice] = useState(false);

  const [routineChoice, setRoutineChoice] = useState<string>('');
  const [customRoutineTopic, setCustomRoutineTopic] = useState('');
  const [routineModal, setRoutineModal] = useState<{
    defaults: BotRoutineCreateDefaults;
    receiptTitle: string;
  } | null>(null);
  const routineSavedRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Load existing remote companion host when reaching Step 3 so known options are selectable.
  useEffect(() => {
    if (record.step !== 'environment') return;
    let active = true;
    const syncHost = async () => {
      const cached = getCachedCompanionConfig(null);
      if (cached?.sshHost) {
        if (active) {
          setExistingHost(cached);
          if (!envChoiceTouchedRef.current) setEnvChoice('existing');
        }
        return;
      }
      const api = window.electronAPI?.oriaCoreRuntime;
      if (!api) return;
      const loaded = await readCompanionConfig(api, null);
      if (!active) return;
      if (loaded?.sshHost) {
        setExistingHost(loaded);
        if (!envChoiceTouchedRef.current) setEnvChoice('existing');
      } else {
        setExistingHost(null);
      }
    };
    void syncHost();
    const onDefaultChanged = () => {
      void syncHost();
    };
    window.addEventListener(DEFAULT_COMPANION_CHANGED_EVENT, onDefaultChanged);
    return () => {
      active = false;
      window.removeEventListener(DEFAULT_COMPANION_CHANGED_EVENT, onDefaultChanged);
    };
  }, [record.step]);

  const teamPresets = onboardingTeamPresets(language);
  const styleOptions = onboardingStyleOptions(language);
  const routinePresets = onboardingRoutinePresets(language);
  const stepNumber = onboardingStepNumber(record.step);
  const hasTeamMembers = record.createdTeamNames.length > 0 || hasSpecialistBots(c.allCards);

  const portrait = (
    <span className="bot-turn-object-portrait" aria-hidden="true">
      {appearance.photoDataUrl ? (
        <img className="bot-orb-photo" alt="" src={appearance.photoDataUrl} />
      ) : (
        <ObjectCompanion
          appearance={appearance.persona}
          state="idle"
          animated={false}
          interactive={false}
        />
      )}
    </span>
  );

  const handleDismiss = () => {
    dismissBotGuidedOnboarding();
    onFocusComposer();
  };

  const handleTeamSkip = () => {
    setTeamError('');
    updateBotGuidedOnboarding((current) => ({
      ...current,
      step: 'style',
      receipts: upsertOnboardingReceipt(current.receipts, {
        step: 'team',
        status: 'skipped',
        label: zh ? '已跳过组建团队' : 'Skipped team setup',
      }),
    }));
  };

  const handleTeamSubmit = async () => {
    if (disabled || teamBusy) return;
    setTeamError('');
    const trimmedCustom = customWorkflow.trim();
    if (trimmedCustom) {
      dismissBotGuidedOnboarding();
      onSendCustomWorkflow(buildCustomTeamPrompt(trimmedCustom, language));
      return;
    }
    if (teamChoice === 'solo') {
      updateBotGuidedOnboarding((current) => ({
        ...current,
        step: 'style',
        receipts: upsertOnboardingReceipt(current.receipts, {
          step: 'team',
          status: 'completed',
          label: zh ? '伙伴团队：先与 Oria 单聊' : 'Team: Start solo with Oria',
        }),
      }));
      return;
    }
    const preset = teamPresets.find((item) => item.id === teamChoice);
    if (!preset) return;
    setTeamBusy(true);
    markBotGuidedOnboardingStarted();
    try {
      const existingProfiles = new Set(
        (c.allCards ?? [])
          .filter((card) => card.kind === 'direct' && card.profile)
          .map((card) => card.profile!.trim().toLowerCase())
      );
      const createdNames: string[] = [];
      let failures = 0;
      for (const member of preset.members) {
        if (existingProfiles.has(member.slug.toLowerCase())) {
          createdNames.push(member.displayName);
          continue;
        }
        const ok = await c.createBot(
          {
            name: member.slug,
            displayName: member.displayName,
            description: member.description,
            soul: member.soul,
          },
          { select: false }
        );
        if (ok) {
          createdNames.push(member.displayName);
          existingProfiles.add(member.slug.toLowerCase());
        } else {
          failures += 1;
        }
      }
      if (!createdNames.length && failures > 0) {
        if (mountedRef.current) {
          setTeamError(
            zh
              ? '暂时无法创建伙伴，你可以重试、选择先单聊，或跳过这一步。'
              : 'Could not create teammates right now. Try again, start solo, or skip this step.'
          );
        }
        return;
      }
      const joined = createdNames.join(zh ? '、' : ', ');
      updateBotGuidedOnboarding((current) => ({
        ...current,
        started: true,
        step: 'style',
        createdTeamNames: [...new Set([...current.createdTeamNames, ...createdNames])],
        receipts: upsertOnboardingReceipt(current.receipts, {
          step: 'team',
          status: 'completed',
          label: zh ? `已创建伙伴：${joined}` : `Created teammates: ${joined}`,
        }),
      }));
    } catch {
      if (mountedRef.current) {
        setTeamError(
          zh
            ? '暂时无法创建伙伴，你可以重试、选择先单聊，或跳过这一步。'
            : 'Could not create teammates right now. Try again, start solo, or skip this step.'
        );
      }
    } finally {
      if (mountedRef.current) setTeamBusy(false);
    }
  };

  const handleStyleSkip = () => {
    updateBotGuidedOnboarding((current) => ({
      ...current,
      step: 'environment',
      receipts: upsertOnboardingReceipt(current.receipts, {
        step: 'style',
        status: 'skipped',
        label: zh ? '已跳过协作风格设置' : 'Skipped communication style',
      }),
    }));
  };

  const handleStyleSubmit = async () => {
    if (disabled || styleBusy) return;
    const option = styleOptions.find((item) => item.id === styleChoice);
    const trimmedNote = styleNote.trim();
    if (!option && !trimmedNote) return;
    setStyleBusy(true);
    try {
      const result = await saveChiefCollabPreferences({
        styleId: option?.id ?? 'custom',
        styleLabel: option?.title ?? (zh ? '自定义偏好' : 'Custom preference'),
        directive: option?.directive ?? '',
        note: trimmedNote,
        language,
      });
      if (!mountedRef.current) return;
      const baseSummary = option
        ? zh
          ? `协作风格：${option.title}`
          : `Style: ${option.title}`
        : zh
          ? `协作偏好：${trimmedNote}`
          : `Preference: ${trimmedNote}`;
      const summary = result.synced
        ? baseSummary
        : zh
          ? `${baseSummary}（已存本机，稍后可在设置重试同步）`
          : `${baseSummary} (saved locally; retry profile sync in Settings)`;
      updateBotGuidedOnboarding((current) => ({
        ...current,
        step: 'environment',
        receipts: upsertOnboardingReceipt(current.receipts, {
          step: 'style',
          status: 'completed',
          label: summary,
        }),
      }));
    } finally {
      if (mountedRef.current) setStyleBusy(false);
    }
  };

  const handleEnvSkip = () => {
    setAwaitingDevice(false);
    updateBotGuidedOnboarding((current) => ({
      ...current,
      step: 'routine',
      receipts: upsertOnboardingReceipt(current.receipts, {
        step: 'environment',
        status: 'skipped',
        label: zh ? '已跳过运行环境设置' : 'Skipped environment setup',
      }),
    }));
  };

  const handleEnvSubmit = () => {
    if (disabled || awaitingDevice) return;
    if (envChoice === 'local') {
      updateBotGuidedOnboarding((current) => ({
        ...current,
        step: 'routine',
        receipts: upsertOnboardingReceipt(current.receipts, {
          step: 'environment',
          status: 'completed',
          label: zh ? '运行环境：本机运行' : 'Environment: Local computer',
        }),
      }));
      return;
    }
    if (envChoice === 'existing' && existingHost?.sshHost) {
      const host = formatHostSummary(existingHost);
      updateBotGuidedOnboarding((current) => ({
        ...current,
        step: 'routine',
        receipts: upsertOnboardingReceipt(current.receipts, {
          step: 'environment',
          status: 'completed',
          label: zh ? `运行环境：远程主机 ${host.label}` : `Environment: Remote ${host.label}`,
        }),
      }));
      return;
    }
    if (envChoice === 'remote') {
      setAwaitingDevice(true);
      onOpenRemoteDeviceSettings((result) => {
        if (!mountedRef.current) return;
        setAwaitingDevice(false);
        if (!result.saved) return;
        const label = result.hostLabel?.trim() || (zh ? '远程小主机' : 'Remote machine');
        updateBotGuidedOnboarding((current) => ({
          ...current,
          step: 'routine',
          receipts: upsertOnboardingReceipt(current.receipts, {
            step: 'environment',
            status: 'completed',
            label: zh ? `运行环境：远程主机 ${label}` : `Environment: Remote ${label}`,
          }),
        }));
      });
    }
  };

  const handleRoutineSkip = () => {
    updateBotGuidedOnboarding((current) => ({
      ...current,
      step: 'done',
      receipts: upsertOnboardingReceipt(current.receipts, {
        step: 'routine',
        status: 'skipped',
        label: zh ? '暂未开启定时巡检' : 'Skipped scheduled check-in',
      }),
    }));
  };

  const handleRoutineSubmit = () => {
    if (disabled) return;
    const trimmedTopic = customRoutineTopic.trim();
    if (trimmedTopic) {
      routineSavedRef.current = false;
      setRoutineModal({
        defaults: buildCustomRoutineDefaults(trimmedTopic, language),
        receiptTitle: trimmedTopic,
      });
      return;
    }
    if (routineChoice === 'none') {
      updateBotGuidedOnboarding((current) => ({
        ...current,
        step: 'done',
        receipts: upsertOnboardingReceipt(current.receipts, {
          step: 'routine',
          status: 'completed',
          label: zh ? '定时巡检：暂不需要' : 'Routine: Not right now',
        }),
      }));
      return;
    }
    const preset = routinePresets.find((item) => item.id === routineChoice);
    if (!preset) return;
    routineSavedRef.current = false;
    setRoutineModal({
      defaults: preset.defaults,
      receiptTitle: preset.title,
    });
  };

  const existingHostSummary = existingHost?.sshHost ? formatHostSummary(existingHost) : null;

  return (
    <section
      className="bot-guided-onboarding"
      aria-label={zh ? '首次使用引导' : 'First-run guided setup'}
      data-onboarding-step={record.step}
    >
      {record.receipts.length > 0 && (
        <div
          className="bot-onboarding-receipts"
          aria-label={zh ? '已完成的配置步骤' : 'Completed setup steps'}
        >
          {record.receipts.map((receipt) => (
            <ReceiptLine key={receipt.step} receipt={receipt} />
          ))}
        </div>
      )}

      {record.step !== 'done' ? (
        <div className="bot-turn bot-turn--assistant" data-portrait-gutter="true">
          <article className="bot-message bot-message--assistant bot-onboarding-bubble">
            <header className="bot-onboarding-meta">
              <span className="bot-onboarding-step-label">
                {zh ? `初始配置 ${stepNumber} / 4` : `Setup ${stepNumber} / 4`}
              </span>
              <button type="button" className="bot-onboarding-dismiss" onClick={handleDismiss}>
                {zh ? '暂不配置' : 'Skip setup'}
              </button>
            </header>

            {record.step === 'team' && (
              <>
                <p className="bot-onboarding-lead">
                  {zh
                    ? '你好，我是 Oria，你的首席助理。现在团队里只有我一位，先选一个你最常处理的工作场景，我帮你把专职伙伴配齐。'
                    : 'Hi, I am Oria, your Chief Assistant. I am the only one here so far. Pick a workflow you handle often and I will set up specialist teammates for you.'}
                </p>
                <div className="bot-clarify-embedded bot-clarify-embedded--continued">
                  <form
                    className="bot-clarify-options"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void handleTeamSubmit();
                    }}
                  >
                    <fieldset disabled={disabled || teamBusy}>
                      <legend className="sr-only">
                        {zh ? '选择初始伙伴小队' : 'Choose your starter Bot team'}
                      </legend>
                      {[
                        ...teamPresets.map((preset) => ({
                          id: preset.id,
                          title: preset.title,
                          description: preset.description,
                        })),
                        {
                          id: 'solo',
                          title: zh ? '先只和 Oria 单聊' : 'Start solo with Oria',
                          description: zh
                            ? '暂不创建子伙伴，后续随时可以添加'
                            : 'Skip specialist teammates for now; add them anytime',
                        },
                      ].map((option, index) => {
                        const selected = teamChoice === option.id;
                        return (
                          <label
                            key={option.id}
                            className="bot-clarify-option bot-onboarding-option"
                            data-selected={selected}
                          >
                            <span className="bot-clarify-badge" aria-hidden="true">
                              {String.fromCharCode(65 + index)}
                            </span>
                            <span className="bot-clarify-option-text bot-onboarding-option-copy">
                              <span className="bot-onboarding-option-title">{option.title}</span>
                              <span className="bot-onboarding-option-desc">
                                {option.description}
                              </span>
                            </span>
                            <span className="bot-clarify-check" aria-hidden="true">
                              {selected && <Check size={13} strokeWidth={2.2} />}
                            </span>
                            <input
                              className="sr-only"
                              type="radio"
                              name={`${groupId}-team`}
                              checked={selected}
                              onChange={() => {
                                setTeamChoice(option.id);
                                setCustomWorkflow('');
                                setTeamError('');
                              }}
                            />
                          </label>
                        );
                      })}
                      <input
                        type="text"
                        className="bot-clarify-custom"
                        aria-label={
                          zh
                            ? '描述你的高频工作流（选填）'
                            : 'Describe your recurring workflow (optional)'
                        }
                        placeholder={
                          zh
                            ? '或用一句话描述你的高频工作流，由我定制小队（选填）'
                            : 'Or describe your recurring workflow for a custom team (optional)'
                        }
                        value={customWorkflow}
                        onChange={(event) => {
                          setCustomWorkflow(event.target.value);
                          if (event.target.value.trim()) setTeamChoice('');
                          setTeamError('');
                        }}
                      />
                      {teamError && (
                        <p role="alert" className="bot-error bot-onboarding-error">
                          {teamError}
                        </p>
                      )}
                      <div className="bot-interactive-actions bot-onboarding-actions">
                        <button
                          type="button"
                          className="bot-interactive-secondary"
                          onClick={handleTeamSkip}
                        >
                          {zh ? '跳过这一步' : 'Skip step'}
                        </button>
                        <button
                          type="submit"
                          className="bot-interactive-primary"
                          disabled={!teamChoice && !customWorkflow.trim()}
                        >
                          {teamBusy
                            ? zh
                              ? '正在创建伙伴…'
                              : 'Creating teammates…'
                            : customWorkflow.trim()
                              ? zh
                                ? '发给 Oria 规划'
                                : 'Ask Oria to plan'
                              : zh
                                ? '确认并继续'
                                : 'Confirm and continue'}
                        </button>
                      </div>
                    </fieldset>
                  </form>
                </div>
              </>
            )}

            {record.step === 'style' && (
              <>
                <p className="bot-onboarding-lead">
                  {zh
                    ? '平时向你汇报或协助推进任务时，你更习惯哪种沟通风格？'
                    : 'When I report progress or work through tasks with you, which communication style do you prefer?'}
                </p>
                <div className="bot-clarify-embedded bot-clarify-embedded--continued">
                  <form
                    className="bot-clarify-options"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void handleStyleSubmit();
                    }}
                  >
                    <fieldset disabled={disabled || styleBusy}>
                      <legend className="sr-only">
                        {zh ? '选择默认沟通风格' : 'Choose your preferred communication style'}
                      </legend>
                      {styleOptions.map((option, index) => {
                        const selected = styleChoice === option.id;
                        return (
                          <label
                            key={option.id}
                            className="bot-clarify-option bot-onboarding-option"
                            data-selected={selected}
                          >
                            <span className="bot-clarify-badge" aria-hidden="true">
                              {String.fromCharCode(65 + index)}
                            </span>
                            <span className="bot-clarify-option-text bot-onboarding-option-copy">
                              <span className="bot-onboarding-option-title">{option.title}</span>
                              <span className="bot-onboarding-option-desc">
                                {option.description}
                              </span>
                            </span>
                            <span className="bot-clarify-check" aria-hidden="true">
                              {selected && <Check size={13} strokeWidth={2.2} />}
                            </span>
                            <input
                              className="sr-only"
                              type="radio"
                              name={`${groupId}-style`}
                              checked={selected}
                              onChange={() => setStyleChoice(option.id)}
                            />
                          </label>
                        );
                      })}
                      <input
                        type="text"
                        className="bot-clarify-custom"
                        aria-label={
                          zh
                            ? '称呼或其他协作习惯（选填）'
                            : 'Preferred name or extra habits (optional)'
                        }
                        placeholder={
                          zh
                            ? '怎么称呼你，或有其他固定习惯（选填）'
                            : 'What should I call you, or any extra preferences (optional)'
                        }
                        value={styleNote}
                        onChange={(event) => setStyleNote(event.target.value)}
                      />
                      <div className="bot-interactive-actions bot-onboarding-actions">
                        <button
                          type="button"
                          className="bot-interactive-secondary"
                          onClick={handleStyleSkip}
                        >
                          {zh ? '跳过这一步' : 'Skip step'}
                        </button>
                        <button
                          type="submit"
                          className="bot-interactive-primary"
                          disabled={!styleChoice && !styleNote.trim()}
                        >
                          {styleBusy
                            ? zh
                              ? '正在保存…'
                              : 'Saving…'
                            : zh
                              ? '确认并继续'
                              : 'Confirm and continue'}
                        </button>
                      </div>
                    </fieldset>
                  </form>
                </div>
              </>
            )}

            {record.step === 'environment' && (
              <>
                <p className="bot-onboarding-lead">
                  {zh
                    ? '需要操作文件、终端或浏览器时，希望默认跑在当前电脑，还是绑定一台远程小主机？'
                    : 'When running commands, editing files, or browsing, should tasks stay on this computer or connect to a remote companion machine?'}
                </p>
                <div className="bot-clarify-embedded bot-clarify-embedded--continued">
                  <form
                    className="bot-clarify-options"
                    onSubmit={(event) => {
                      event.preventDefault();
                      handleEnvSubmit();
                    }}
                  >
                    <fieldset disabled={disabled || awaitingDevice}>
                      <legend className="sr-only">
                        {zh ? '选择默认运行环境' : 'Choose your execution environment'}
                      </legend>
                      {[
                        {
                          id: 'local',
                          title: zh ? '留在当前本机运行' : 'Run locally on this computer',
                          description: zh
                            ? '默认推荐，敏感操作仍会先请你审批'
                            : 'Recommended default; sensitive actions still ask for approval',
                        },
                        ...(existingHostSummary
                          ? [
                              {
                                id: 'existing',
                                title: zh
                                  ? `使用已配置主机 ${existingHostSummary.label}`
                                  : `Use configured host ${existingHostSummary.label}`,
                                description: zh
                                  ? `沿用已有远程主机 ${existingHostSummary.address}`
                                  : `Keep existing remote host ${existingHostSummary.address}`,
                              },
                            ]
                          : []),
                        {
                          id: 'remote',
                          title: existingHostSummary
                            ? zh
                              ? '更换或调整远程小主机'
                              : 'Change or configure remote machine'
                            : zh
                              ? '现在绑定一台远程小主机'
                              : 'Bind a remote companion machine',
                          description: zh
                            ? '配置 SSH 副主机与远端桌面画面'
                            : 'Configure SSH companion host and remote desktop',
                        },
                      ].map((option, index) => {
                        const selected = envChoice === option.id;
                        return (
                          <label
                            key={option.id}
                            className="bot-clarify-option bot-onboarding-option"
                            data-selected={selected}
                          >
                            <span className="bot-clarify-badge" aria-hidden="true">
                              {String.fromCharCode(65 + index)}
                            </span>
                            <span className="bot-clarify-option-text bot-onboarding-option-copy">
                              <span className="bot-onboarding-option-title">{option.title}</span>
                              <span className="bot-onboarding-option-desc">
                                {option.description}
                              </span>
                            </span>
                            <span className="bot-clarify-check" aria-hidden="true">
                              {selected && <Check size={13} strokeWidth={2.2} />}
                            </span>
                            <input
                              className="sr-only"
                              type="radio"
                              name={`${groupId}-env`}
                              checked={selected}
                              onChange={() => {
                                envChoiceTouchedRef.current = true;
                                setEnvChoice(option.id);
                              }}
                            />
                          </label>
                        );
                      })}
                      <div className="bot-interactive-actions bot-onboarding-actions">
                        <button
                          type="button"
                          className="bot-interactive-secondary"
                          onClick={handleEnvSkip}
                        >
                          {zh ? '跳过这一步' : 'Skip step'}
                        </button>
                        <button
                          type="submit"
                          className="bot-interactive-primary"
                          disabled={!envChoice}
                        >
                          {awaitingDevice
                            ? zh
                              ? '正在配置远程主机…'
                              : 'Configuring remote host…'
                            : envChoice === 'remote'
                              ? zh
                                ? '打开设备设置'
                                : 'Open device settings'
                              : zh
                                ? '确认并继续'
                                : 'Confirm and continue'}
                        </button>
                      </div>
                    </fieldset>
                  </form>
                </div>
              </>
            )}

            {record.step === 'routine' && (
              <>
                <p className="bot-onboarding-lead">
                  {zh
                    ? '最后一步：除了随时聊天，我也可以按时帮你做例行巡检。现在要顺手开启一条吗？'
                    : 'Last step: beyond chatting on demand, I can run scheduled check-ins for you. Would you like to set one up now?'}
                </p>
                <div className="bot-clarify-embedded bot-clarify-embedded--continued">
                  <form
                    className="bot-clarify-options"
                    onSubmit={(event) => {
                      event.preventDefault();
                      handleRoutineSubmit();
                    }}
                  >
                    <fieldset disabled={disabled}>
                      <legend className="sr-only">
                        {zh ? '选择是否开启定时巡检' : 'Choose a starter scheduled check-in'}
                      </legend>
                      {[
                        ...routinePresets.map((preset) => ({
                          id: preset.id,
                          title: preset.title,
                          description: preset.description,
                        })),
                        {
                          id: 'none',
                          title: zh ? '暂不需要，先直接开始' : 'Not right now',
                          description: zh
                            ? '后续随时可以在右侧动态面板中新建'
                            : 'You can create routines anytime from the Activity drawer',
                        },
                      ].map((option, index) => {
                        const selected = routineChoice === option.id;
                        return (
                          <label
                            key={option.id}
                            className="bot-clarify-option bot-onboarding-option"
                            data-selected={selected}
                          >
                            <span className="bot-clarify-badge" aria-hidden="true">
                              {String.fromCharCode(65 + index)}
                            </span>
                            <span className="bot-clarify-option-text bot-onboarding-option-copy">
                              <span className="bot-onboarding-option-title">{option.title}</span>
                              <span className="bot-onboarding-option-desc">
                                {option.description}
                              </span>
                            </span>
                            <span className="bot-clarify-check" aria-hidden="true">
                              {selected && <Check size={13} strokeWidth={2.2} />}
                            </span>
                            <input
                              className="sr-only"
                              type="radio"
                              name={`${groupId}-routine`}
                              checked={selected}
                              onChange={() => {
                                setRoutineChoice(option.id);
                                setCustomRoutineTopic('');
                              }}
                            />
                          </label>
                        );
                      })}
                      <input
                        type="text"
                        className="bot-clarify-custom"
                        aria-label={
                          zh
                            ? '输入想定时巡检的主题（选填）'
                            : 'Enter a topic to check regularly (optional)'
                        }
                        placeholder={
                          zh
                            ? '或输入你想定时巡检的主题（选填）'
                            : 'Or type a topic you want checked regularly (optional)'
                        }
                        value={customRoutineTopic}
                        onChange={(event) => {
                          setCustomRoutineTopic(event.target.value);
                          if (event.target.value.trim()) setRoutineChoice('');
                        }}
                      />
                      <div className="bot-interactive-actions bot-onboarding-actions">
                        <button
                          type="button"
                          className="bot-interactive-secondary"
                          onClick={handleRoutineSkip}
                        >
                          {zh ? '跳过这一步' : 'Skip step'}
                        </button>
                        <button
                          type="submit"
                          className="bot-interactive-primary"
                          disabled={!routineChoice && !customRoutineTopic.trim()}
                        >
                          {routineChoice === 'none'
                            ? zh
                              ? '完成配置'
                              : 'Finish setup'
                            : zh
                              ? '确认并设置时间'
                              : 'Configure schedule'}
                        </button>
                      </div>
                    </fieldset>
                  </form>
                </div>
              </>
            )}
          </article>
          {portrait}
        </div>
      ) : (
        <div className="bot-turn bot-turn--assistant" data-portrait-gutter="true">
          <article className="bot-message bot-message--assistant bot-onboarding-bubble bot-onboarding-summary">
            <header className="bot-onboarding-summary-header">
              <span className="bot-onboarding-summary-icon" aria-hidden="true">
                <Check size={13} strokeWidth={2.2} />
              </span>
              <h3>{zh ? '基础配置已完成' : 'Initial setup complete'}</h3>
            </header>

            {hasTeamMembers && (
              <p className="bot-onboarding-tip">
                {zh
                  ? '提示：右键任意消息或悬停气泡左下角图标，即可把结果直接转发给其他伙伴继续协作。'
                  : 'Tip: Right-click any message or hover its bottom-left actions to forward results directly to another teammate.'}
              </p>
            )}

            <p className="bot-onboarding-boundary">
              {zh
                ? '引导就到这里，以上内容随时可在右侧动态与设置面板中调整。现在直接告诉我你想先处理什么。'
                : 'That wraps up initial setup. You can adjust any of these later in the right-hand Activity and Settings panels. Tell me what you would like to start with.'}
            </p>

            <div className="bot-interactive-actions bot-onboarding-actions">
              <button type="button" className="bot-interactive-primary" onClick={handleDismiss}>
                {zh ? '开始对话' : 'Start chatting'}
              </button>
            </div>
          </article>
          {portrait}
        </div>
      )}

      {routineModal && (
        <Suspense fallback={null}>
          <LazyBotRoutineModal
            routineId={null}
            profile={null}
            language={language}
            defaults={routineModal.defaults}
            onChanged={() => {
              routineSavedRef.current = true;
              const title = routineModal.receiptTitle;
              updateBotGuidedOnboarding((current) => ({
                ...current,
                step: 'done',
                receipts: upsertOnboardingReceipt(current.receipts, {
                  step: 'routine',
                  status: 'completed',
                  label: zh ? `定时巡检：${title}` : `Routine: ${title}`,
                }),
              }));
              void c.refresh({ silent: true });
            }}
            onClose={() => {
              setRoutineModal(null);
            }}
          />
        </Suspense>
      )}
    </section>
  );
}
