/**
 * token-economy — bound the size of tool results sent to the model.
 *
 * Original New CC implementation. Large tool outputs (file dumps, command logs)
 * bloat the prompt and can blow the context window. This caps an individual
 * result by keeping a head + tail with an explicit truncation marker, so the
 * model still sees the start and end (usually the most useful parts) while the
 * middle is elided.
 */

export const DEFAULT_MAX_TOOL_RESULT_CHARS = 8000;

export interface CapResult {
  text: string;
  truncated: boolean;
  originalLength: number;
}

export function capText(text: string, maxChars = DEFAULT_MAX_TOOL_RESULT_CHARS): CapResult {
  const originalLength = text.length;
  if (originalLength <= maxChars) {
    return { text, truncated: false, originalLength };
  }
  // Reserve room for the marker; split the budget between head and tail.
  const headChars = Math.floor(maxChars * 0.6);
  const tailChars = Math.max(0, maxChars - headChars);
  const omitted = originalLength - headChars - tailChars;
  const head = text.slice(0, headChars);
  const tail = tailChars > 0 ? text.slice(originalLength - tailChars) : '';
  const marker = `\n…[${omitted} characters truncated by token-economy]…\n`;
  return { text: `${head}${marker}${tail}`, truncated: true, originalLength };
}
