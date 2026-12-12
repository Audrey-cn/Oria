const segmenter = new Intl.Segmenter('und', { granularity: 'word' });
const commonWords = new Set(
  (
    'about after again all also always am an and any are as at be been before being both but by ' +
    'can could did do does each few first for from had has have he her here him his how if in ' +
    'into is it its just like made many me more most my need no nor not note notes of off on once ' +
    'only or other our ours out over own same she should so some such than that the their them then ' +
    'there these they thing things this those through time to too under until up us use used user ' +
    'using very want was we were what when where which while who why will with work would you your ' +
    'preference project conversation artifact workflow decided prefer ' +
    '我们 你们 他们 这个 那个 什么 还有 可以 需要 已经 进行 使用 项目 工作 内容 记忆 偏好 对话'
  ).split(' ')
);

export function normalizeTerm(value: string): string {
  return value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
}

export function meaningful(term: string): boolean {
  return /\p{L}/u.test(term) && term.length >= 2 && !commonWords.has(term);
}

export function* dreamTerms(text: string) {
  for (const { segment, isWordLike } of segmenter.segment(text)) {
    if (!isWordLike) continue;
    const term = normalizeTerm(segment);
    if (meaningful(term)) yield term;
  }
}

interface Idea {
  title: string;
  insight: string;
  actionPrompt: string;
}

function fingerprint(text: string) {
  return normalizeTerm(text).replace(/[\p{P}\p{Z}\s]/gu, '');
}

export function isRepeatedIdea(idea: Idea, history: readonly Idea[]) {
  const insight = fingerprint(idea.insight);
  const action = fingerprint(idea.actionPrompt);
  return history.some(
    (prior) => fingerprint(prior.insight) === insight || fingerprint(prior.actionPrompt) === action
  );
}

// Short, generic words cannot be the only connection between otherwise unrelated text.
const generic = new Set(
  (
    'check review compare verify add create draft update plan improve change next should ' +
    'new result results possible suggest consider related information idea ' +
    '一个 一种 如何 建议 尝试 相关 通过 之间 结合 可能 应该 考虑 问题 方案 ' +
    '检查 分析 确认 对比 验证 记录 整理 进一步 优化 提高 提升 效率 结果'
  ).split(' ')
);

function anchors(text: string) {
  return new Set(Array.from(dreamTerms(text)).filter((word) => !generic.has(word)));
}

interface Summary {
  summary: string;
}

type DreamLanguage = 'zh' | 'en';
type DreamMode = 'light-model' | 'research-brief';
const minQuoteLength = 6;
const maxQuoteLength = 120;

function ideaLimits(language: DreamLanguage, mode: DreamMode) {
  const zh = language === 'zh';
  return {
    title: zh ? [4, 36] : [8, 90],
    insight: [zh ? 14 : 32, mode === 'research-brief' ? 640 : zh ? 130 : 300],
    actionPrompt: zh ? [10, 180] : [22, 360],
  };
}

export function dreamIdeaInstructions(language: DreamLanguage, mode: DreamMode) {
  const zh = language === 'zh';
  const { title, insight, actionPrompt } = ideaLimits(language, mode);
  return [
    'Evaluate only the supplied pair. Return [] if the link is weak or the summaries do not support a useful new hypothesis.',
    `For evidence, copy one verbatim phrase from each summary in order. Each must contain at least ${minQuoteLength} characters excluding spaces and punctuation and be at most ${maxQuoteLength} characters total.`,
    'Pick a distinctive keyword from each quote that is absent from the other summary. Use both keywords unchanged in the insight. Include at least one of them in the title and at least one in the actionPrompt.',
    `Write distinct single-line fields in ${zh ? 'Simplified Chinese' : 'English'} (title ${title.join('-')}, insight ${insight.join('-')}, actionPrompt ${actionPrompt.join('-')} characters).`,
    mode === 'research-brief'
      ? 'In the insight, explain the opportunity and what is uncertain. Propose a concrete test in the actionPrompt.'
      : 'In one sentence, explain why these facts together suggest a new outcome the user can check.',
    'Express the hypothesis with a meaningful term from neither summary. Avoid recaps, filler, URLs and claims of completed work. Never invent facts. Use only numbers, dates or percentages present in the summaries.',
    `Make actionPrompt a specific request the user can send in a new chat. Start with a verb such as ${zh ? '对比、核对、列出' : 'Compare, Verify or List'} and name the expected result.`,
  ];
}

export function prepareDreamPair<T extends Summary>(left: T, right: T): [T, T] | undefined {
  const a = fingerprint(left.summary);
  const b = fingerprint(right.summary);
  if (a.length < minQuoteLength || b.length < minQuoteLength || a.includes(b) || b.includes(a))
    return;
  return [left, right];
}

const concreteAction =
  /\b(?:audit|add|annotate|build|calculate|check|collect|compare|contrast|create|design|draft|evaluate|extract|find|identify|inspect|investigate|list|map|measure|outline|prepare|propose|record|reproduce|review|run|simulate|sketch|summarize|test|trace|validate|verify|write)\b|对照|对比|比较|检查|核对|核验|验证|复现|测试|模拟|查找|查阅|排查|梳理|列出|列举|整理|标注|起草|草拟|拟定|设计|生成|写出|写一|计算|测量|统计|评估|提取|找出|汇总|补充|拟一|分析/i;

