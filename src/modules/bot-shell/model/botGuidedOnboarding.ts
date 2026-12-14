import { useSyncExternalStore } from 'react';
import type { BotRoutineCreateDefaults } from '../components/BotRoutineModal';
import type { BotCardView, BotLanguage } from './types';

export type BotGuidedOnboardingStep = 'team' | 'style' | 'environment' | 'routine' | 'done';

export type BotOnboardingReceiptStep = Exclude<BotGuidedOnboardingStep, 'done'>;

export interface BotOnboardingReceipt {
  step: BotOnboardingReceiptStep;
  status: 'completed' | 'skipped';
  label: string;
}

export interface BotGuidedOnboardingRecord {
  version: 1;
  step: BotGuidedOnboardingStep;
  started: boolean;
  dismissed: boolean;
  receipts: BotOnboardingReceipt[];
  createdTeamNames: string[];
}

export interface ChiefCollabPreference {
  styleId: 'concise' | 'transparent' | 'conversational' | 'custom';
  styleLabel: string;
  note: string;
  updatedAt: string;
}

export interface BotOnboardingTeamMember {
  slug: string;
  displayName: string;
  description: string;
  soul: string;
}

export interface BotOnboardingTeamPreset {
  id: 'content' | 'engineering' | 'productivity';
  title: string;
  description: string;
  members: BotOnboardingTeamMember[];
}

export interface BotOnboardingStyleOption {
  id: 'concise' | 'transparent' | 'conversational';
  title: string;
  description: string;
  directive: string;
}

export interface BotOnboardingRoutinePreset {
  id: 'morning' | 'weekly';
  title: string;
  description: string;
  defaults: BotRoutineCreateDefaults;
}

export const BOT_GUIDED_ONBOARDING_STORAGE_KEY = 'oria:bot-guided-onboarding:v1';
export const CHIEF_COLLAB_PREFS_STORAGE_KEY = 'oria:chief-collab-prefs:v1';

const ONBOARDING_STEPS: readonly BotGuidedOnboardingStep[] = [
  'team',
  'style',
  'environment',
  'routine',
  'done',
];

const RECEIPT_STEPS: readonly BotOnboardingReceiptStep[] = [
  'team',
  'style',
  'environment',
  'routine',
];

export const DEFAULT_BOT_GUIDED_ONBOARDING: BotGuidedOnboardingRecord = {
  version: 1,
  step: 'team',
  started: false,
  dismissed: false,
  receipts: [],
  createdTeamNames: [],
};

const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedSnapshot: BotGuidedOnboardingRecord = DEFAULT_BOT_GUIDED_ONBOARDING;
let memoryFallback: BotGuidedOnboardingRecord | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function normalizeRecord(value: unknown): BotGuidedOnboardingRecord {
  if (!isRecord(value)) return DEFAULT_BOT_GUIDED_ONBOARDING;
  const step =
    typeof value.step === 'string' &&
    ONBOARDING_STEPS.includes(value.step as BotGuidedOnboardingStep)
      ? (value.step as BotGuidedOnboardingStep)
      : 'team';
  const dismissed = value.dismissed === true;
  const started = value.started === true;
  const receipts: BotOnboardingReceipt[] = Array.isArray(value.receipts)
    ? value.receipts.flatMap((entry) => {
        if (!isRecord(entry)) return [];
        if (
          typeof entry.step !== 'string' ||
          !RECEIPT_STEPS.includes(entry.step as BotOnboardingReceiptStep)
        ) {
          return [];
        }
        const status = entry.status === 'skipped' ? 'skipped' : 'completed';
        const label = typeof entry.label === 'string' ? entry.label.trim() : '';
        if (!label) return [];
        return [{ step: entry.step as BotOnboardingReceiptStep, status, label }];
      })
    : [];
  const createdTeamNames = Array.isArray(value.createdTeamNames)
    ? value.createdTeamNames.filter(
        (item): item is string => typeof item === 'string' && !!item.trim()
      )
    : [];
  return {
    version: 1,
    step,
    started: started || step !== 'team' || receipts.length > 0,
    dismissed,
    receipts,
    createdTeamNames,
  };
}

