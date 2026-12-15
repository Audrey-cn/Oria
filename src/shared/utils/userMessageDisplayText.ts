
import { stripHandoffHeader, stripHandoffReturnHeader } from '../lib/botHandoff';
import {
  parseProposalDecisionPrompt,
  readProposalDecision,
  proposalDecisionSummary,
  truncatedProposalDecision,
} from '../lib/proposal';
function stripContextWrappers(text: string): string {
  let visible = text.replace(
    /(?:\r?\n\r?\n)?<((?:oria|newcc)-bot-delegation-context|memory-context|oria-context-pack)>[\s\S]*?(?:<\/\1>|$)/g,
    ''
  );
  visible = visible.replace(
    /(?:\r?\n\r?\n)?<(system-reminder|(?:oria|oria-core|hermes)-system-context)>[\s\S]*?<\/\1>/g,
    ''
  );
  if (!visible.endsWith('…')) return visible;
  visible = visible.replace(
    /(?:\r?\n\r?\n)?<(system-reminder|(?:oria|oria-core|hermes)-system-context)>[\s\S]*…$/g,
    ''
  );
  // An abbreviated opening tag must still identify a reserved wrapper.
  const partial =
    /(?:\r?\n\r?\n)?<((?:oria|newcc)-bot-[a-z-]*|(?:oria|oria-core|hermes)-system-[a-z-]*|system-[a-z-]*|memory-[a-z-]*|oria-context-[a-z-]*)…$/.exec(
      visible
    );
  if (partial) {
    const name = partial[1].replace(/^(?:oria|newcc|oria-core|hermes)-(?=bot-|system-)/, '');
    const tags = [
      'bot-delegation-context',
      'system-context',
      'system-reminder',
      'memory-context',
      'oria-context-pack',
    ];
    if (tags.some((tag) => tag.startsWith(name))) return visible.slice(0, partial.index);
  }
  return visible;
}

const machineNote =
  /[ \t]*\[(?:System note:|System:|Runtime note:|Triggering message id:|Note: this message came from HUD mode\b)[^\r\n]*\][ \t]*/i;
const leadingNotes = new RegExp(
  `^(?:[ \\t]*\\r?\\n)*(?:${machineNote.source}(?:\\r?\\n|$)(?:[ \\t]*\\r?\\n)*)+`,
  'i'
);
const trailingNotes = new RegExp(
  `(?:^|(?:\\r?\\n[ \\t]*)+)(?:${machineNote.source}(?:\\r?\\n[ \\t]*)*)+$`,
  'i'
);

const mediaAnnotation =
  /\[(?:(?:Image attached(?: at)?|The user attached an image|User attached image|User sent an image):[ \t]*(?<image>[^\r\n\]]+)|(?<imageMarker>Image no longer retained|The user sent an image~[\s\S]*?)|(?<visionHint>If you need a closer look, use vision_analyze[\s\S]*?|Examine it with the vision_analyze tool[^\r\n\]]*)|(?:User attached (?:PDF|file)|User sent (?:audio|a video|a file)):[ \t]*(?<file>[^\r\n\]]+)|The user sent (?<mediaType>a text document|a document|an audio file attachment|a video attachment|a voice message)(?<details>[^\r\n\]]*))\]|\[Shared attachment\] file:[ \t]*(?<shared>[^\r\n]+)/gi;
const screenshotLine = /^[ \t]*\[screenshot(?:[ \t]+detail=(?:low|high|auto))?\][ \t]*(?=\r?$)/gim;
const imageReferenceLine =
  /^[ \t]*@image:(`[^`\r\n]+`|"[^"\r\n]+"|'[^'\r\n]+'|[^\s`"']+)[ \t]*(?=\r?$)/gim;
const imageTransportLine = new RegExp(
  `${imageReferenceLine.source}|${screenshotLine.source}`,
  'gmi'
);
const internalImagePath = /(?:^|[\\/])cache[\\/](?:documents|images)[\\/]/i;

