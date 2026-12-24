import {
  instructionInName,
  planJsonReview,
  safeBasename,
  type JsonDraft,
  type JsonReview,
} from './rpe-json-review';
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
export function withdrawalRequest(text: string) {
  return /^(?:(?:请|帮我|请帮我)?(?:撤回|取消|收回|撤销)(?:刚才|上一条|上一个|之前|这个|那个|刚刚)?的?(?:授权|审批|提案|工作流|确认)|(?:please )?(?:withdraw|cancel|revoke) (?:the |my )?(?:last |previous |this )?(?:proposal|workflow|approval|authorization))[。.!！]?$/iu.test(
    text.trim()
  );
}
export function clarificationHint(text: string, zh: boolean): string {
  const plan = planJsonReview(text);
  if (plan?.kind === 'clarify' && plan.reason === 'partial')
    return zh
      ? '尚未发送。暂不支持局部读取或脱敏。请保留限制，不要改为整份预览。'
      : 'Not sent. Partial reads and redaction are unavailable. Keep your limits in place.';
  if (plan?.kind === 'clarify' && plan.reason === 'multiple')
    return zh
      ? '尚未发送。请分开处理，先选一个源文件和一个操作。'
      : 'Not sent. Choose one source and one operation at a time.';
  if (plan?.kind === 'clarify' && plan.reason === 'conditions')
    return zh
      ? '尚未发送。请拆分步骤，分别确认条件和操作。'
      : 'Not sent. Separate the steps and confirm each condition.';
  if (plan?.kind === 'draft' || (plan?.kind === 'clarify' && plan.reason === 'reference'))
    return zh ? '尚未发送。请核对源文件和操作。' : 'Not sent. Check the source and operation.';
  if (plan?.kind === 'clarify' && plan.reason === 'destination')
    return zh
      ? '尚未发送。请指定不同的新文件名，保留原件。'
      : 'Not sent. Specify a different new filename to keep the original.';
  return zh
    ? '尚未发送。请确认单个文件和完整操作，保留范围、脱敏等限制。'
    : 'Not sent. Specify one file and operation. Keep any limits or redactions.';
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

function directIntent(text: string): NaturalIntent | null {
  const value = text.trim();
  if (hasExplicitRpeScope(value)) return null;
  const read = preview.exec(value);
  if (read && read[1].endsWith('.json')) {
    if (!safeBasename(read[1]) || instructionInName.test(read[1])) return { kind: 'clarify' };
    return { kind: 'read', source: read[1] };
  }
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
      !safeBasename(source) ||
      !safeBasename(target) ||
      instructionInName.test(source) ||
      instructionInName.test(target)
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

// A structured interpretation may withhold a direct command. It never
// upgrades an unrecognized request to a dispatchable command.
export function asDraft(intent: NaturalIntent | null): JsonDraft | null {
  if (!intent || intent.kind === 'clarify') return null;
  return intent.kind === 'read'
    ? { action: 'preview', source: intent.source }
    : { action: 'copy', source: intent.source, target: intent.target, style: intent.style };
}
export function resolveJsonTurn(
  text: string,
  prior?: JsonDraft
): { intent: NaturalIntent | null; plan: JsonReview | null } {
  if (withdrawalRequest(text)) return { intent: { kind: 'clarify' }, plan: null };
  const direct = directIntent(text);
  const plan = planJsonReview(text, prior);
  const draft = asDraft(direct);
  if (draft) {
    if (
      plan?.kind === 'draft' &&
      (draft.source !== plan.draft.source ||
        draft.action !== plan.draft.action ||
        (draft.action === 'copy' &&
          plan.draft.action === 'copy' &&
          (draft.target !== plan.draft.target || draft.style !== plan.draft.style)))
    )
      return { intent: { kind: 'clarify' }, plan };
    if (
      /^(?:我想|请问|帮忙|麻烦|如果|然后|先把|请先|先将|请仅|请不要|能不能|可以|能否|请把|把它|想要|仅复制|先删除)/u.test(
        draft.source
      )
    )
      return { intent: { kind: 'clarify' }, plan: { kind: 'clarify', reason: 'source' } };
    return { intent: direct, plan: { kind: 'draft', previous: false, draft } };
  }
  return { intent: direct ?? (plan ? { kind: 'clarify' } : null), plan };
}
export function naturalIntent(text: string) {
  return resolveJsonTurn(text).intent;
}
