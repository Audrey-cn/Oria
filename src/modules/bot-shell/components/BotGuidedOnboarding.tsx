import { Suspense, useEffect, useId, useRef, useState } from 'react';
import { Check, Minus } from 'lucide-react';
import { ObjectCompanion } from '@/shared/ui/ObjectCompanion';
import type { BotShellController } from '../hooks/useBotShell';
import {
  useBotEnvironment,
  verifiedCommandRoute,
  type TerminalSelectionResult,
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

const terminalErrors: Record<Exclude<TerminalSelectionResult, 'ready'>, [string, string]> = {
  unverified: ['无法核实终端，请重新检查。', 'Could not verify the terminal. Check again.'],
  needs_setup: [
    '终端仍需配置，请检查设备设置。',
    'The terminal still needs setup. Check device settings.',
  ],
  unavailable: [
    '终端暂不可用，请检查设备设置后重试。',
    'Terminal unavailable. Check device settings and try again.',
  ],
  changed: [
    '主机与终端目标不一致或已变化，请重新核对。',
    'The host or terminal target changed or does not match. Check again.',
  ],
  different: [
    '终端未切换到所选位置，请核对当前终端。',
    'The terminal does not match your selection. Check the current terminal.',
  ],
  failed: [
    '未能确认终端设置，请重新检查。',
    'Could not confirm the terminal setting. Check again.',
  ],
};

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

  const env = useBotEnvironment(bot.profile, record.step === 'environment');
  const existingHostSummary = env.config.sshHost ? formatHostSummary(env.config) : null;
  const [envChoiceDraft, setEnvChoiceDraft] = useState('');
  const defaultRoute =
    env.terminal?.active === 'local'
      ? 'local'
      : existingHostSummary && verifiedCommandRoute(env.terminal, env.config).terminalRoutedToSsh
        ? 'existing'
        : '';
  const envChoice =
    envChoiceDraft === 'existing' && !existingHostSummary ? '' : envChoiceDraft || defaultRoute;
  // A device can be saved without a user, but activating an inactive SSH
  // target needs an explicit user for the confirmation check.
  const needsSshUser =
    envChoice === 'existing' && env.terminal?.active !== 'ssh' && !env.config.sshUser.trim();
  const opensDeviceSettings = envChoice === 'remote' || needsSshUser;
  const [verifyingTerminal, setVerifyingTerminal] = useState(false);
  const [envError, setEnvError] = useState<Exclude<TerminalSelectionResult, 'ready'> | null>(null);
  const [deviceNote, setDeviceNote] = useState('');
  const terminalIssue = envError ?? (!env.loading && !env.terminal ? 'unverified' : null);
  const [awaitingDevice, setAwaitingDevice] = useState(false);

  function terminalAction() {
    if (awaitingDevice) return zh ? '正在配置远程主机…' : 'Configuring remote host…';
    if (opensDeviceSettings) return zh ? '打开设备设置' : 'Open device settings';
    if (verifyingTerminal || env.loading) return zh ? '正在核对终端…' : 'Checking terminal…';
    if (envChoice === 'existing') return zh ? '确认使用远程终端' : 'Confirm remote terminal';
    if (envChoice === 'local') return zh ? '确认使用本机终端' : 'Confirm local terminal';
    return zh ? '请选择终端' : 'Choose a terminal';
  }

  function activeTerminalLabel() {
    const active = env.terminal?.active;
    if (!active || env.loading) return null;
    const row = env.terminal?.backends.find((backend) => backend.name === active);
    const label = active === 'local' ? (zh ? '本机' : 'Local') : active === 'ssh' ? 'SSH' : active;
    if (row?.status === 'needs_setup') return label + (zh ? '（待配置）' : ' (needs setup)');
    if (row?.status !== 'ready') return label + (zh ? '（不可用）' : ' (unavailable)');
    if (active !== 'ssh') return label;
    return defaultRoute === 'existing'
      ? existingHostSummary?.label
      : zh
        ? 'SSH（目标待核对）'
        : 'SSH (target unverified)';
  }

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

  const handleEnvSubmit = async () => {
    if (disabled || awaitingDevice || verifyingTerminal || !envChoice) return;
    setEnvError(null);
    setDeviceNote('');
    if (opensDeviceSettings) {
      setAwaitingDevice(true);
      onOpenRemoteDeviceSettings((result) => {
        if (!env.isCurrent()) return;
        setAwaitingDevice(false);
        if (!result.saved) return;
        const label = result.hostLabel?.trim() || (zh ? '远程小主机' : 'Remote machine');
        setDeviceNote(
          zh
            ? `已保存设备 ${label}。请核对这个伙伴的终端设置。`
            : `Saved device ${label}. Check this Bot’s terminal setting.`
        );
        setEnvChoiceDraft('');
        void env.refresh();
      });
      return;
    }
    const remote = envChoice === 'existing';
    if (env.loading || (remote && !existingHostSummary)) return;
    setVerifyingTerminal(true);
    const result = await env.confirmTerminal(remote ? 'ssh' : 'local');
    if (!env.isCurrent()) return;
    setVerifyingTerminal(false);
    if (result !== 'ready') {
      setEnvError(result);
      return;
    }
    const host = remote && existingHostSummary?.label;
    const label = host
      ? zh
        ? `终端已设为 ${host}，已核对 SSH 目标`
        : `Terminal set to ${host}. SSH target verified.`
      : zh
        ? '终端已设为本机'
        : 'Terminal set to this computer';
    updateBotGuidedOnboarding((current) =>
      current.dismissed || current.step !== 'environment'
        ? current
        : {
            ...current,
            step: 'routine',
            receipts: upsertOnboardingReceipt(current.receipts, {
              step: 'environment',
              status: 'completed',
              label,
            }),
          }
    );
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
                    ? '这个伙伴的终端在哪里运行？选择远程终端并确认后，会通过 SSH 连接并核对目标。同一配置的其他会话也会使用所选终端。'
                    : 'Where should this Bot run terminal commands? Confirming a remote terminal connects over SSH to verify the target. This choice applies to other sessions using this profile.'}
                </p>
                <div className="bot-clarify-embedded bot-clarify-embedded--continued">
                  <form
                    className="bot-clarify-options"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void handleEnvSubmit();
                    }}
                  >
                    <fieldset disabled={disabled || awaitingDevice || verifyingTerminal}>
                      <legend className="sr-only">{zh ? '选择终端' : 'Choose a terminal'}</legend>
                      {[
                        {
                          id: 'local',
                          title: zh ? '留在当前本机运行' : 'Run locally on this computer',
                          description: zh
                            ? '仅更改终端，保留已绑定的设备'
                            : 'Keep saved devices and use the local terminal',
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
                                setEnvChoiceDraft(option.id);
                                setEnvError(null);
                                setDeviceNote('');
                              }}
                            />
                          </label>
                        );
                      })}
                      {!env.loading && env.terminal && (
                        <p className="bot-onboarding-option-desc">
                          {zh ? '当前终端：' : 'Current terminal: '}
                          {activeTerminalLabel()}
                        </p>
                      )}
                      {needsSshUser && (
                        <p role="status" className="bot-onboarding-option-desc">
                          {zh
                            ? '请先在设备设置中填写 SSH 用户并保存，再确认远程终端。'
                            : 'Enter and save the SSH username in device settings before confirming this terminal.'}
                        </p>
                      )}
                      {deviceNote && <p role="status">{deviceNote}</p>}
                      {terminalIssue && (
                        <p role="alert" className="bot-error bot-onboarding-error">
                          {terminalErrors[terminalIssue][zh ? 0 : 1]}
                        </p>
                      )}
                      <div className="bot-interactive-actions bot-onboarding-actions">
                        {terminalIssue && (
                          <button
                            type="button"
                            className="bot-interactive-secondary"
                            disabled={env.loading}
                            onClick={() => {
                              setEnvError(null);
                              void env.refresh();
                            }}
                          >
                            {zh ? '重新检查终端' : 'Check terminal again'}
                          </button>
                        )}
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
                          disabled={
                            !envChoice || (!opensDeviceSettings && (env.loading || !env.terminal))
                          }
                        >
                          {terminalAction()}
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