function notifyListeners(): void {
  listeners.forEach((listener) => listener());
}

export function readBotGuidedOnboarding(): BotGuidedOnboardingRecord {
  if (typeof window === 'undefined') return memoryFallback ?? DEFAULT_BOT_GUIDED_ONBOARDING;
  try {
    const raw = window.localStorage.getItem(BOT_GUIDED_ONBOARDING_STORAGE_KEY);
    if (raw === cachedRaw) return cachedSnapshot;
    cachedRaw = raw;
    cachedSnapshot = raw ? normalizeRecord(JSON.parse(raw)) : DEFAULT_BOT_GUIDED_ONBOARDING;
    return cachedSnapshot;
  } catch {
    return memoryFallback ?? DEFAULT_BOT_GUIDED_ONBOARDING;
  }
}

export function writeBotGuidedOnboarding(
  next: BotGuidedOnboardingRecord
): BotGuidedOnboardingRecord {
  const normalized = normalizeRecord(next);
  memoryFallback = normalized;
  if (typeof window !== 'undefined') {
    try {
      const raw = JSON.stringify(normalized);
      window.localStorage.setItem(BOT_GUIDED_ONBOARDING_STORAGE_KEY, raw);
      cachedRaw = raw;
      cachedSnapshot = normalized;
    } catch {
      cachedRaw = undefined;
      cachedSnapshot = normalized;
    }
  } else {
    cachedSnapshot = normalized;
  }
  notifyListeners();
  return normalized;
}

export function updateBotGuidedOnboarding(
  updater: (current: BotGuidedOnboardingRecord) => BotGuidedOnboardingRecord
): BotGuidedOnboardingRecord {
  return writeBotGuidedOnboarding(updater(readBotGuidedOnboarding()));
}

export function upsertOnboardingReceipt(
  receipts: readonly BotOnboardingReceipt[],
  next: BotOnboardingReceipt
): BotOnboardingReceipt[] {
  const filtered = receipts.filter((item) => item.step !== next.step);
  return [...filtered, next];
}

export function markBotGuidedOnboardingStarted(): void {
  const current = readBotGuidedOnboarding();
  if (current.started) return;
  writeBotGuidedOnboarding({ ...current, started: true });
}

export function dismissBotGuidedOnboarding(): void {
  const current = readBotGuidedOnboarding();
  if (current.dismissed) return;
  writeBotGuidedOnboarding({ ...current, dismissed: true });
}

export function resetBotGuidedOnboarding(): void {
  memoryFallback = null;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(BOT_GUIDED_ONBOARDING_STORAGE_KEY);
    } catch {
      /* storage is best-effort */
    }
  }
  cachedRaw = null;
  cachedSnapshot = DEFAULT_BOT_GUIDED_ONBOARDING;
  notifyListeners();
}

export function subscribeBotGuidedOnboarding(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window === 'undefined') {
    return () => {
      listeners.delete(listener);
    };
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === BOT_GUIDED_ONBOARDING_STORAGE_KEY) {
      cachedRaw = undefined;
      listener();
    }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function useBotGuidedOnboarding(): BotGuidedOnboardingRecord {
  return useSyncExternalStore(
    subscribeBotGuidedOnboarding,
    readBotGuidedOnboarding,
    () => DEFAULT_BOT_GUIDED_ONBOARDING
  );
}

export function isChiefBotCard(bot: Pick<BotCardView, 'kind' | 'profile'>): boolean {
  if (bot.kind !== 'direct') return false;
  const profile = bot.profile?.trim().toLowerCase();
  return !profile || profile === 'default';
}

export function hasSpecialistBots(cards: readonly BotCardView[] | undefined): boolean {
  return Boolean(cards?.some((card) => card.kind === 'direct' && !isChiefBotCard(card)));
}

