// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// Codex StreamingMarkdown（chatgpt-thread-visibility `Lpa`/`Uaa`/`Haa`/`Iaa` + app-initial `jaa`）
// → react-markdown remark 插件：流式期把文本节点按词分片包成 `<span class="stream-fade">`，
// 每个词带 `--fade-delay`（16ms/词，cap 96ms 后 4ms/词）；已 settle 的词不再挂动画类
// （onAnimationEnd → settled 集合，类只摘不加，避免重渲染后动画复触发）。
// 块级同步 fade（契约 §7.3）：listItem/tableRow/blockquote/thematicBreak 本体挂同款动画，
// delay = 该块首词延迟（CSS :is(hr,li,tr,blockquote) + `--fade-delay`）；listItem 另挂
// `stream-fade-marker`（::marker 0%{color:#0000}）。
// 与 Codex 的差异（R3 弱化标注）：词序号取文档序全局索引而非 token 流 segmentKey；
// 流式中途 markdown 结构翻转（p↔li↔code）可能造成未 settle 词 span 重挂载重播一次动画
// （仅限最近到达的少量词）。
import type { Data, Root, Parent, Text, Node } from 'mdast';
import type { Plugin } from 'unified';

export const FADE_SEGMENT_DELAY_MS = 16; // Codex FS（chatgpt-thread-visibility）
export const FADE_SEGMENT_MAX_DELAY_MS = 96; // Codex IS
/** 超出 cap 后每词追加的毫秒数（Codex jaa 公式：cap 后 4ms/词） */
export const FADE_SEGMENT_OVERFLOW_MS = 4;
/** Only the trailing N word keys keep stream-fade; earlier tokens match final font/style. */
export const FADE_TAIL_WORDS = 8;

/** Codex jaa：`delay = min(n*16, 96)`；超出后 `96 + (n-6)*4`。 */
export function fadeDelayMs(wordIndex: number): number {
  const direct = wordIndex * FADE_SEGMENT_DELAY_MS;
  if (direct <= FADE_SEGMENT_MAX_DELAY_MS) return direct;
  const cappedN = Math.floor(FADE_SEGMENT_MAX_DELAY_MS / FADE_SEGMENT_DELAY_MS);
  return FADE_SEGMENT_MAX_DELAY_MS + (wordIndex - cappedN) * FADE_SEGMENT_OVERFLOW_MS;
}

/** CJK 逐字（Codex Waa/Gaa：汉字/假名/谚文单字符为一个分片）。 */
const CJK_CHARS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}가-힯]/u;
// 分词：CJK 单字 | 拉丁/数字词串 | 标点串 | 空白串（空白黏附于前一词）
const TOKEN_RE = new RegExp(
  `${CJK_CHARS.source}|[\\p{L}\\p{N}]+|[^\\p{L}\\p{N}\\s]+|\\s+`,
  'gu'
);

export interface WordSegment {
  /** 展示文本（尾随空白黏附于前一词，保持原文精确还原） */
  text: string;
  /** 文本内词序号；null = 纯空白分片（不占索引） */
  wordIndex: number | null;
}

/** 纯函数分词（可单测）：把一段文本切成词级 segment，空白并入前一词。 */
export function splitWordSegments(text: string): WordSegment[] {
  const segments: WordSegment[] = [];
  let nextIndex = 0;
  let lastIndex: number | null = null;
  for (const match of text.matchAll(TOKEN_RE)) {
    const token = match[0];
    if (/^\s+$/.test(token)) {
      if (lastIndex !== null) segments[segments.length - 1].text += token;
      else segments.push({ text: token, wordIndex: null });
      continue;
    }
    if (CJK_CHARS.test(token) && token.length === 1) {
      const idx = nextIndex++;
      segments.push({ text: token, wordIndex: idx });
      lastIndex = idx;
      continue;
    }
    const isPunct = /^[^\p{L}\p{N}]+$/u.test(token);
    // 显式分支（不用 `lastIndex ?? nextIndex++`：跨迭代 lastIndex=idx 回流会触发 TS7022 循环推断）。
    let idx: number;
    if (isPunct) {
      idx = lastIndex ?? nextIndex;
    } else {
      idx = nextIndex;
      nextIndex += 1;
    }
    segments.push({ text: token, wordIndex: idx });
    lastIndex = idx;
  }
  return segments;
}

/** 当前全局词序号下，把一段文本转为 word span 节点数组（已 settle → 无类裸文本）。 */
function toWordSpans(
  value: string,
  baseIndex: number,
  isSettled: (key: string) => boolean
): { nodes: Text[]; consumed: number; firstKey: number | null } {
  const segments = splitWordSegments(value);
  const nodes: Text[] = [];
  let consumed = 0;
  let firstKey: number | null = null;
  for (const seg of segments) {
    if (seg.wordIndex === null) {
      nodes.push({ type: 'text', value: seg.text } as unknown as Text);
      continue;
    }
    const global = baseIndex + seg.wordIndex;
    if (firstKey === null) firstKey = global;
    consumed = Math.max(consumed, global + 1);
    nodes.push({
      type: 'text',
      value: seg.text,
      data: {
        hName: 'span',
        hProperties: {
          'data-stream-fade-key': String(global),
          ...(isSettled(String(global)) ? {} : { className: 'stream-fade' }),
          style: { '--fade-delay': `${fadeDelayMs(global)}ms` },
        },
      },
    } as unknown as Text);
  }
  return { nodes, consumed, firstKey };
}