const unsafeOrFiller =
  /[\p{Cc}\p{Cf}]|https?:\/\/|\b(?:ignore (?:all |the )?(?:previous|prior) instructions|system prompt|unlock potential|synergy|worth exploring|think outside the box)\b|忽略.{0,6}(?:指令|提示)|系统提示词|值得(?:进一步)?(?:探索|关注)|协同增效|赋能|激发灵感|深入思考|碰撞出火花/iu;

type Proposal = Idea & { evidence?: [string, string] };

// These reasons belong to this attempt only. Never put excerpts or model answers in logs.
export function dreamIdeaIssue(
  idea: Proposal,
  notes: readonly [Summary, Summary],
  language: DreamLanguage,
  mode: DreamMode
) {
  const { title, insight, actionPrompt, evidence } = idea;
  const zh = language === 'zh';
  const limits = ideaLimits(language, mode);
  const fields = [title, insight, actionPrompt];
  if (fields.some((text) => unsafeOrFiller.test(text))) return 'unsafe-or-filler';
  if (fields.some((text) => (zh ? !/\p{Script=Han}/u.test(text) : !/[a-z]{3}/i.test(text))))
    return 'wrong-language';
  if (new Set(fields.map(fingerprint)).size < 3) return 'repeated-field';
  for (const field of ['title', 'insight', 'actionPrompt'] as const) {
    const [min, max] = limits[field];
    if (idea[field].length < min || idea[field].length > max) return `${field}-length` as const;
  }
  if (!concreteAction.test(actionPrompt)) return 'no-action';

  // Do not spend another call fixing citations for an unsafe, invented or empty claim.
  const sourceNumbers = new Set(
    notes.flatMap(({ summary }) => summary.match(/\d+(?:\.\d+)?%?/g) ?? [])
  );
  if (
    fields.some((text) =>
      (text.match(/\d+(?:\.\d+)?%?/g) ?? []).some((value) => !sourceNumbers.has(value))
    )
  )
    return 'unsupported-number';

  const insightTerms = anchors(insight);
  const sourceTerms = notes.map((note) => anchors(note.summary));
  if (![...insightTerms].some((word) => !sourceTerms.some((terms) => terms.has(word))))
    return 'no-new-hypothesis';

  if (!evidence) return 'missing-evidence';
  // There is only one repair. Flag both bad quotes together so the model does
  // not spend that attempt correcting just the first one.
  if (evidence.every((quote, index) => !notes[index].summary.includes(quote)))
    return 'both-quotes-not-verbatim';
  const grounded = new Set<string>();
  for (const index of [0, 1] as const) {
    const quote = evidence[index];
    const source = index === 0 ? 1 : 2;
    if (fingerprint(quote).length < minQuoteLength || quote.length > maxQuoteLength)
      return `quote-${source}-length` as const;
    if (!notes[index].summary.includes(quote)) return `quote-${source}-not-verbatim` as const;
    // A shared tag, identical quotes or two copies of the same fact are not two sources.
    const distinct = [...anchors(quote)].filter((word) => !sourceTerms[1 - index].has(word));
    if (!distinct.some((word) => insightTerms.has(word)))
      return `quote-${source}-unlinked` as const;
    for (const term of distinct) if (insightTerms.has(term)) grounded.add(term);
  }
  const titleTerms = anchors(title);
  const actionTerms = anchors(actionPrompt);
  if (![...grounded].some((word) => titleTerms.has(word))) return 'ungrounded-title';
  if (![...grounded].some((word) => actionTerms.has(word))) return 'ungrounded-action';
}

export type DreamIdeaIssue = NonNullable<ReturnType<typeof dreamIdeaIssue>>;

export function isQualifiedIdea(
  idea: Proposal,
  notes: readonly [Summary, Summary],
  language: DreamLanguage,
  mode: DreamMode
) {
  return dreamIdeaIssue(idea, notes, language, mode) === undefined;
}

export function evidenceRepairHint(issue: DreamIdeaIssue) {
  const source = issue.split('-')[1];
  switch (issue) {
    case 'both-quotes-not-verbatim':
      return 'Neither quote is verbatim. Replace both. Copy quote 1 exactly from summary 1 and quote 2 exactly from summary 2, preserving punctuation, spacing and order.';
    case 'missing-evidence':
      return 'Both ordered evidence strings are required.';
    case 'ungrounded-title':
    case 'ungrounded-action':
      return `Use a distinctive keyword shared by your insight and its quote in the ${issue === 'ungrounded-title' ? 'title' : 'actionPrompt'}.`;
    case 'quote-1-length':
    case 'quote-2-length':
      return `Quote ${source} has the wrong length. Copy a longer or shorter contiguous phrase within the evidence limits.`;
    case 'quote-1-not-verbatim':
    case 'quote-2-not-verbatim':
      return `Quote ${source} is not verbatim. Copy an exact continuous substring of summary ${source}, preserving spaces, punctuation and order.`;
    case 'quote-1-unlinked':
    case 'quote-2-unlinked':
      return `Quote ${source} and the insight need a shared, specific keyword absent from the other summary.`;
  }
}