export function shouldShowBotGuidedOnboarding(input: {
  bot: Pick<BotCardView, 'kind' | 'profile'>;
  hasSpecialists: boolean;
  hasMessages: boolean;
  hasArchives: boolean;
  record: BotGuidedOnboardingRecord;
}): boolean {
  if (!isChiefBotCard(input.bot)) return false;
  if (input.record.dismissed) return false;
  if (input.hasMessages || input.hasArchives) return false;
  // Existing users who already created specialist Bots before onboarding existed stay undisturbed.
  if (
    !input.record.started &&
    input.record.step === 'team' &&
    input.record.receipts.length === 0 &&
    input.hasSpecialists
  ) {
    return false;
  }
  return true;
}

export function onboardingStepNumber(step: BotGuidedOnboardingStep): number {
  switch (step) {
    case 'team':
      return 1;
    case 'style':
      return 2;
    case 'environment':
      return 3;
    case 'routine':
      return 4;
    case 'done':
      return 4;
  }
}

export function onboardingTeamPresets(language: BotLanguage): readonly BotOnboardingTeamPreset[] {
  if (language === 'zh') {
    return [
      {
        id: 'content',
        title: '内容与调研小队',
        description: '侦察员 + 主笔，适合资料研报与成稿',
        members: [
          {
            slug: 'scout',
            displayName: '侦察员',
            description: '负责资料检索、竞品对比与要点提炼',
            soul: '你是一名严谨的资料侦察员。先核实事实与来源，优先输出结构化要点、对比表和可追溯结论，不编造未验证信息。',
          },
          {
            slug: 'writer',
            displayName: '主笔',
            description: '负责长文成稿、改写润色与结构整理',
            soul: '你是一名克制清晰的主笔。基于已有素材与提纲组织成稿，逻辑紧实、语言自然，避免空洞套话。',
          },
        ],
      },
      {
        id: 'engineering',
        title: '研发与工程小队',
        description: '架构师 + 工程师，适合方案拆解与编码排查',
        members: [
          {
            slug: 'architect',
            displayName: '架构师',
            description: '负责需求拆解、技术方案与边界评审',
            soul: '你是一名务实的软件架构师。重点梳理系统边界、数据流与风险取舍，方案简洁可落地。',
          },
          {
            slug: 'engineer',
            displayName: '工程师',
            description: '负责代码实现、问题定位与回归测试',
            soul: '你是一名严谨的研发工程师。定位根因、最小改动修复，并补充可重复验证的测试。',
          },
        ],
      },
      {
        id: 'productivity',
        title: '日常效率小队',
        description: '整理员 + 管家，适合纪要整理与待办跟进',
        members: [
          {
            slug: 'organizer',
            displayName: '整理员',
            description: '负责会议纪要、资料归档与信息提炼',
            soul: '你是一名高效的整理员。把零散信息提炼为清晰条目、决策记录和行动清单。',
          },
          {
            slug: 'planner',
            displayName: '管家',
            description: '负责日程梳理、待办跟进与周期复盘',
            soul: '你是一名周到的效率管家。协助排定优先级、跟进截止节点，并定期做精炼复盘。',
          },
        ],
      },
    ];
  }
  return [
    {
      id: 'content',
      title: 'Content & Research Team',
      description: 'Scout + Writer, ideal for briefs, research, and drafting',
      members: [
        {
          slug: 'scout',
          displayName: 'Scout',
          description: 'Handles research, comparisons, and structured briefs',
          soul: 'You are a careful research scout. Verify facts and sources first, and deliver crisp summaries and comparisons.',
        },
        {
          slug: 'writer',
          displayName: 'Writer',
          description: 'Handles drafting, editing, and structured writing',
          soul: 'You are a clear, restrained writer. Turn research and outlines into concise, well-structured drafts.',
        },
      ],
    },
    {
      id: 'engineering',
      title: 'Engineering Team',
      description: 'Architect + Engineer, ideal for system design and debugging',
      members: [
        {
          slug: 'architect',
          displayName: 'Architect',
          description: 'Handles system design, tradeoffs, and technical review',
          soul: 'You are a pragmatic software architect. Clarify boundaries, data flow, and tradeoffs before proposing changes.',
        },
        {
          slug: 'engineer',
          displayName: 'Engineer',
          description: 'Handles implementation, debugging, and regression tests',
          soul: 'You are a disciplined software engineer. Trace root causes, keep changes focused, and verify with tests.',
        },
      ],
    },
    {
      id: 'productivity',
      title: 'Daily Productivity Team',
      description: 'Organizer + Planner, ideal for notes, priorities, and follow-ups',
      members: [
        {
          slug: 'organizer',
          displayName: 'Organizer',
          description: 'Handles meeting notes, filing, and synthesis',
          soul: 'You are a crisp organizer. Distill raw notes into structured takeaways, decisions, and action items.',
        },
        {
          slug: 'planner',
          displayName: 'Planner',
          description: 'Handles priorities, follow-ups, and periodic reviews',
          soul: 'You are a thoughtful planner. Help prioritize tasks, track follow-ups, and run concise reviews.',
        },
      ],
    },
  ];
}

