import {
  normalizeStructuredAssistantText,
  sanitizeAssistantText,
  type ResponsePolicyMode,
} from '../response-policy';

export interface CanonicalAssistantText {
  content: string;
  structured: ReturnType<typeof normalizeStructuredAssistantText>;
  sanitizer: ReturnType<typeof sanitizeAssistantText>;
}

interface CanonicalAssistantMessage {
  id: string;
  session_id: string;
  role: 'assistant';
  content: string;
  source?: string;
}

interface CanonicalAssistantWriter {
  createMessage(message: CanonicalAssistantMessage): Promise<void>;
}

export function normalizeCanonicalAssistantText(
  rawContent: string,
  mode: ResponsePolicyMode,
  wasCancelled = false
): CanonicalAssistantText {
  const structured = normalizeStructuredAssistantText(rawContent);
  const sanitizer = sanitizeAssistantText(structured.text, { mode });
  const content =
    sanitizer.text ||
    structured.text.trim() ||
    rawContent.trim() ||
    (wasCancelled ? 'Agent run cancelled.' : '');

  return { content, structured, sanitizer };
}

export async function persistCanonicalAssistantMessage(
  writer: CanonicalAssistantWriter,
  message: CanonicalAssistantMessage,
  wait: (milliseconds: number) => Promise<void> = (milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds))
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await writer.createMessage(message);
      return true;
    } catch {
      if (attempt === 0) await wait(25);
    }
  }
  return false;
}