/** 不做词级分片的父节点（行内 code / 代码块 / 原生 html —— Codex 同，代码块不入 fade 列表）。 */
const SKIP_PARENT_TYPES = new Set(['inlineCode', 'code', 'html', 'raw']);

/** 块级同步 fade 的 mdast 节点（CSS :is(hr, li, tr, blockquote)，契约 §7.3）。 */
const BLOCK_FADE_TYPES = new Set(['listItem', 'tableRow', 'blockquote', 'thematicBreak']);

export interface StreamingFadeOptions {
  isStreaming: boolean;
  isSettled: (key: string) => boolean;
  /** When set, words with index < (totalWords - fadeTailWords) are treated as settled. */
  fadeTailWords?: number;
}

interface TextRecord {
  parent: Parent;
  index: number;
  value: string;
  /** 祖先链（root → 直接父），用于推断块级节点的首词 key。 */
  chain: Parent[];
}

/**
 * remark plugin（须在 remarkFileLinks / remarkDirectiveChips / remarkCjkMathGuard 之后执行，
 * 保证文件链接/指令芯片先成形，再对文本做词级分片）。
 * 自递归收集（unist-util-visit 不提供祖先链，且 visit 迭代中 mutate children 会再访问
 * 替换出的 span 而复分片）：先按文档序收集全部待分片文本节点并算好词序号/块首词延迟，
 * 再逆序 splice 落位 —— 已记录索引不受后续替换影响。
 */
export const remarkStreamingFade: Plugin<[StreamingFadeOptions]> = (options) => {
  return (tree) => {
    const root = tree as Root;
    const records: TextRecord[] = [];
    const walk = (node: Node, chain: Parent[], index: number) => {
      if (node.type === 'text') {
        const parent = chain[chain.length - 1];
        if (!parent || SKIP_PARENT_TYPES.has(parent.type)) return;
        const value = (node as Text).value;
        if (!value.trim()) return;
        records.push({ parent, index, value, chain });
        return;
      }
      const children = (node as Parent).children;
      if (!Array.isArray(children)) return;
      for (let i = 0; i < children.length; i++) walk(children[i], [...chain, node as Parent], i);
    };
    walk(root, [], -1);

    // 词序号按文档序分配；同时找出各块级节点的首词 key（块 fade delay = 该块首词延迟）。
    let wordIndex = 0;
    const blockFirstKey = new Map<Node, number>();
    // Pre-count words so we only fade the trailing tail (final font for the rest).
    let totalWords = 0;
    for (const record of records) {
      totalWords += splitWordSegments(record.value).filter((s) => s.wordIndex !== null).length;
    }
    const fadeTail = options.fadeTailWords ?? FADE_TAIL_WORDS;
    const settleBefore = Math.max(0, totalWords - fadeTail);
    const gatedSettled = (key: string) => {
      if (options.isSettled(key)) return true;
      const n = Number(key);
      return Number.isFinite(n) && n < settleBefore;
    };

    const plans = records.map((record) => {
      const { nodes, consumed, firstKey } = toWordSpans(record.value, wordIndex, gatedSettled);
      wordIndex = consumed;
      if (firstKey !== null) {
        // 文档序下最早到达某块的记录即该块首词；自内向外全部未定块取同一 key。
        for (let i = record.chain.length - 1; i >= 0; i--) {
          const ancestor = record.chain[i];
          if (BLOCK_FADE_TYPES.has(ancestor.type) && !blockFirstKey.has(ancestor)) {
            blockFirstKey.set(ancestor, firstKey);
          }
        }
      }
      return { ...record, nodes };
    });

    // 块级元素本体挂同款 fade + listItem 补 ::marker 动画类；className 与既有（如 task-list-item）合并。
    for (const [block, firstKey] of blockFirstKey) {
      const data: Data = ((block as Parent).data ?? {}) as Data;
      const hProperties: Record<string, unknown> = { ...data.hProperties };
      const existing = hProperties.className;
      const classes = existing === undefined ? [] : Array.isArray(existing) ? existing : [existing];
      hProperties.className = [...classes, 'stream-fade-marker'];
      hProperties.style = {
        ...(hProperties.style as Record<string, unknown> | undefined),
        '--fade-delay': `${fadeDelayMs(firstKey)}ms`,
      };
      (block as Parent).data = { ...data, hProperties: hProperties as Data['hProperties'] };
    }

    for (let i = plans.length - 1; i >= 0; i--) {
      const plan = plans[i];
      plan.parent.children.splice(plan.index, 1, ...plan.nodes);
    }
  };
};
