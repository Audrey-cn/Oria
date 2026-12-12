import type { DreamConsolidationMode } from '../../../electron/shared/desktop-preferences';
import type { UserAvatarConfig } from '../constants/localAvatars';
import type { SupportedLocale } from '../i18n';
import type { DesktopPreferences } from '../../../electron/shared/desktop-preferences';

export type ModelIntelligence = 'standard' | 'high';
export type ModelSpeed = 'standard' | 'fast';
export type ModelThinkingMode = 'auto' | 'on';

export interface ModelPreferences {
  intelligence: ModelIntelligence;
  speed: ModelSpeed;
  thinking: ModelThinkingMode;
}

export type ModelCapabilitySource = 'provider-metadata' | 'heuristic' | 'unknown';
export type NativeThinkingParameter = 'reasoning_effort' | 'reasoning';

export interface ProviderModelCapabilities {
  nativeThinking?: boolean;
  nativeThinkingParameter?: NativeThinkingParameter;
  temperature?: boolean;
  maxTokens?: boolean;
  maxCompletionTokens?: boolean;
  source?: ModelCapabilitySource;
  notes?: string[];
}

export type RunMode = 'standard' | 'free' | 'strict' | 'full-auto';

/** Canonical renderer settings. Permission behavior is represented only by runMode. */
export interface AppSettings {
  runMode: RunMode;
  /** Makes Full Auto selectable in each conversation; never changes existing session policies. */
  allowFullAutoMode: boolean;
  windowCloseBehavior: 'keep_daemon' | 'quit_with_window';
  closeToCompanion?: boolean;
  companionDock?: DesktopPreferences['companionDock'];
  theme: 'light' | 'dark' | 'auto';
  brandTheme: 'obsidian' | 'lunar' | 'atelier';
  surfaceMaterial?: 'matte' | 'crystalline';
  appearanceAccentPreset?: 'graphite' | 'ocean' | 'teal' | 'amber' | 'violet';
  textContrast?: 'soft' | 'high';
  language: SupportedLocale;
  modelProvider: string;
  modelName: string;
  /** Optional separate model for goal evaluation. Empty = use the main model. */
  evaluatorModelId: string;
  temperature: number;
  maxTokens: number;
  modelIntelligence: ModelIntelligence;
  modelSpeed: ModelSpeed;
  modelThinkingMode: ModelThinkingMode;
  userName: string;
  userAvatar: UserAvatarConfig | string;
  reduceMotion: boolean;
  showProjectsInSidebar: boolean;
  showChatGroupTitleInSidebar: boolean;
  inAppNotifications: boolean;
  systemNotifications: boolean;
  urlApprovalMode: 'always-ask' | 'ask-for-new' | 'auto-allow';
  allowedOrigins: string[];
  downloadApprovalMode: 'always-ask' | 'ask-for-new-host' | 'auto-allow';
  telemetryEnabled: boolean;
  memoryEnabled: boolean;
  autoDreamEnabled?: boolean;
  /** Dream consolidation engine: local zero-token rules (default), daily light model, or opt-in research brief. */
  dreamConsolidationMode?: DreamConsolidationMode;
  /** Optional light model ID when dreamConsolidationMode is 'light-model' or 'research-brief'. */
  dreamLightModelId?: string;
  /** Opt-in playful Dream reminders in Desktop Companion mode (1-3/day, silenced by Do Not Disturb). */
  companionDreamEnabled?: boolean;
  /** Daily cap for Companion Dream reminders (1 to 3, default 2). */
  companionDreamDailyCap?: 1 | 2 | 3;
  /** Unified Do Not Disturb switch silencing proactive Companion Dream popups. */
  companionDoNotDisturb?: boolean;
  contextSyncEnabled: boolean;
  /** Workbench skill promotion guidance; auto keeps native Hermes behavior. */
  skillCreationMode: 'auto' | 'curated';
  /** Workbench reminders to review accumulated context. */
  contextHygieneReminderEnabled: boolean;
  /** Epoch milliseconds, or null when reminders are not snoozed. */
  contextHygieneSnoozedUntil: number | null;
  /** Epoch milliseconds of the last context review, or null when never reviewed. */
  contextHygieneLastReviewedAt: number | null;
  worktreeIsolation: boolean;
  /** Codex worktrees 工作树根目录（留空使用默认位置）。 */
  worktreeRoot: string;
  /** Codex worktrees 自动删除旧工作树。 */
  worktreeAutoCleanup: boolean;
  /** Codex worktrees 自动删除保留数量。 */
  worktreeKeepCount: number;
  /** Codex worktrees 创建前始终获取上游更新。 */
  worktreeUpstreamRefresh: boolean;
  /** Codex git-settings 分支前缀（worktree 分支命名 newcc/ 段，真实绑定 buildManagedWorktreeBranchName）。 */
  gitBranchPrefix: string;
  /** Codex git-settings 创建草稿拉取请求默认值（真实绑定 CreatePullRequestDialog 主操作）。 */
  gitCreateDraftPrDefault: boolean;
  /** Codex git-settings 提交说明（附加到提交信息生成提示）。 */
  gitCommitInstructions: string;
  /** Codex git-settings 始终强制推送（推送时使用 --force-with-lease）。 */
  gitForcePush: boolean;
  /** Codex git-settings PR 说明（附加到 PR 标题/描述生成提示）。 */
  gitPrInstructions: string;
  /** Codex git-settings PR 合并方法。 */
  gitPrMergeMethod: 'merge' | 'squash';
  /** Codex git-settings 禁用基于 Git 的审查。 */
  gitReviewModeDisabled: boolean;
  /** 语音听写（引擎下一批次接入；设置面先行真实持久化）。 */
  voiceDictationEnabled: boolean;
  /** Composer Tab 改写建议（ghost 行）。默认关闭；用户可在设置中显式开启。 */
  composerTabRewriteEnabled: boolean;
  voiceDictationDeviceId: string;
  /** OpenAI-compatible `/v1/audio/transcriptions` 端点（whisper.cpp / Groq / OpenAI）。
   *  留空回退到本地平台原生识别（voiceInput IPC）。 */
  voiceTranscriptionEndpoint: string;
  voiceTranscriptionModel: string;
  /** 转写端点 Bearer 密钥（作为 Authorization 头发送；留空不发鉴权头，本地服务适用）。 */
  voiceTranscriptionApiKey: string;
  /** Codex 外观字体平滑（真实应用 -webkit-font-smoothing）。 */
  fontSmoothing: boolean;
  /** Code editor font size in CSS pixels. */
  fontSize: number;
  /** Legacy accent swatch, mapped to the unified Appearance picker on read. */
  accentColor?: 'monochrome' | 'blue' | 'amber' | 'emerald' | 'violet';
  /** Codex chromeTheme.accent 强调色预设（真实应用 --accent HSL 通道覆盖）。 */
  accentPreset: 'default' | 'violet' | 'emerald' | 'orange' | 'rose' | 'custom';
  /** 自定义强调色的 HSL 通道串（如 '262 83% 66%'）。 */
  accentCustomHsl: string;
  showLineNumbers: boolean;
  threadDetailLevel: 'compact' | 'normal' | 'full';
  projectInstructions: string;
  providerHealthCheckIntervalMinutes?: number;
  commandExecutorConfig: {
    maxConcurrent: number;
    defaultTimeout: number;
    sandboxMode: boolean;
  };
  appServerEnabled: boolean;
  appServerPort: number;
  wslPathAutoConvert: boolean;
  /** First-run onboarding landing choice; absent = workbench. */
  defaultLandingMode?: 'workbench' | 'bots';
  /** One-time mode-switch coachmark; true (default) = never show. Only first-run completion sets false. */
  onboardingCoachmarkDismissed?: boolean;
}

/** Input-only compatibility fields accepted from one-release legacy local settings. */
export interface LegacyPermissionSettings {
  permissionMode?: 'safe' | 'cautious' | 'dangerous';
  guardianMode?: 'off' | 'standard' | 'strict';
  workspaceMode?: 'guided' | 'strict' | 'autonomous-sandbox';
  shellConfirmation?: boolean;
  fileWriteConfirmation?: boolean;
  autoApproveReadOnly?: boolean;
  workerDangerousToolPolicy?: 'deny' | 'forward' | 'allowlist';
  workerDangerousToolAllowlist?: string[];
}
