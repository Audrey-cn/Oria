/**
 * context-estimator — script-aware token estimation for context budgeting.
 *
 * Original New CC implementation. A flat "4 characters per token" heuristic is
 * badly wrong for CJK text: a Chinese/Japanese/Korean character is typically its
 * own token (or more), so 4-chars-per-token underestimates a Chinese transcript
 * by ~4x and lets history blow past the model's context window before compaction
 * ever fires. This module classifies each code point and weights it accordingly,
 * giving the compactor and cache logic a budget figure that holds across a
 * multilingual, multi-provider lineup.
 *
 * The numbers are deliberately conservative heuristics (no tokenizer dependency,
 * fully deterministic): they err slightly high so compaction triggers with
 * headroom rather than after an over-long request 400s. Exact token accounting,
 * when available, comes back from the provider via the usage stream.
 */

import type { CoreModelMessage, CoreToolSpec } from '../ports/model-client';

/** CJK ideographs / kana / hangul: roughly one token per character. */
export const CJK_TOKENS_PER_CHAR = 1;
/** Latin / digits / punctuation / whitespace: roughly four characters per token. */
export const LATIN_CHARS_PER_TOKEN = 4;
/** Emoji and other astral pictographs: usually several tokens each. */
export const EMOJI_TOKENS_PER_CHAR = 2;
/** Per-message framing overhead (role markers, delimiters). */
export const PER_MESSAGE_OVERHEAD_TOKENS = 4;
/** Per tool-call / tool-result framing overhead (id + name wrapper). */
export const PER_TOOL_PART_OVERHEAD_TOKENS = 8;
/** Conservative placeholder estimate for one image part in a multimodal request. */
export const PER_IMAGE_PART_OVERHEAD_TOKENS = 300;
/** Conservative fixed estimate for provider-native file processing. */
export const PER_FILE_PART_OVERHEAD_TOKENS = 1_000;

type CharClass = 'cjk' | 'emoji' | 'latin';

function classifyCodePoint(cp: number): CharClass {
  // CJK ideographs and East-Asian scripts → ~1 token/char.
  if (
    (cp >= 0x4e00 && cp <= 0x9fff) || // CJK Unified Ideographs
    (cp >= 0x3400 && cp <= 0x4dbf) || // CJK Ext A
    (cp >= 0x20000 && cp <= 0x2ebef) || // CJK Ext B–F
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK Compatibility Ideographs
    (cp >= 0x3040 && cp <= 0x309f) || // Hiragana
    (cp >= 0x30a0 && cp <= 0x30ff) || // Katakana
    (cp >= 0x31f0 && cp <= 0x31ff) || // Katakana Phonetic Ext
    (cp >= 0xac00 && cp <= 0xd7af) || // Hangul Syllables
    (cp >= 0x1100 && cp <= 0x11ff) || // Hangul Jamo
    (cp >= 0x3130 && cp <= 0x318f) || // Hangul Compatibility Jamo
    (cp >= 0x3100 && cp <= 0x312f) || // Bopomofo
    (cp >= 0x3000 && cp <= 0x303f) || // CJK Symbols & Punctuation
    (cp >= 0xff00 && cp <= 0xffef) // Fullwidth / Halfwidth Forms
  ) {
    return 'cjk';
  }
  // Emoji and pictographic symbols → multiple tokens each.
  if (
    (cp >= 0x1f300 && cp <= 0x1faff) || // Misc Symbols & Pictographs, Supplemental, Symbols & Pictographs Ext-A
    (cp >= 0x1f000 && cp <= 0x1f2ff) || // Mahjong/Domino/Playing cards, Enclosed Alphanumeric Supplement
    (cp >= 0x2600 && cp <= 0x27bf) || // Misc Symbols + Dingbats
    (cp >= 0x2b00 && cp <= 0x2bff) || // Misc Symbols & Arrows
    cp === 0x200d || // Zero-width joiner (emoji sequences)
    (cp >= 0xfe00 && cp <= 0xfe0f) // Variation selectors
  ) {
    return 'emoji';
  }
  return 'latin';
}

/**
 * Estimate the token count of a free-text string, weighting CJK and emoji
 * code points far more heavily than Latin text. Returns a whole number.
 */
export function estimateTextTokens(text: string | undefined): number {
  if (!text) return 0;
  let cjk = 0;
  let emoji = 0;
  let latin = 0;
  // for…of iterates by code point, so surrogate pairs are counted once.
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    switch (classifyCodePoint(cp)) {
      case 'cjk':
        cjk += 1;
        break;
      case 'emoji':
        emoji += 1;
        break;
      default:
        latin += 1;
    }
  }
  const tokens =
    cjk * CJK_TOKENS_PER_CHAR + emoji * EMOJI_TOKENS_PER_CHAR + latin / LATIN_CHARS_PER_TOKEN;
  return Math.ceil(tokens);
}

/** Estimate tokens for a JSON-serializable payload (tool input/output). */
function estimateSerializedTokens(value: unknown): number {
  if (value === undefined || value === null) return 0;
  const text = typeof value === 'string' ? value : safeStringify(value);
  return estimateTextTokens(text);
}

function safeStringify(value: unknown): string | undefined {
  try {
    return typeof value === 'function' || typeof value === 'symbol'
      ? undefined
      : JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Estimate the token cost of a single core message (text + reasoning + tools). */
export function estimateMessageTokens(message: CoreModelMessage): number {
  let total = PER_MESSAGE_OVERHEAD_TOKENS;
  total += estimateTextTokens(message.text);
  total += estimateTextTokens(message.reasoning);
  for (const image of message.images ?? []) {
    total += PER_IMAGE_PART_OVERHEAD_TOKENS + estimateTextTokens(image.mediaType);
  }
  for (const file of message.files ?? []) {
    total +=
      PER_FILE_PART_OVERHEAD_TOKENS +
      estimateTextTokens(file.mediaType) +
      estimateTextTokens(file.filename);
  }
  for (const call of message.toolCalls ?? []) {
    total +=
      PER_TOOL_PART_OVERHEAD_TOKENS +
      estimateTextTokens(call.toolName) +
      estimateSerializedTokens(call.input);
  }
  for (const result of message.toolResults ?? []) {
    total +=
      PER_TOOL_PART_OVERHEAD_TOKENS +
      estimateTextTokens(result.toolName) +
      estimateSerializedTokens(result.output);
    for (const image of result.images ?? []) {
      total += PER_IMAGE_PART_OVERHEAD_TOKENS + estimateTextTokens(image.mediaType);
    }
  }
  return total;
}

/** Estimate the total token cost of a message list. */
export function estimateMessagesTokens(messages: readonly CoreModelMessage[]): number {
  let total = 0;
  for (const message of messages) {
    total += estimateMessageTokens(message);
  }
  return total;
}

/**
 * Estimate the fixed per-request overhead the messages don't include: the system
 * prompt plus every tool's name/description/schema. On tool-heavy turns this is
 * often tens of thousands of tokens, so leaving it out makes compaction fire too
 * late. Counted once per request (it is the cacheable prefix).
 */
export function estimateRequestOverheadTokens(
  systemPrompt: string | undefined,
  tools: readonly CoreToolSpec[]
): number {
  let total = estimateTextTokens(systemPrompt);
  for (const tool of tools) {
    total +=
      PER_TOOL_PART_OVERHEAD_TOKENS +
      estimateTextTokens(tool.name) +
      estimateTextTokens(tool.description) +
      estimateSerializedTokens(tool.inputSchema);
  }
  return total;
}