function attachmentPath(reference: string): string {
  const path = reference
    .trim()
    .replace(/^([`"'])([\s\S]*)\1$/, '$2')
    .replaceAll('\\', '/');
  return /^https?:\/\//i.test(path) ? path.split(/[?#]/, 1)[0] : path;
}

function attachmentBasename(reference: string): string {
  return attachmentPath(reference).split('/').at(-1) ?? '';
}

/** Remove the separator for a transport-only line while preserving surrounding indentation. */
function stripAnnotations(
  text: string,
  pattern: RegExp,
  remove: (match: RegExpExecArray) => boolean
): string {
  let visible = '';
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    if (!remove(match)) continue;
    let start = match.index;
    let end = start + match[0].length;
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const suffix = text.slice(end);
    const lineEnd = /^[ \t]*(?=\r?\n|$)/.exec(suffix);
    if (lineEnd && /^[ \t]*$/.test(text.slice(lineStart, start))) {
      const separator = /(?:\r?\n){1,2}$/.exec(text.slice(cursor, lineStart));
      start = Math.max(cursor, lineStart - (separator?.[0].length ?? 0));
      if (start === cursor && !visible) {
        end += /^[ \t]*(?:\r?\n(?:[ \t]*\r?\n)*)?/.exec(suffix)![0].length;
      } else if (!suffix.trim()) {
        end = text.length;
      } else {
        end += lineEnd[0].length;
      }
    }
    visible += text.slice(cursor, start);
    cursor = end;
  }
  return visible + text.slice(cursor);
}

/** Work on display text only. Keep authored whitespace and the original transport payload. */
function sanitizeUserMessage(rawText: string, language: string) {
  const text = stripHandoffReturnHeader(stripHandoffHeader(rawText));
  const attachments = new Set<string>();
  const imagePaths = new Set<string>();
  const screenshot = language === 'zh' ? '屏幕截图' : 'Screenshot';
  let removedImage = false;
  const addAttachment = (label: string) => {
    if (label.trim()) attachments.add(label.trim());
  };
  const addImage = (reference = '') => {
    removedImage = true;
    const name = attachmentBasename(reference);
    if (!name) return;
    imagePaths.add(attachmentPath(reference));
    addAttachment(/^(?:screenshot|(?:oria|newcc)-)/i.test(name) ? screenshot : name);
  };

  let visible = text.replace(
    /^[ \t]*\[OUT-OF-BAND USER MESSAGE[^\r\n\]]*\][ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\[\/OUT-OF-BAND USER MESSAGE\][ \t]*(?=\r?$)/gm,
    '$1'
  );
  visible = stripContextWrappers(visible).replace(leadingNotes, '').replace(trailingNotes, '');
  visible = visible.replace(
    /(?:^|(?:\r?\n){1,2})(?:User-provided attachment contents:|--- Context Warnings ---|--- Attached Context ---)\r?\n[\s\S]*$/,
    (block) => {
      const files = /(?:^|\r?\n)User-provided attachment contents:\r?\n([\s\S]*)$/.exec(block)?.[1];
      for (const [, name] of files?.matchAll(/^File ("(?:\\.|[^"\\\r\n])+")/gm) ?? []) {
        try {
          addAttachment(attachmentBasename(JSON.parse(name)));
        } catch {
          addAttachment(attachmentBasename(name));
        }
      }
      return '';
    }
  );
  visible = visible.replace(
    /(?:\r?\n\r?\n)?<oria-attached-material\b[^>]*\btitle="([^"]+)"[^>]*>[\s\S]*?(?:<\/oria-attached-material>|$)/g,
    (_block, title: string) => {
      addAttachment(title);
      return '';
    }
  );
  visible = visible.replace(
    /\r?\n\r?\n(?:材料：|Material: )([^\r\n]+)(?:\r?\n\r?\n[\s\S]*)?$/,
    (block, title: string, offset: number) => {
      if (!visible.slice(0, offset).trim()) return block;
      addAttachment(title);
      return '';
    }
  );
  visible = stripAnnotations(visible, mediaAnnotation, ({ groups }) => {
    const { image, imageMarker, visionHint, file, shared, mediaType, details } = groups!;
    if (image || imageMarker || visionHint) {
      const path = /image_url:[ \t]*([^\r\n]+?)(?:[ \t]+~)?$/i.exec(visionHint ?? '')?.[1];
      addImage(image ?? path);
    } else if (mediaType) {
      const value = details.replace(/^:[ \t]*/, '');
      const named = /^["'](.+?)["'](?=\. |$)/.exec(value);
      const path = named?.[1] ?? (details.startsWith(':') ? value.split(/ \(/, 1)[0] : '');
      const label = /voice message/i.test(mediaType)
        ? language === 'zh'
          ? '语音消息'
          : 'Voice message'
        : /audio/i.test(mediaType)
          ? language === 'zh'
            ? '音频'
            : 'Audio'
          : /video/i.test(mediaType)
            ? language === 'zh'
              ? '视频'
              : 'Video'
            : language === 'zh'
              ? '文档'
              : 'Document';
      addAttachment(attachmentBasename(path) || label);
    } else {
      addAttachment(attachmentBasename(file ?? shared));
    }
    return true;
  });
  // A run of image references and screenshot markers belongs to the same attachment block.
  const pairedReferences = new Set<number>();
  if (/\[screenshot/i.test(visible)) {
    let run: RegExpExecArray[] = [];
    let end = 0;
    const markPairedReferences = () => {
      if (run.some((match) => !match[1])) {
        for (const match of run) if (match[1]) pairedReferences.add(match.index);
      }
    };
    for (const match of visible.matchAll(imageTransportLine)) {
      if (visible.slice(end, match.index).trim()) {
        markPairedReferences();
        run = [];
      }
      run.push(match);
      end = match.index + match[0].length;
    }
    markPairedReferences();
  }
  visible = stripAnnotations(visible, imageReferenceLine, (match) => {
    const path = attachmentPath(match[1]);
    if (
      !internalImagePath.test(path) &&
      !imagePaths.has(path) &&
      !pairedReferences.has(match.index)
    )
      return false;
    addImage(match[1]);
    return true;
  });
  visible = stripAnnotations(visible, screenshotLine, () => {
    addImage();
    return true;
  });
  visible = visible.replace(leadingNotes, '').replace(trailingNotes, '');
  if (removedImage && !imagePaths.size) addAttachment(screenshot);
  if (removedImage && visible.trim() === 'What do you see in this image?') visible = '';
  return { text: visible, attachments: [...attachments] };
}

export function stripUserMessageContext(text: string): string {
  return sanitizeUserMessage(text, 'zh').text;
}

export function extractUserMessageDisplay(
  text: string,
  emptyFallback = '',
  language = 'zh'
): { text: string; attachments: string[] } {
  const { text: visible, attachments } = sanitizeUserMessage(text, language);
  return { text: visible.trim() ? visible : attachments.length ? '' : emptyFallback, attachments };
}

export interface ParsedMaterialHandoff {
  receipt: string;
  sourceTitle: string;
  sourceKind?: 'bot' | 'group';
  excerpt: string;
  note?: string;
}

export function parseMaterialHandoffMessage(
  text: string,
  language = 'zh'
): ParsedMaterialHandoff | null {
  const { text: visible } = extractUserMessageDisplay(text, '', language);
  if (!visible.startsWith('[Oria material handoff]\n')) return null;
  const body = visible.indexOf('\n{');
  if (body < 0) return null;
  try {
    const handoff = JSON.parse(visible.slice(body + 1));
    if (
      typeof handoff?.source?.title === 'string' &&
      typeof handoff.excerpt === 'string' &&
      typeof handoff.receipt === 'string'
    ) {
      const note =
        typeof handoff.note === 'string' && handoff.note.trim() ? handoff.note.trim() : undefined;
      const sourceKind =
        handoff.source.kind === 'bot' || handoff.source.kind === 'group'
          ? handoff.source.kind
          : undefined;
      return {
        receipt: handoff.receipt,
        sourceTitle: handoff.source.title,
        ...(sourceKind ? { sourceKind } : {}),
        excerpt: handoff.excerpt,
        ...(note ? { note } : {}),
      };
    }
  } catch {
    // A malformed packet remains ordinary message text.
  }
  return null;
}

export function userMessageDisplayText(text: string, emptyFallback = '', language = 'zh'): string {
  const { text: visible, attachments } = extractUserMessageDisplay(text, emptyFallback, language);
  const handoff = parseMaterialHandoffMessage(text, language);
  if (handoff) {
    const label = language === 'zh' ? '转发自' : 'Forwarded from';
    const quoted = `${label} ${handoff.sourceTitle}\n${handoff.excerpt}`;
    return handoff.note ? `${handoff.note}\n\n${quoted}` : quoted;
  }
  const decision = parseProposalDecisionPrompt(visible);
  if (decision) return proposalDecisionSummary(decision, language);
  const truncated = truncatedProposalDecision(visible);
  if (truncated) return proposalDecisionSummary({ decision: truncated }, language);
  if (visible.trim()) return visible;
  return attachments.length
    ? `📎 ${attachments.join(language === 'zh' ? '、' : ', ')}`
    : emptyFallback;
}

export function userProposalDecision(text: string) {
  return readProposalDecision(stripUserMessageContext(text));
}

export function conversationDisplayText(
  messages: readonly { role: string; content: string }[],
  language: string
): string {
  return messages
    .map(
      ({ role, content }) =>
        `[${role}] ${role === 'user' ? userMessageDisplayText(content, '', language) : content}`
    )
    .join('\n\n');
}
