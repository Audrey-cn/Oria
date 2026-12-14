export type BotPromptTier = 'short' | 'long-running' | 'overnight';

/**
 * Explicit dispatch mode override (used programmatically or via Custody launch card).
 * Default user sends always start in chat and trigger Custody confirmation via intent detection.
 */
export type BotComposerDispatchMode = Exclude<BotPromptTier, 'short'> | 'chat';

export type BotCustodyCategory =
  'away-delegation' | 'explicit-custody' | 'iterative-goal' | 'overnight';

export interface BotCustodyIntent {
  recommendedTier: 'long-running' | 'overnight';
  category: BotCustodyCategory;
  reason: string;
  /** Stripped task prompt when user invokes `/goal <task>`, otherwise trimmed text. */
  goalPrompt: string;
  explicitCommand?: boolean;
}

export interface BotPromptClassification {
  tier: BotPromptTier;
  reason?: string;
}

/** A suggestion only exists for hosted tiers, so `short` is excluded in the type. */
export interface BotPromptSuggestion {
  tier: Exclude<BotPromptTier, 'short'>;
  reason?: string;
  category?: BotCustodyCategory;
}

const MAX_SCAN_CHARS = 8_000;
const LOG_LINE_PATTERN =
  /^\s*(?:\[\d{4}-\d{2}-\d{2}|\[(?:ERROR|WARN|WARNING|INFO|DEBUG|TRACE|FATAL)\]|(?:ERROR|WARN|WARNING|INFO|FATAL)[:\s]|at\s+\S+\s*\()/i;

const QUOTE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['「', '」'],
  ['“', '”'],
  ['‘', '’'],
  ['"', '"'],
  ["'", "'"],
];

/**
 * Single-pass O(N) scanner that strips fenced code blocks, inline code spans,
 * paired quotes, and pasted log lines without quadratic regex backtracking.
 */
function stripQuotedCodeAndLogs(value: string): string {
  const sample =
    value.length > MAX_SCAN_CHARS
      ? `${value.slice(0, MAX_SCAN_CHARS / 2)}\n${value.slice(-(MAX_SCAN_CHARS / 2))}`
      : value;

  const unclosed = new Set<string>();
  const out: string[] = [];
  let i = 0;

  while (i < sample.length) {
    if (sample.startsWith('```', i)) {
      if (!unclosed.has('```')) {
        const end = sample.indexOf('```', i + 3);
        if (end !== -1) {
          out.push(' ');
          i = end + 3;
          continue;
        }
        unclosed.add('```');
      }
      i += 3;
      continue;
    }

    const ch = sample[i]!;
    if (ch === '`') {
      if (!unclosed.has('`')) {
        const end = sample.indexOf('`', i + 1);
        if (end !== -1 && end - i < 2_000) {
          out.push(' ');
          i = end + 1;
          continue;
        }
        if (end === -1) unclosed.add('`');
      }
      out.push(ch);
      i += 1;
      continue;
    }

    let matchedQuote = false;
    for (const [open, close] of QUOTE_PAIRS) {
      if (ch === open) {
        // Keep English contractions like "I'm" / "don't" intact instead of treating ' as a quote.
        if (
          open === "'" &&
          i > 0 &&
          i + 1 < sample.length &&
          /[a-z]/i.test(sample[i - 1]!) &&
          /[a-z]/i.test(sample[i + 1]!)
        ) {
          break;
        }
        if (!unclosed.has(open)) {
          const end = sample.indexOf(close, i + 1);
          if (end !== -1) {
            out.push(' ');
            i = end + 1;
            matchedQuote = true;
            break;
          }
          unclosed.add(open);
        }
        break;
      }
    }
    if (matchedQuote) continue;

    out.push(ch);
    i += 1;
  }

  return out
    .join('')
    .split('\n')
    .filter((line) => !LOG_LINE_PATTERN.test(line))
    .join('\n')
    .trim();
}

const explicitGoalCommand = /^\/goal(?:\s+([\s\S]+))?$/i;

const overnightPatterns: RegExp[] = [
  /过夜(跑|执行|托管|做|修|刷|挂|帮我|给我|处理|扫描|测试|重构|审计|构建)/,
  /(今晚|晚上|开启|进入|切到).{0,6}过夜/,
  /挂一晚/,
  /今晚后台/,
  /晚上跑/,
  /明天早上(收|看)/,
  /明早(收|看)/,
  /跨夜(执行|跑|托管|帮我|给我|处理|回填|扫描|测试)/,
  /\bovernight\b/i,
  /\bwhile\s+i\s+sleep\b/i,
];

const explicitCustodyPatterns: RegExp[] = [
  /(开启|进入|启动|切到|切换成|打开)(一下)?(托管|专注|自动|长线|自主)(模式|执行|任务|工作)/,
  /自动(帮我|给我)?(开启|启动|运行|执行).{1,30}(任务|流程|工作|扫描|审计|修复|重构|测试)/,
  /托管给你/,
  /全权交给你/,
  /长线任务/,
  /后台跑/,
  /后台执行/,
  /异步执行/,
  /跑完告诉我/,
  /跑完汇报/,
  /全仓重构/,
  /批量迁移/,
  /深度审计整个/,
  /\b(start|enter|enable)\s+(custody|autonomous|goal)\s+mode\b/i,
  /\blong[-\s]?running\b/i,
  /\bbackground\s+task\b/i,
  /\brun\s+in\s+(the\s+)?background\b/i,
  /\brun\s+unattended\b/i,
];

const iterativeGoalPatterns: RegExp[] = [
  /一直(修|跑|调|改|查|做)到.{1,20}(通过|全绿|完成|没报错|成功|为止)/,
  /挂机跑到完成/,
  /彻底(排查|修复|重构|清理|梳理).{1,24}(直到|并验证|并全部通过|并汇报)/,
  /跑完整个.{1,16}(并验证|并汇报|直到)/,
  /\bkeep\s+(iterating|running|fixing)\s+until\b/i,
  /\buntil\s+all\s+tests?\s+pass\b/i,
];

const awayDeparturePatterns: RegExp[] = [
  /(我)?(先|要)?去(睡觉|睡了|吃饭|午休|开会|出门|忙别的|健身|洗澡)/,
  /(我)?(先|要)?(睡觉|吃饭|午休|开会|出门|健身|洗澡)去了/,
  /我(要|先)?(睡了|下线|离开|出门一趟|不在电脑前|忙去了)/,
  /(我)?(人不在|不在电脑旁|不在工位)/,
  /\b(i'm|i\s+am)\s+(going\s+to\s+(sleep|bed|eat|lunch|dinner)|heading\s+out|stepping\s+away|away\s+from\s+my\s+desk)\b/i,
  /\bwhile\s+i('m|\s+am)?\s*(away|out|eating|in\s+a\s+meeting)\b/i,
  /\bbefore\s+i\s+(get\s+back|wake\s+up|return)\b/i,
];

const awaySleepPatterns: RegExp[] = [
  /睡觉|睡了|明早|明天早上|今晚|挂一晚|过夜/,
  /\b(sleep|bed|wake\s+up|overnight|tonight)\b/i,
];

const delegationActionPatterns: RegExp[] = [
  /(帮我|给我|请你|你(先|来|继续|直接|把|盯着|帮着)?).{0,28}(搞定|做完|修完|修好|跑完|整理完|写完|改完|调完|排查完|重构完|查完|完成|处理完|补全|验证通过|推进|收尾|盯着)/,
  /(交给你|托付给你|靠你|拜托你).{0,20}(搞定|做完|修|跑|处理|推进|看|盯|升级|验证|完)/,
  /把.{1,28}(搞定|做完|修完|修好|跑完|整理完|写完|改完|调完|排查完|重构完|处理完|补全|验证通过|收尾)/,
  /\b(finish|complete|handle|fix|resolve|ship|wrap\s+up|take\s+care\s+of|get\s+\S+(?:\s+\S+){0,6}\s+done)\b/i,
];

const negationPatterns: RegExp[] = [
  /(不要|别|不用|不必|无需|不需要|先别|不是)[^，。！？\n]{0,14}(托管|专注|后台|过夜|挂一晚|挂机|异步|跑一晚|自动模式|长线|自主)/,
  /\b(do\s+not|don't|never|no|skip|without)\b[^.\n]{0,40}\b(custody|background|overnight|async|autonomous|goal\s+mode|unattended)\b/i,
];

const pastRetrospectivePatterns: RegExp[] = [
  /(昨晚|昨天|前天|上周|之前|刚才|刚刚)/,
  /\b(yesterday|last\s+night|earlier\s+today)\b/i,
];

const forwardOverridePatterns: RegExp[] = [
  /(今晚|今夜|明早|明天早上|现在开始|开启托管|进入托管|启动托管|托管给你|全权交给你)/,
  /\b(tonight|start\s+custody|enable\s+custody|run\s+overnight)\b/i,
];

const metaTopicPatterns: RegExp[] = [
  /(长线任务|后台执行|异步执行|全仓重构|过夜托管|托管模式)[^，。！？\n]{0,14}(的源码|源码|函数|方法|接口|文档|说明|架构|方案|配色|样式|逻辑|警告|报错|单元测试)/,
  /关于[^，。！？\n]{0,16}(长线任务|后台执行|异步执行|托管模式|过夜)/,
];

const pureQuestionPatterns: RegExp[] = [
  /[?？]\s*$/,
  /(怎么|怎样|如何|什么是|是什么意思|能不能|可不可以|要不要|会不会|算不算|有什么区别|行不行|好不好|吗|呢)/,
  /^\s*(how|what|what's|why|can\s+i|should\s+i|is\s+it|does\s+it)\b/i,
];

/**
 * Calibrated Custody Mode semantic intent detector:
 * - Four positive intent families (explicit `/goal`, away+delegation, explicit custody, iterative goal, overnight)
 * - Six negative guards (negation, questions, quoted/code/log spans, past retrospective, meta-topic discussion, pure casual sign-offs)
 * Never auto-starts silently; always enters a user-confirmed Launch Card first.
 */
export function detectBotCustodyIntent(text: string): BotCustodyIntent | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const commandMatch = explicitGoalCommand.exec(trimmed);
  if (commandMatch) {
    const body = (commandMatch[1] ?? '').trim();
    if (!body) return null;
    const isOvernight = overnightPatterns.some((pattern) => pattern.test(body));
    return {
      recommendedTier: isOvernight ? 'overnight' : 'long-running',
      category: isOvernight ? 'overnight' : 'explicit-custody',
      reason: '/goal',
      goalPrompt: body,
      explicitCommand: true,
    };
  }

  const plain = stripQuotedCodeAndLogs(trimmed);
  if (!plain) return null;
  if (negationPatterns.some((pattern) => pattern.test(plain))) return null;
  if (pureQuestionPatterns.some((pattern) => pattern.test(plain))) return null;
  if (metaTopicPatterns.some((pattern) => pattern.test(plain))) return null;
  if (
    pastRetrospectivePatterns.some((pattern) => pattern.test(plain)) &&
    !forwardOverridePatterns.some((pattern) => pattern.test(plain))
  ) {
    return null;
  }

  const overnightMatch = overnightPatterns.find((pattern) => pattern.test(plain));
  if (overnightMatch) {
    // Guard bare "过夜" / "明天早上看" without an actionable request if too short & casual.
    const awayOnly =
      awayDeparturePatterns.some((pattern) => pattern.test(plain)) &&
      !delegationActionPatterns.some((pattern) => pattern.test(plain)) &&
      !explicitCustodyPatterns.some((pattern) => pattern.test(plain)) &&
      !iterativeGoalPatterns.some((pattern) => pattern.test(plain));
    if (awayOnly) return null;
    return {
      recommendedTier: 'overnight',
      category: 'overnight',
      reason: overnightMatch.source,
      goalPrompt: trimmed,
    };
  }

  const awayMatch = awayDeparturePatterns.find((pattern) => pattern.test(plain));
  if (awayMatch) {
    const hasDelegation =
      delegationActionPatterns.some((pattern) => pattern.test(plain)) ||
      explicitCustodyPatterns.some((pattern) => pattern.test(plain)) ||
      iterativeGoalPatterns.some((pattern) => pattern.test(plain));
    if (!hasDelegation) return null;
    const isSleep = awaySleepPatterns.some((pattern) => pattern.test(plain));
    return {
      recommendedTier: isSleep ? 'overnight' : 'long-running',
      category: 'away-delegation',
      reason: awayMatch.source,
      goalPrompt: trimmed,
    };
  }

  const iterativeMatch = iterativeGoalPatterns.find((pattern) => pattern.test(plain));
  if (iterativeMatch) {
    return {
      recommendedTier: 'long-running',
      category: 'iterative-goal',
      reason: iterativeMatch.source,
      goalPrompt: trimmed,
    };
  }

  const custodyMatch = explicitCustodyPatterns.find((pattern) => pattern.test(plain));
  if (custodyMatch) {
    return {
      recommendedTier: 'long-running',
      category: 'explicit-custody',
      reason: custodyMatch.source,
      goalPrompt: trimmed,
    };
  }

  return null;
}

/** Raw keyword match. Display/telemetry only; dispatch never follows this alone. */
export function classifyBotPromptTier(text: string): BotPromptClassification {
  const value = text.trim();
  if (!value) return { tier: 'short' };
  const overnight = overnightPatterns.find((pattern) => pattern.test(value));
  if (overnight) return { tier: 'overnight', reason: overnight.source };
  const long =
    explicitCustodyPatterns.find((pattern) => pattern.test(value)) ??
    iterativeGoalPatterns.find((pattern) => pattern.test(value));
  if (long) return { tier: 'long-running', reason: long.source };
  return { tier: 'short' };
}

/**
 * Suggestion helper backed by the calibrated Custody Mode intent detector.
 * Negated, questioning, quoted, past-tense, and casual sign-off text never yields a suggestion.
 */
export function suggestBotPromptTier(text: string): BotPromptSuggestion | null {
  const intent = detectBotCustodyIntent(text);
  if (!intent) return null;
  return {
    tier: intent.recommendedTier,
    reason: intent.reason,
    category: intent.category,
  };
}

export type BotPromptDispatchDecision =
  | {
      tier: BotPromptTier;
      route: 'chat';
      prompt: string;
      mode: BotComposerDispatchMode;
      attachmentFallback?: false;
    }
  | {
      tier: Exclude<BotPromptTier, 'short'>;
      route: 'hosted-task';
      prompt: string;
      mode: BotComposerDispatchMode;
      attachmentFallback?: false;
    };

/**
 * Routing shared by direct and queued sends. Both chat and custody tasks natively
 * carry attachments through the shared local attachment pipeline.
 */
export function resolveBotPromptDispatch(
  text: string,
  _attachmentCount = 0,
  mode: BotComposerDispatchMode = 'chat'
): BotPromptDispatchDecision {
  const prompt = text.trim();
  if (mode === 'chat') return { tier: 'short', route: 'chat', prompt, mode };
  return { tier: mode, route: 'hosted-task', prompt, mode };
}