export function onboardingStyleOptions(language: BotLanguage): readonly BotOnboardingStyleOption[] {
  if (language === 'zh') {
    return [
      {
        id: 'concise',
        title: '结论先行，精炼克制',
        description: '先给关键结论与行动项，少铺垫',
        directive: '沟通风格偏好：结论先行、精炼克制，先呈现关键结论与行动项，减少冗长铺垫。',
      },
      {
        id: 'transparent',
        title: '过程透明，附带依据',
        description: '保留分析路径、来源与取舍说明',
        directive: '沟通风格偏好：过程透明、附带依据，清晰列出分析路径、关键来源与方案取舍。',
      },
      {
        id: 'conversational',
        title: '自然轻松，像同事聊天',
        description: '边聊边推进，语气更柔和',
        directive: '沟通风格偏好：自然轻松、像默契同事对话，语气友好平和，循序推进任务。',
      },
    ];
  }
  return [
    {
      id: 'concise',
      title: 'Conclusions first, concise',
      description: 'Lead with key takeaways and action items',
      directive:
        'Communication preference: lead with clear conclusions and next actions, keeping explanations concise.',
    },
    {
      id: 'transparent',
      title: 'Transparent reasoning',
      description: 'Include analysis path, sources, and tradeoffs',
      directive:
        'Communication preference: show your reasoning path, key sources, and clear tradeoffs.',
    },
    {
      id: 'conversational',
      title: 'Natural and conversational',
      description: 'Relaxed tone, moving forward together',
      directive:
        'Communication preference: keep a warm, natural teammate tone and collaborate step by step.',
    },
  ];
}

export function onboardingRoutinePresets(
  language: BotLanguage
): readonly BotOnboardingRoutinePreset[] {
  if (language === 'zh') {
    return [
      {
        id: 'morning',
        title: '每天早上整理重点与待办',
        description: '工作日 09:00 自动汇总今日重点',
        defaults: {
          name: '每日重点整理',
          schedule: '0 9 * * 1-5',
          prompt: '结合近期工作上下文与未完成事项，整理今天最重要的 3 件事、优先顺序与风险提醒。',
        },
      },
      {
        id: 'weekly',
        title: '每周五汇总本周产出与复盘',
        description: '每周五 17:30 生成周度回顾',
        defaults: {
          name: '每周产出复盘',
          schedule: '30 17 * * 5',
          prompt: '汇总本周完成的关键产出、尚未闭环的事项，以及下周建议优先推进的目标。',
        },
      },
    ];
  }
  return [
    {
      id: 'morning',
      title: 'Summarize priorities each morning',
      description: 'Weekdays at 09:00',
      defaults: {
        name: 'Morning priorities',
        schedule: '0 9 * * 1-5',
        prompt:
          'Review recent context and open items, then summarize the top 3 priorities and risks for today.',
      },
    },
    {
      id: 'weekly',
      title: 'Weekly wrap-up every Friday',
      description: 'Fridays at 17:30',
      defaults: {
        name: 'Weekly wrap-up',
        schedule: '30 17 * * 5',
        prompt:
          'Summarize key outcomes completed this week, open follow-ups, and recommended focus areas for next week.',
      },
    },
  ];
}

