export type BotPromptTier = 'short' | 'long-running' | 'overnight';

/**
 * What the user explicitly picked in the composer. Keywords only suggest; they
 * never move a prompt out of the conversation on their own.
 */
export type BotComposerDispatchMode = Exclude<BotPromptTier, 'short'> | 'chat';

export interface BotPromptClassification {
  tier: BotPromptTier;
  reason?: string;
}

/** A suggestion only exists for hosted tiers, so `short` is excluded in the type. */
export interface BotPromptSuggestion {
  tier: Exclude<BotPromptTier, 'short'>;
  reason?: string;
}

const overnightPatterns: RegExp[] = [
  /过夜/,
  /挂一晚/,
  /挂机跑/,
  /今晚后台/,
  /晚上跑/,
  /明天早上收/,
  /跨夜/,
  /一直跑到完成/,
  /\bovernight\b/i,
  /\bwhile\s+i\s+sleep\b/i,
];

const longRunningPatterns: RegExp[] = [
  /长线任务/,
  /后台跑/,
  /后台执行/,
  /异步执行/,
  /跑完告诉我/,
  /跑完汇报/,
  /全仓重构/,
  /批量迁移/,
  /深度审计整个/,
  /\blong[-\s]?running\b/i,
  /\bbackground\s+task\b/i,
  /\brun\s+in\s+(the\s+)?background\b/i,
];

/** Raw keyword match. Display/telemetry only; dispatch never follows this alone. */
export function classifyBotPromptTier(text: string): BotPromptClassification {
  const value = text.trim();
  if (!value) return { tier: 'short' };
  const overnight = overnightPatterns.find((pattern) => pattern.test(value));
  if (overnight) return { tier: 'overnight', reason: overnight.source };
  const long = longRunningPatterns.find((pattern) => pattern.test(value));
  if (long) return { tier: 'long-running', reason: long.source };
  return { tier: 'short' };
}

const quotedSpans: RegExp[] = [/「[^」]*」/g, /“[^”]*”/g, /"[^"]*"/g, /'[^']*'/g];

function unquote(value: string): string {
  return quotedSpans.reduce((text, pattern) => text.replace(pattern, ' '), value);
}

const negationPatterns: RegExp[] = [
  /(不要|别|不用|不必|无需|不是)[^，。！？\n]{0,10}(后台|过夜|挂机|异步|跑一晚)/,
  /\b(do\s+not|don't|never|no)\b[^.\n]{0,40}\b(background|overnight|async)\b/i,
];

const questionPatterns: RegExp[] = [
  /[?？]\s*$/,
  /(怎么|怎样|如何|为什么|为何|什么是|是什么意思|是否|能不能|可不可以|要不要|会不会|吗|呢)/,
  /\b(how|what|why|can\s+i|should\s+i|is\s+it|does\s+it)\b/i,
];

/**
 * Keyword suggestion for the composer. Negated, questioning and quoted text
 * never yields a suggestion, so "不要后台执行" or "「过夜托管」是什么" cannot
 * be turned into a task by a chip either.
 */
export function suggestBotPromptTier(text: string): BotPromptSuggestion | null {
  const value = text.trim();
  if (!value) return null;
  const plain = unquote(value);
  if (negationPatterns.some((pattern) => pattern.test(plain))) return null;
  if (questionPatterns.some((pattern) => pattern.test(plain))) return null;
  const { tier, reason } = classifyBotPromptTier(plain);
  return tier === 'short' ? null : { tier, reason };
}

export type BotPromptDispatchDecision =
  | {
      tier: BotPromptTier;
      route: 'chat';
      prompt: string;
      mode: BotComposerDispatchMode;
      /** True when the user picked a hosted mode but attachments keep it in chat. */
      attachmentFallback?: true;
    }
  | {
      tier: Exclude<BotPromptTier, 'short'>;
      route: 'hosted-task';
      prompt: string;
      mode: BotComposerDispatchMode;
      attachmentFallback?: false;
    };

/**
 * Routing shared by direct and queued sends. The composer mode is the only
 * thing that can send a prompt to the background; the default is always chat.
 */
export function resolveBotPromptDispatch(
  text: string,
  attachmentCount = 0,
  mode: BotComposerDispatchMode = 'chat'
): BotPromptDispatchDecision {
  const prompt = text.trim();
  if (mode === 'chat') return { tier: 'short', route: 'chat', prompt, mode };
  if (attachmentCount > 0)
    return { tier: mode, route: 'chat', prompt, mode, attachmentFallback: true };
  return { tier: mode, route: 'hosted-task', prompt, mode };
}
