interface OriaCoreCallbackMessage {
  role?: string;
  content: unknown;
  displayKind?: unknown;
  display_kind?: unknown;
}

// Match reserved callback envelopes at the start of a user row.
const INTERNAL_CALLBACK_ENVELOPE_RE =
  /^\[(?:IMPORTANT:\s*Background process|ASYNC DELEGATION (?:BATCH COMPLETE|TASK FAILED|COMPLETE)|BACKGROUND (?:TASK|PROCESS) COMPLETE|DELEGATION (?:COMPLETE|RESULT)|MESSAGE_AGENT REPLY)\b/i;
const BACKGROUND_HEARTBEAT_RE = /^\[Background process\s+\S+\s+heartbeat\s+#\d+/i;
const INTERNAL_DISPLAY_KIND_RE =
  /^(?:hidden|internal(?:[._:-].*)?|(?:async[._:-])?callback(?:[._:-].*)?|async_delegation_complete|process_complete)$/i;

export function isInternalOriaCoreCallback(message: OriaCoreCallbackMessage): boolean {
  if (
    [message.displayKind, message.display_kind].some(
      (kind) => typeof kind === 'string' && INTERNAL_DISPLAY_KIND_RE.test(kind)
    )
  ) {
    return true;
  }
  if (message.role !== 'user') return false;
  const text =
    typeof message.content === 'string'
      ? message.content
      : Array.isArray(message.content)
        ? message.content
            .map((part) => {
              if (typeof part === 'string') return part;
              if (part && typeof part === 'object' && 'text' in part)
                return typeof part.text === 'string' ? part.text : '';
              return '';
            })
            .filter(Boolean)
            .join('\n')
        : '';
  const body = text.trimStart();
  return INTERNAL_CALLBACK_ENVELOPE_RE.test(body) || BACKGROUND_HEARTBEAT_RE.test(body);
}
