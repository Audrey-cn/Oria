// Match fences before inspecting their contents. A longer fence may contain
// shorter fences, and a truncated preview may end before the closing fence.
const fence =
  /^ {0,3}(?<fence>(?<marker>`|~)\k<marker>{2,})(?!\k<marker>)(?<info>[^\r\n]*)(?:\r?\n[\s\S]*?(?:^ {0,3}\k<fence>\k<marker>*[ \t]*(?=\r?$)|(?![\s\S]))|(?![\s\S]))/m;
const internalXml =
  /(?<lineStart>^[ \t]*)?<(?<tag>think|thinking|reasoning|reasoning_scratchpad|tool_call|tool_response)(?:[ \t]+[^>\r\n]*)?>[\s\S]*?<\/\k<tag>[ \t]*>(?<lineEnd>[ \t]*(?:\r?\n|(?![\s\S])))?/m;
const controlLine =
  /^[ \t]*(?:MEDIA:[ \t]*\S[^\r\n]*|ORIA_GROUP_PROGRESS[ \t]+\{[^\r\n]*\}|NO_REPLY|\[SILENT\])[ \t]*(?:\r?\n|(?![\s\S]))/m;
const previewDirective = /(?<preview>(?<!\\)::preview\{(?:"[^"\r\n]*"|'[^'\r\n]*'|[^}"'\r\n])*\})/;
const displayTokens = new RegExp(
  [fence, internalXml, controlLine, previewDirective].map((pattern) => pattern.source).join('|'),
  'gim'
);
const cardLanguage =
  /^(?:oria|newcc)-(bot-draft|group-draft|takeover-request|proposal|hygiene-plan)$/i;

export function assistantMessageDisplayText(
  text: string,
  options?: { language?: 'zh' | 'en'; compactCards?: boolean }
): string {
  const zh = options?.language !== 'en';
  const card = zh ? '[交互卡片]' : '[Interactive card]';
  const proposal = zh ? '[方案卡片]' : '[Proposal]';
  const visible = text.replace(displayTokens, (token, ...matches) => {
    const { info, tag, lineStart, lineEnd, preview } = matches.at(-1);
    if (info !== undefined) {
      const kind = options?.compactCards && cardLanguage.exec(info.trim())?.[1];
      return kind ? (kind.toLowerCase() === 'proposal' ? proposal : card) : token;
    }
    if (preview) return options?.compactCards ? card : token;
    if (tag && (lineStart === undefined || lineEnd === undefined))
      return (lineStart ?? '') + (lineEnd ?? '');
    return '';
  });
  return visible === text ? text : visible.replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, '');
}
