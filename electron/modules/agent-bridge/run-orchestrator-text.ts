import type { AgentRunResultLike } from './types-internal';

export function extractTextFromResult(result: AgentRunResultLike, accumulatedText: string): string {
  if (result.text?.trim()) return result.text.trim();
  if (result.outputText?.trim()) return result.outputText.trim();
  if (accumulatedText.trim()) return accumulatedText.trim();

  const assistantMessages = [...(result.messages ?? [])]
    .reverse()
    .filter((message) => message.role === 'assistant');
  for (const message of assistantMessages) {
    if (typeof message.content === 'string' && message.content.trim()) {
      return message.content.trim();
    }
    if (Array.isArray(message.content)) {
      const text = message.content
        .filter((part) => part.type === 'text' && part.text?.trim())
        .map((part) => part.text)
        .join('\n')
        .trim();
      if (text) return text;
    }
  }

  return '';
}
