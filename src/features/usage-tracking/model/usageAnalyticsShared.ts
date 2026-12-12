// Claude Desktop /stats 面板共享逻辑：格式化、点阵分级、Token 彩蛋池。
// 由设置面板 UsageSettingsSection 与欢迎页 UsageWelcomeDashboard 复用，
// 保证两处的统计口径与彩蛋池来源一致。

export type UsageAnalytics = Awaited<
  ReturnType<NonNullable<ElectronAPI['oriaCore']>['getHubUsageAnalytics']>
>;
export type UsageDailyEntry = UsageAnalytics['daily'][number];
export type UsageLanguage = 'zh' | 'en';

export const EMPTY_DAY: UsageDailyEntry = {
  day: '',
  sessions: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  reasoningTokens: 0,
  apiCalls: 0,
  estimatedCost: 0,
  actualCost: 0,
};

export function formatCompact(value: number, language: UsageLanguage): string {
  return new Intl.NumberFormat(language === 'zh' ? 'zh-CN' : 'en-US', {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value);
}

export function formatDateCompact(dayStr: string, language: UsageLanguage): string {
  if (!dayStr) return '—';
  const date = new Date(`${dayStr}T00:00:00`);
  return new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en-US', {
    month: 'short',
    day: 'numeric',
  }).format(date);
}

export function levelClass(tokens: number, max: number): string {
  if (tokens <= 0 || max <= 0) return ' bg-control/35';
  const ratio = tokens / max;
  if (ratio < 0.34) return ' bg-accent/35';
  if (ratio < 0.67) return ' bg-accent/60';
  return ' bg-accent';
}

// ---------- 动态彩蛋池 ----------
interface FunFactInput {
  tokens: number;
  sessions: number;
  activeDays: number;
  longestStreak: number;
  language: UsageLanguage;
}

// 稳定哈希：相同输入产出相同 0-1 浮点数，用于挑选彩蛋
function stableHash(...parts: Array<string | number>): number {
  let h = 2166136261 >>> 0;
  for (const part of parts) {
    const str = String(part);
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
  }
  return (h >>> 0) / 0xffffffff;
}