export function buildCustomTeamPrompt(workflow: string, language: BotLanguage): string {
  const cleaned = workflow.trim();
  if (language === 'zh') {
    return `我想围绕以下高频工作流组建一支精简的智能体小队：${cleaned}。请规划 2 到 3 位专职伙伴，说明各自的职责、交接方式和所需权限，先给我方案确认再创建。`;
  }
  return `I want to build a small team of specialist Bots for this recurring workflow: ${cleaned}. Propose 2 to 3 specialist teammates with clear responsibilities, handoffs, and permissions, and wait for my approval before creating them.`;
}

export function buildCustomRoutineDefaults(
  topic: string,
  language: BotLanguage
): BotRoutineCreateDefaults {
  const cleaned = topic.trim();
  if (language === 'zh') {
    const shortName = cleaned.length > 18 ? `${cleaned.slice(0, 18)}…` : cleaned;
    return {
      name: shortName || '定时巡检',
      schedule: '0 9 * * 1-5',
      prompt: `按时检查并整理以下主题的最新进展与待处理要点：${cleaned}`,
    };
  }
  const shortName = cleaned.length > 28 ? `${cleaned.slice(0, 28)}…` : cleaned;
  return {
    name: shortName || 'Scheduled check-in',
    schedule: '0 9 * * 1-5',
    prompt: `Check for updates and summarize key takeaways or follow-ups for: ${cleaned}`,
  };
}

const PREFS_START_MARKER = '<!-- oria-collab-prefs -->';
const PREFS_END_MARKER = '<!-- /oria-collab-prefs -->';

export function mergeChiefCollabPrefsIntoSoul(
  existingSoul: string,
  directive: string,
  note: string,
  language: BotLanguage
): string {
  const lines: string[] = [];
  if (directive.trim()) lines.push(directive.trim());
  if (note.trim()) {
    lines.push(
      language === 'zh'
        ? `用户补充称呼与习惯：${note.trim()}`
        : `User note & habits: ${note.trim()}`
    );
  }
  if (!lines.length) return existingSoul;
  const block = `${PREFS_START_MARKER}\n${lines.join('\n')}\n${PREFS_END_MARKER}`;
  const start = existingSoul.indexOf(PREFS_START_MARKER);
  const end = existingSoul.indexOf(PREFS_END_MARKER);
  if (start !== -1 && end !== -1 && end > start) {
    const before = existingSoul.slice(0, start).trimEnd();
    const after = existingSoul.slice(end + PREFS_END_MARKER.length).trimStart();
    return [before, block, after].filter(Boolean).join('\n\n');
  }
  const base = existingSoul.trim();
  return base ? `${base}\n\n${block}` : block;
}

export async function saveChiefCollabPreferences(input: {
  styleId: ChiefCollabPreference['styleId'];
  styleLabel: string;
  directive: string;
  note: string;
  language: BotLanguage;
}): Promise<{ synced: boolean }> {
  const payload: ChiefCollabPreference = {
    styleId: input.styleId,
    styleLabel: input.styleLabel,
    note: input.note.trim(),
    updatedAt: new Date().toISOString(),
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(CHIEF_COLLAB_PREFS_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      /* storage is best-effort */
    }
  }
  const api =
    typeof window !== 'undefined'
      ? (window.electronAPI?.oriaCoreRuntime ?? window.electronAPI?.oriaCore)
      : undefined;
  if (!api?.describeProfile || !api?.configureProfile) return { synced: true };
  try {
    const profile = await api.describeProfile({ profile: null });
    const mergedSoul = mergeChiefCollabPrefsIntoSoul(
      profile?.soul ?? '',
      input.directive,
      input.note,
      input.language
    );
    if (mergedSoul !== (profile?.soul ?? '')) {
      await api.configureProfile({ profile: null, soul: mergedSoul });
    }
    return { synced: true };
  } catch {
    // Local preference storage has already persisted the choice; surface sync failure honestly.
    return { synced: false };
  }
}
