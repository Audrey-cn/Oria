// Whole-turn matching only. Never derive permissions from a quoted filename in
// attached material, workflow hints or a model-generated paraphrase.
const file = String.raw`([\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,119}\.json)`;
const preview = new RegExp(
  String.raw`^(?:(?:请|请帮我|帮我)?\s*(?:只读预览|只预览|只读查看|预览|看看|看下|看一下|查看|只看|只查看|总结|概括)(?:一下)?\s*|(?:please\s+)?(?:preview|summarize|show me|read)\s+)${file}(?:\s*[,，]\s*(?:先别改|不要修改(?:文件|原件)?|只读|不要写入|不要改动|不要修改任何文件|read only|do not edit)|\s+(?:only|without editing it))?[。.!！]?$`,
  'iu'
);
const copy = new RegExp(
  String.raw`^(?:请帮我|请|帮我)?\s*(?:把|将)?\s*${file}\s*(格式化|压缩)(?:一下)?(?:后)?\s*[,，]?\s*(?:另存为|另存成|成|保存为|生成副本|输出到|另存到)\s*${file}(?:[,，]\s*保留原件)?[。.!！]?$`,
  'u'
);
const english = new RegExp(
  String.raw`^(?:please )?(format|minify) ${file} (?:as|to|into|and save as) ${file}(?:,\s*keep the original)?[.!]?$`,
  'iu'
);
export type NaturalIntent =
  | { kind: 'read'; source: string }
  | { kind: 'copy'; source: string; target: string; style: 'pretty' | 'minify' }
  | { kind: 'clarify' };

// Questions only offer an editable draft. Never submit or select a file implicitly.
const question = new RegExp(
  String.raw`^(?:(?:can|could|would) you (?:please )?(?:preview|summarize|read) |(?:请问)?(?:能|可以)(?:帮我)?(?:预览|看看|查看|看下)\s*)${file}\s*(?:吗)?[?？]?$`,
  'iu'
);
export function previewDraft(text: string): string | null {
  const name = question.exec(text.trim())?.[1];
  return name?.endsWith('.json') ? name : null;
}

const missingOutput = new RegExp(
  String.raw`^(?:(?:请帮我|请|帮我)?(?:把|将)?\s*${file}\s*(?:格式化|压缩)(?:一下)?|(?:please )?(?:format|minify) ${file})[。.!！]?$`,
  'iu'
);
export function clarificationHint(text: string, zh: boolean): string {
  if (previewDraft(text))
    return zh
      ? '尚未发送。要只读查看这个文件吗？填入后请核对再发送。'
      : 'Not sent. Preview this file? Review the draft before sending.';
  const request = missingOutput.exec(text.trim());
  if (request)
    return zh
      ? '尚未发送。请在原句末尾补充「另存为 新文件名.json」，保留原件。'
      : 'Not sent. Add “as new-name.json” to keep the original.';
  return zh
    ? '尚未发送。请写明单个项目文件和操作，例如「预览 a.json」或「把 a.json 格式化另存为 b.json」。'
    : 'Not sent. Try “preview a.json” or “format a.json as b.json”.';
}

export function hasExplicitRpeScope(text: string): boolean {
  return /^\[rpe\]/i.test(text.trimStart());
}

export function isScopedRpeTurn(text: string): boolean {
  return hasExplicitRpeScope(text) || naturalIntent(text) !== null;
}

// A bare reference can describe one explicitly picked document. Never infer
// a project operation from an attachment label or downgrade a named request.
const documentReference =
  /^(?:请帮我|请|帮我)?(?:看看|看下|看一下|预览|只看|查看)这(?:个|份)文件[。！!？?]?$/u;
export function isAttachedDocumentRead(text: string, names: readonly string[]) {
  return (
    names.length === 1 &&
    /\.(?:pdf|docx|txt|md|csv|rtf|xlsx|pptx)$/iu.test(names[0]) &&
    documentReference.test(text.trim())
  );
}

export function naturalIntent(text: string): NaturalIntent | null {
  const value = text.trim();
  if (hasExplicitRpeScope(value)) return null;
  const read = preview.exec(value);
  if (read && read[1].endsWith('.json')) return { kind: 'read', source: read[1] };
  const zh = copy.exec(value),
    en = english.exec(value);
  if (zh || en) {
    const source = zh?.[1] ?? en![2],
      target = (zh ?? en)![3];
    if (
      /^(?:请|麻烦)?(?:先)?(?:不要|不必|不用|不能|不可|不许|禁止|别|勿|不准|只读|只看)/u.test(
        source
      ) ||
      source.toLowerCase() === target.toLowerCase() ||
      !source.endsWith('.json') ||
      !target.endsWith('.json')
    )
      return { kind: 'clarify' };
    return {
      kind: 'copy',
      source,
      target,
      style: zh?.[2] === '压缩' || en?.[1].toLowerCase() === 'minify' ? 'minify' : 'pretty',
    };
  }
  if (
    question.test(value) ||
    documentReference.test(value) ||
    (/\.json\b/i.test(value) &&
      (/^(?:(?:can|could|would) you (?:please )?(?:preview|read|summarize|format|minify)|(?:please )?(?:format|minify))\s+\S+\.json\b(?!\s+as before\b)/iu.test(
        value
      ) ||
        /^(?:请问|能否|可以|能|请|帮我|先|别|不要|勿|只读|麻烦|把|将){0,4}(?:查看|看看|看下|看一下|预览|总结|概括|\s*[^\s，,。]+\.json\s*(?:压缩|格式化))/iu.test(
          value
        )))
  )
    return { kind: 'clarify' };
  if (
    (/\.json\b/i.test(value) &&
      /(?:只读|只看|不(?:要|用)改|别改|不要修改|仅预览|read.only|do not (?:edit|write)|另存为|另存成|压缩成|格式化成|保存为|另存到|输出到|生成副本|不要写入|不要改动)/iu.test(
        value
      )) ||
    (/\.json\b/i.test(value) &&
      /^(?:(?:please\s+)?(?:(?:format|minify)(?=.*\.json\b.*\.json\b)|preview|summarize|show me|read(?=\s+\S+\.json\b))\s+|(?:请帮我|请|帮我)?\s*(?:只读预览|只预览|预览|看看|看下|看一下|查看|只看|只查看|总结|概括))/iu.test(
        value
      )) ||
    /^(?:请|请帮我|帮我)?(?:看看|预览|只看|查看)这(?:个|份)文件[，,]?\s*(?:先别改|不要修改|只读)[。！!]?$/u.test(
      value
    )
  )
    return { kind: 'clarify' };
  return null;
}