// 按阶段选合适的彩蛋池，再从池中用稳定哈希挑一条
export function pickFunFact(input: FunFactInput): string | null {
  const { tokens, sessions, activeDays, longestStreak, language } = input;

  if (tokens <= 0 && sessions <= 0) return null;

  // --- 阶段判定 ---
  // 新手：<10 sessions 且 <30 active days
  // 熟手：≥10 sessions 或 ≥30 active days
  // 重度：≥100 sessions 或 ≥1M tokens
  const stage: 'newbie' | 'regular' | 'power' =
    sessions >= 100 || tokens >= 1_000_000
      ? 'power'
      : sessions >= 10 || activeDays >= 30
        ? 'regular'
        : 'newbie';

  // --- Token 量类比（熟手/重度用户） ---
  const tokenComparisons: Array<{
    threshold: number;
    zh: (m: number) => string;
    en: (m: number) => string;
  }> = [
    // 这些数字是参考值（各来源略有出入，取中位数）
    {
      threshold: 1_200_000,
      zh: (m) => `你用掉的 Token 约是《魔戒》全文的 ${m}×。`,
      en: (m) => `You've used ~${m}× more tokens than The Lord of the Rings.`,
    },
    {
      threshold: 3_000_000,
      zh: (m) => `你的 Token 消耗 ≈ 莎士比亚全集的 ${m}×。`,
      en: (m) => `Your token usage is ~${m}× the complete works of Shakespeare.`,
    },
    {
      threshold: 100_000,
      zh: (m) => `你已经处理了约 ${m} 部电影字幕的信息量。`,
      en: (m) => `You've processed ~${m} movies' worth of subtitle text.`,
    },
    {
      threshold: 500_000_000,
      zh: (m) => `你用掉的 Token 相当于人类基因组的 ${m}%。`,
      en: (m) => `Your tokens cover ~${m}% of the human genome.`,
    },
    {
      threshold: 1_000_000,
      zh: (m) => `你的 Token 消耗 = ${m} 本《红楼梦》。`,
      en: (m) => `Your tokens = ${m} copies of Dream of the Red Chamber.`,
    },
    {
      threshold: 200_000,
      zh: (m) => `你已经读了约 ${m} 篇学术论文。`,
      en: (m) => `You've read ~${m} academic papers' worth of content.`,
    },
  ];

  // --- Streak / 活跃天数 ---
  const streakFacts: Array<{ zh: string; en: string; when: () => boolean }> = [
    {
      zh: `连续 ${longestStreak} 天没断档——比多数新年决心还持久。`,
      en: `${longestStreak}-day streak — more consistent than most New Year resolutions.`,
      when: () => longestStreak >= 7,
    },
    {
      zh: `最长连续 ${longestStreak} 天，已经养成习惯了。`,
      en: `Your longest streak was ${longestStreak} days.`,
      when: () => longestStreak >= 3,
    },
    {
      zh: `你已经活跃了 ${activeDays} 天。`,
      en: `You've been active on ${activeDays} days.`,
      when: () => activeDays >= 1,
    },
  ];

  // --- Session 密度 ---
  const sessionFacts: Array<{ zh: string; en: string }> = [
    {
      zh: `平均每个 Session 处理了 ${sessions ? formatCompact(Math.round(tokens / sessions), language) : '—'} tokens。`,
      en: `Avg ${sessions ? formatCompact(Math.round(tokens / sessions), language) : '—'} tokens per session.`,
    },
    { zh: `你已经累计 ${sessions} 个 Session。`, en: `${sessions} sessions and counting.` },
  ];

  // --- 里程碑 ---
  const milestones: Array<{ zh: string; en: string; when: () => boolean }> = [
    {
      zh: `恭喜跨过 10 万 Token 里程碑 🎉`,
      en: `Congrats on 100K+ tokens 🎉`,
      when: () => tokens >= 100_000 && tokens < 200_000,
    },
    {
      zh: `100 个 Session，入门阶段已完成 🏁`,
      en: `100 sessions — the apprentice phase is done 🏁`,
      when: () => sessions >= 100 && sessions < 200,
    },
    {
      zh: `Token 用量已超百万，你是重度用户！🔥`,
      en: `Over a million tokens — you're a power user! 🔥`,
      when: () => tokens >= 1_000_000,
    },
    {
      zh: `活跃天数破百，这就是坚持的力量 💪`,
      en: `100+ active days — consistency pays off 💪`,
      when: () => activeDays >= 100,
    },
  ];

  // 收集候选彩蛋
  const candidates: Array<{ zh: string; en: string }> = [];

  // Token 类比（按阶段过滤）
  if (stage !== 'newbie') {
    for (const comp of tokenComparisons) {
      if (tokens >= comp.threshold) {
        const multiple = Math.max(1, Math.round(tokens / comp.threshold));
        candidates.push({ zh: comp.zh(multiple), en: comp.en(multiple) });
      }
    }
  }

  // Streak
  for (const f of streakFacts) {
    if (f.when()) candidates.push({ zh: f.zh, en: f.en });
  }

  // Session 密度（熟手以上）
  if (stage !== 'newbie') {
    for (const f of sessionFacts) candidates.push(f);
  }

  // 里程碑（仅限刚好卡过门槛的用户，不然重复）
  for (const m of milestones) {
    if (m.when()) {
      candidates.push(m);
      break; // 最多一条里程碑
    }
  }

  if (candidates.length === 0) return null;

  // 稳定哈希选一条（用 usage 数据本身做种子 + 阶段）
  const seed = stableHash(tokens, sessions, activeDays, longestStreak, stage);
  const pick = candidates[Math.floor(seed * candidates.length)];
  return language === 'zh' ? pick.zh : pick.en;
}
