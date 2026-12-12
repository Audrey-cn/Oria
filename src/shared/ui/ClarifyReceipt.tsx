import { tLang } from '../i18n';

function answerText(value: unknown): string | null {
  if (Array.isArray(value)) {
    const choices = value
      .filter((choice): choice is string => typeof choice === 'string')
      .map((choice) => choice.replace(/\s+/gu, ' ').trim())
      .filter(Boolean);
    return choices.length ? choices.join(', ') : null;
  }
  if (typeof value !== 'string') return null;
  if (value.trim().startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) return answerText(parsed);
    } catch {
      // Free-form answers can begin with a literal bracket.
    }
  }
  return value.replace(/\s+/gu, ' ').trim() || null;
}

/** Only confirmed clarify answers may replace a tool's detailed history row. */
export function getClarifyReceiptAnswer(
  toolName: string,
  status: string,
  result: unknown
): string | null {
  if (toolName !== 'clarify' || status !== 'complete') return null;
  let parsed = result;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (record.error || record.is_error === true) return null;
  if (Array.isArray(record.responses)) {
    const answers = record.responses.flatMap((response: unknown) => {
      if (!response || typeof response !== 'object' || Array.isArray(response)) return [];
      const entry = response as Record<string, unknown>;
      if (entry.status !== 'answered') return [];
      const answer = answerText(entry.user_response);
      return answer ? [answer] : [];
    });
    return answers.length ? answers.join(' · ') : null;
  }
  if (record.status !== undefined && record.status !== 'answered') return null;
  return answerText(record.user_response ?? record.answer);
}

export function ClarifyReceipt({ answer, language }: { answer: string; language: string }) {
  const text = tLang(language, 'oriaCore.prompt.selected', { answer });
  return (
    <div
      data-clarify-receipt
      role="status"
      aria-label={text}
      className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border border-border-subtle px-2.5 py-1 text-xs text-text-400"
    >
      <span aria-hidden="true" className="shrink-0">
        ✓
      </span>
      <span className="truncate whitespace-nowrap" title={text}>
        {text}
      </span>
    </div>
  );
}
