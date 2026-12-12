import type {
  SanitizeAssistantTextOptions,
  SanitizeAssistantTextResult,
  SanitizedStreamChunk,
} from './types';

const FENCE_RE = /(```[\s\S]*?```)/g;
const EMOJI_RE = /[\p{Extended_Pictographic}️‍]/gu;

const LEADING_FILLER_PATTERNS: RegExp[] = [
  /^\s*(好的|好|没问题|当然可以|当然|明白了|收到|可以的|非常好|太好了|没错)[^\n]*(帮你|为你|分析|处理|看看|梳理|说明)[^\n]*(?:\n|$)/i,
  /^\s*(sure|certainly|absolutely|great|ok(?:ay)?|no problem|got it|let'?s do this|happy to help)[^\n]*(help|assist|take a look|analy[sz]e|walk through)[^\n]*(?:\n|$)/i,
  /^\s*(好的|好|没问题|当然可以|当然|明白了|收到|可以的|非常好|太好了|没错)[，,！!。.\s]*(我来|我会|下面|接下来|现在)?[，,！!。.\s]*/i,
  /^\s*(sure|certainly|absolutely|great|ok(?:ay)?|no problem|got it|let'?s do this|happy to help)[,!.\s]*(i'?ll|i will|let me|here'?s|below is|now)?[,!.\s]*/i,
];

const GENERIC_HEADING_PATTERNS: RegExp[] = [
  /^\s{0,3}#{1,3}\s*(总结|完整报告|分析报告|执行报告|详细分析|Summary|Full report|Analysis report|Execution report)\s*\n+/i,
  /^\s*(以下是|下面是)\s*(完整|详细)?\s*(分析|报告|总结)[：:]\s*/i,
];

const TRAILING_SIGNOFF_PATTERNS: RegExp[] = [
  /\n+\s*(希望这对你有帮助|如需更多帮助请告诉我|如果你还有问题.*|Hope this helps\.?|Let me know if you need anything else\.?)\s*$/i,
];

const INITIAL_ACKNOWLEDGEMENT_RE =
  /^(?:好的|好|没问题|当然可以|当然|明白了|收到|可以的|非常好|太好了|没错|sure|certainly|absolutely|great|ok(?:ay)?|no problem|got it)$/i;
const STREAM_BRIDGE_PUNCTUATION_RE = /^[\s，,。.!！：:；;、]+/;

function splitFencedBlocks(value: string): string[] {
  return value.split(FENCE_RE);
}

function isFence(part: string): boolean {
  return part.startsWith('```') && part.endsWith('```');
}

function applyOutsideFences(
  value: string,
  transform: (part: string, index: number) => string
): string {
  return splitFencedBlocks(value)
    .map((part, index) => (isFence(part) ? part : transform(part, index)))
    .join('');
}

function stripEmojiOutsideFences(value: string): { text: string; changed: boolean } {
  const text = applyOutsideFences(value, (part) => part.replace(EMOJI_RE, ''));
  return { text, changed: text !== value };
}

function stripLeadingNoise(value: string): { text: string; reasons: string[] } {
  let text = value;
  const reasons: string[] = [];

  for (const pattern of LEADING_FILLER_PATTERNS) {
    const next = text.replace(pattern, '');
    if (next !== text && next.trim()) {
      text = next;
      reasons.push('leading-filler');
      break;
    }
  }

  for (const pattern of GENERIC_HEADING_PATTERNS) {
    const next = text.replace(pattern, '');
    if (next !== text && next.trim()) {
      text = next;
      reasons.push('generic-heading');
      break;
    }
  }

  return { text, reasons };
}

function stripTrailingNoise(value: string): { text: string; changed: boolean } {
  let text = value;
  for (const pattern of TRAILING_SIGNOFF_PATTERNS) {
    text = text.replace(pattern, '');
  }
  return { text, changed: text !== value };
}

function normalizeTextWhitespace(value: string): { text: string; changed: boolean } {
  const text = applyOutsideFences(value, (part) =>
    part.replace(/[ \t]+\n/g, '\n').replace(/\n{4,}/g, '\n\n\n')
  ).trim();
  return { text, changed: text !== value };
}

export function sanitizeAssistantText(
  value: string,
  options: SanitizeAssistantTextOptions = {}
): SanitizeAssistantTextResult {
  const original = value ?? '';
  let text = original;
  const reasons = new Set<string>();

  const emoji = stripEmojiOutsideFences(text);
  text = emoji.text;
  if (emoji.changed) reasons.add('emoji');

  if (!options.streaming) {
    const leading = stripLeadingNoise(text);
    text = leading.text;
    leading.reasons.forEach((reason) => reasons.add(reason));
    const trailing = stripTrailingNoise(text);
    text = trailing.text;
    if (trailing.changed) reasons.add('trailing-signoff');
  }

  const whitespace = normalizeTextWhitespace(text);
  text = whitespace.text;
  if (whitespace.changed) reasons.add('whitespace');

  return {
    text,
    changed: text !== original,
    reasons: Array.from(reasons),
    originalLength: original.length,
    sanitizedLength: text.length,
  };
}

function shouldHoldInitialBuffer(raw: string): boolean {
  const trimmed = raw.trimStart();
  return !trimmed;
}

function stripStreamingBridgePunctuation(delta: string, emitted: string): string {
  const emittedText = emitted.trim();
  if (!emittedText || !INITIAL_ACKNOWLEDGEMENT_RE.test(emittedText)) {
    return delta;
  }
  const stripped = delta.replace(STREAM_BRIDGE_PUNCTUATION_RE, '');
  return stripped || delta;
}

export class StreamingOutputSanitizer {
  private raw = '';
  private emitted = '';

  constructor(private readonly options: SanitizeAssistantTextOptions = {}) {}

  pushDelta(delta: string): SanitizedStreamChunk {
    this.raw += delta;
    return this.next();
  }

  setFull(value: string): SanitizedStreamChunk {
    this.raw = value;
    return this.next();
  }

  finish(value?: string): SanitizeAssistantTextResult {
    if (value !== undefined) {
      this.raw = value;
    }
    const result = sanitizeAssistantText(this.raw, {
      ...this.options,
      streaming: false,
    });
    this.emitted = result.text;
    return result;
  }

  private next(): SanitizedStreamChunk {
    const result = sanitizeAssistantText(this.raw, {
      ...this.options,
      streaming: true,
    });
    if (shouldHoldInitialBuffer(this.raw)) {
      return { text: '', accumulated: result.text, result, held: true };
    }

    const nextText = result.text.startsWith(this.emitted)
      ? result.text.slice(this.emitted.length)
      : result.text;
    const visibleNextText = stripStreamingBridgePunctuation(nextText, this.emitted);
    this.emitted = result.text;
    return { text: visibleNextText, accumulated: result.text, result, held: false };
  }
}

export function createStreamingOutputSanitizer(options: SanitizeAssistantTextOptions = {}) {
  return new StreamingOutputSanitizer(options);
}
