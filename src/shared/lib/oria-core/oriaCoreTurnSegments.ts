/**
 * Chronological turn segments for Oria Core Desktop-style interleaving:
 * thinking | text | tools in event-arrival order.
 * Tool groups only collapse CONSECUTIVE tool calls between text/thinking segments.
 *
 * Live turns maintain ONE ordered array appended strictly by event kind changes.
 * Rendering must map this array only — no separate live accumulation area.
 */

export type OriaCoreTurnSegment =
  | {
      id: string;
      kind: 'thinking';
      text: string;
      startedAt?: number;
      /** Wall time when this segment was sealed; used for「已思考 N 秒」. */
      elapsedMs?: number;
      running?: boolean;
    }
  | {
      id: string;
      kind: 'text';
      text: string;
      messageId?: string;
      interim?: boolean;
    }
  | {
      id: string;
      kind: 'tools';
      toolIds: string[];
    };

let segSeq = 0;
function nextId(prefix: string): string {
  segSeq += 1;
  return `${prefix}-${segSeq}-${Date.now()}`;
}

/** Word-ish glue: need a break when abutting alnum/CJK without whitespace. */
export function needsThinkingSeparator(prev: string, next: string): boolean {
  if (!prev || !next) return false;
  if (/\n\s*$/.test(prev) || /^\s/.test(next)) return false;
  const a = prev[prev.length - 1]!;
  const b = next[0]!;
  const wordish = (ch: string) => /[A-Za-z0-9\u4e00-\u9fff]/.test(ch);
  if (wordish(a) && wordish(b)) return true;
  // Heading / bold markers starting mid-stream after prose
  if (/[*#]/.test(b) && /\S/.test(a)) return true;
  // Latin punctuation then CJK / bold / heading — "Good.步骤", "Now.**"
  if (/[.!?:;,，。！？：；]/.test(a) && (/[\u4e00-\u9fff]/.test(b) || /[*#]/.test(b))) return true;
  // "execute.1." or "call.2." style glues — break before a new numbered item
  if (/[.!?:]/.test(a) && /\d/.test(b)) return true;
  return false;
}

/**
 * Intra-segment delta join: ALWAYS plain concat.
 * Separators belong only at real segment / reasoning-block boundaries
 * (new thinking segment after tools, or joinThinkingParagraph for available).
 * Per-delta \n\n splits words across token boundaries (CPU/m + em.).
 */
export function joinThinkingText(prev: string, next: string): string {
  if (!prev) return next;
  if (!next) return prev;
  return `${prev}${next}`;
}

/** Force a paragraph boundary (reasoning.available / block boundaries). */
export function joinThinkingParagraph(prev: string, next: string): string {
  if (!prev) return next;
  if (!next) return prev;
  if (/\n\s*$/.test(prev) || /^\n/.test(next))
    return `${prev.replace(/\n+$/, '\n\n')}${next.replace(/^\n+/, '')}`;
  return `${prev}\n\n${next}`;
}

export function emptyTurnSegments(): OriaCoreTurnSegment[] {
  return [];
}

export function appendThinkingDelta(
  segments: OriaCoreTurnSegment[],
  cleaned: string,
  receivedAt: number,
  opts?: { forceParagraph?: boolean }
): OriaCoreTurnSegment[] {
  if (!cleaned) return segments;
  const last = segments[segments.length - 1];
  if (last?.kind === 'thinking') {
    const text = opts?.forceParagraph
      ? joinThinkingParagraph(last.text, cleaned)
      : joinThinkingText(last.text, cleaned);
    return [
      ...segments.slice(0, -1),
      {
        ...last,
        text,
        running: true,
        startedAt: last.startedAt ?? receivedAt,
        elapsedMs: undefined,
      },
    ];
  }
  return [
    ...segments,
    {
      id: nextId('thinking'),
      kind: 'thinking',
      text: cleaned,
      startedAt: receivedAt,
      running: true,
    },
  ];
}

/**
 * reasoning.available is a snapshot for the *active* thinking segment only.
 * Never open a new thinking segment after text/tools (avoids message-body
 * snapshots landing as a trailing mega-think block).
 */
export function applyReasoningAvailable(
  segments: OriaCoreTurnSegment[],
  cleaned: string,
  receivedAt: number
): OriaCoreTurnSegment[] {
  if (!cleaned) return segments;
  const last = segments[segments.length - 1];
  if (last?.kind === 'thinking') {
    // Snapshot may restate the active block — replace only when it fully covers prior text.
    const prev = last.text.trim();
    const next = cleaned.trim();
    const text =
      !prev || next.startsWith(prev) ? cleaned : joinThinkingParagraph(last.text, cleaned);
    return [
      ...segments.slice(0, -1),
      {
        ...last,
        text,
        running: true,
        startedAt: last.startedAt ?? receivedAt,
        elapsedMs: undefined,
      },
    ];
  }
  return segments;
}

/** Close open thinking so a following tool/text starts a new thinking segment later. */
export function sealOpenThinking(
  segments: OriaCoreTurnSegment[],
  sealedAt?: number
): OriaCoreTurnSegment[] {
  const last = segments[segments.length - 1];
  if (!last || last.kind !== 'thinking' || !last.running) return segments;
  const elapsedMs =
    sealedAt != null && last.startedAt != null
      ? Math.max(0, sealedAt - last.startedAt)
      : last.elapsedMs;
  return [
    ...segments.slice(0, -1),
    {
      ...last,
      running: false,
      ...(elapsedMs != null ? { elapsedMs } : {}),
    },
  ];
}

/**
 * Keep the open (non-interim) text segment in sync with the live stream body.
 * Opens a new text segment when the prior kind was thinking/tools.
 */
export function setOpenTextContent(
  segments: OriaCoreTurnSegment[],
  live: string,
  sealedAt?: number
): OriaCoreTurnSegment[] {
  if (!live) return segments;
  const sealed = sealOpenThinking(segments, sealedAt);
  const last = sealed[sealed.length - 1];
  if (last?.kind === 'text' && !last.interim) {
    return [...sealed.slice(0, -1), { ...last, text: live }];
  }
  // New text after thinking/tools: `live` must already be the post-boundary tail
  // (projection advances sealedStreamOffset on tool.start / interim).
  return [...sealed, { id: nextId('text'), kind: 'text', text: live }];
}

export function appendTextDelta(
  segments: OriaCoreTurnSegment[],
  chunk: string,
  sealedAt?: number
): OriaCoreTurnSegment[] {
  if (!chunk) return segments;
  const sealed = sealOpenThinking(segments, sealedAt);
  const last = sealed[sealed.length - 1];
  if (last?.kind === 'text' && !last.interim) {
    return [...sealed.slice(0, -1), { ...last, text: `${last.text}${chunk}` }];
  }
  return [...sealed, { id: nextId('text'), kind: 'text', text: chunk }];
}

export function sealTextInterim(
  segments: OriaCoreTurnSegment[],
  sealedText: string,
  messageId: string,
  sealedAt?: number
): OriaCoreTurnSegment[] {
  const sealed = sealOpenThinking(segments, sealedAt);
  // Drop trailing open (non-interim) text — replaced by sealed interim bubble.
  let base = sealed;
  const last = base[base.length - 1];
  if (last?.kind === 'text' && !last.interim) {
    base = base.slice(0, -1);
  }
  if (!sealedText.trim()) return base;
  return [
    ...base,
    {
      id: nextId('text'),
      kind: 'text',
      text: sealedText,
      messageId,
      interim: true,
    },
  ];
}

export function appendToolId(
  segments: OriaCoreTurnSegment[],
  toolId: string,
  sealedAt?: number
): OriaCoreTurnSegment[] {
  if (!toolId) return segments;
  const sealed = sealOpenThinking(segments, sealedAt);
  const last = sealed[sealed.length - 1];
  if (last?.kind === 'tools') {
    if (last.toolIds.includes(toolId)) return sealed;
    return [...sealed.slice(0, -1), { ...last, toolIds: [...last.toolIds, toolId] }];
  }
  return [...sealed, { id: nextId('tools'), kind: 'tools', toolIds: [toolId] }];
}

/** Flatten thinking segments for legacy single-block consumers. */
export function flattenThinkingText(segments: OriaCoreTurnSegment[]): string {
  return segments
    .filter((s): s is Extract<OriaCoreTurnSegment, { kind: 'thinking' }> => s.kind === 'thinking')
    .map((s) => s.text)
    .filter(Boolean)
    .join('\n\n');
}

export function resetSegSeqForTests(): void {
  segSeq = 0;
}

/**
 * @deprecated Do not invent order. Live/hydrate must use projection.turnSegments.
 * Kept as empty stub so accidental callers cannot fabricate a fake timeline.
 */
export function synthesizeLiveTurnSegments(_input: {
  thinkingText: string;
  thinkingStartedAt?: number | null;
  texts: Array<{ id: string; text: string; interim?: boolean }>;
  toolIds: string[];
}): OriaCoreTurnSegment[] {
  return [];
}
