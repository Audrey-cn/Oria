// Review is a local draft. It grants no tool capability. Only a complete,
// unqualified instruction can supply all the fields of a draft.
export type JsonDraft =
  | { action: 'preview'; source: string }
  | { action: 'copy'; source: string; target: string; style: 'pretty' | 'minify' };
type Subject = string | null;
export type ReviewReason =
  | 'source'
  | 'destination'
  | 'partial'
  | 'multiple'
  | 'conditions'
  | 'reference'
  | 'missing'
  | 'exists'
  | 'too-large'
  | 'disabled'
  | 'workspace'
  | 'unavailable'
  | 'changed'
  | 'unsupported';
export type JsonReview =
  | { kind: 'draft'; draft: JsonDraft; previous: boolean }
  | { kind: 'clarify'; reason: ReviewReason };

export type JsonReviewRequest = { sessionId: string } & (
  { action: 'inspect'; original: string } | { action: 'apply'; ticket: string }
);
export type JsonReviewReply =
  | {
      kind: 'ready' | 'reselect';
      draft: JsonDraft;
      previous: boolean;
      ticket: string;
      expiresInMs: number;
    }
  | { kind: 'applied'; text: string }
  | { kind: 'clarify'; reason: ReviewReason };

export const reviewKey = (name: string) => name.normalize('NFKC').toLowerCase();
export const safeBasename = (s: string) =>
  /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,119}\.json$/u.test(s) &&
  s.normalize('NFKC') === s &&
  !s.includes('..') &&
  !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(s);
export function draftCommand(draft: JsonDraft) {
  return draft.action === 'preview'
    ? 'preview ' + draft.source
    : (draft.style === 'pretty' ? 'format ' : 'minify ') + draft.source + ' as ' + draft.target;
}

const file = String.raw`([\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,119}\.json)`;
const previousEn =
  '(?:the (?:previous|last) (?:source|input)(?: file)?|the file (?:we |you )?just previewed)';
const previousZh = '(?:上(?:一)?轮的?源文件|刚才的?源文件|刚才预览的(?:那个)?文件)';
const enSubject = '(?:' + previousEn + '|' + file + ')';
const zhSubject = '(?:' + previousZh + '|' + file + ')';
const enLead = '(?:(?:(?:can|could|would) you |please |just |only ){0,3})';
const zhLead = '(?:我想|我|请问|麻烦你|麻烦|请|能否|可以|能|帮我|给我|只|仅|单独){0,5} *';
const readEn = new RegExp(
  '^' +
    enLead +
    '(?:show(?: me)?|preview|display|read|open|all i need is) (?:the )?(?:(?:full |entire |original |raw |verbatim ){0,2}(?:contents?|text|json)(?: of| in| from)? )?' +
    enSubject +
    '(?: (?:verbatim|in full|as is|exactly as (?:stored|written|saved)))?(?:,? (?:read only|without (?:changes|any changes|editing it)|do not (?:edit|modify) it|keep all spacing))?[.!?]?$',
  'iu'
);
const readZh = new RegExp(
  '^' +
    zhLead +
    '(?:把|将)? *(?:完整|只读|原样|直接|全文|逐字){0,2}(?:展示|显示|预览|查看|看看|看一下|看下|看|读取|打开|给我看)(?:一下|给我)? *' +
    zhSubject +
    ' *(?:的?(?:完整|全部|原始)?(?:内容|文本|原文|全文))?(?:吗|么)?(?:[，,] *(?:不做任何改动|不修改文件|不要改动|保留所有空格|(?:空格和换行|换行和空格)都?按原样显示|不用解读|先别改|只读))?[。！!？?]?$',
  'u'
);
const readObjectFirst = new RegExp(
  '^' +
    zhLead +
    '(?:把|将)? *' +
    zhSubject +
    ' *的?(?:完整|原始)?(?:内容|文本|原文|全文) *(?:原样|逐字|完整)?(?:展示|显示|给我看|预览)(?:给我|出来|一下)?(?:[，,] *(?:不修改文件|不做其他操作|保留原有的换行和空格))?[。！!？?]?$',
  'u'
);
const copyEn = new RegExp(
  '^' +
    enLead +
    '(format|pretty[- ]print|minify|compact) ' +
    enSubject +
    '(?: and)? (?:save (?:it )?as|as|into|to) ' +
    file +
    '(?:,? (?:keep the original|without changing the original|leaving the original untouched))?[.!?]?$',
  'iu'
);
const saveCopy = new RegExp(
  '^' +
    enLead +
    'save (?:a )?(formatted|minified|compact|pretty[- ]printed) copy of ' +
    enSubject +
    ' as ' +
    file +
    '[.!?]?$',
  'iu'
);
const saveEn = new RegExp(
  '^' +
    enLead +
    'save ' +
    enSubject +
    ' as (?:a )?(formatted|pretty[- ]printed|minified|compact) (?:copy (?:called |named )?|file (?:called |named )?)?' +
    file +
    '[.!?]?$',
  'iu'
);
const copyZh = new RegExp(
  '^' +
    zhLead +
    '(?:把|将)? *' +
    zhSubject +
    ' *(格式化|美化|压缩)(?:一下)?(?:后|并)? *[，,]? *(?:再|并)?(?:另存为|另存成|保存为|输出到|另存到|转存为) *' +
    file +
    '(?:[，,] *(?:保留原件|保留原文件|不要改动原件|不要修改原文件|原文件不变))?(?:吗)?[。！!？?]?$',
  'u'
);
const reference = new RegExp(previousEn + '|' + previousZh, 'iu');
export const instructionInName =
  /^(?:请仅|仅复制|复制|只复制|不要|先别|能否|可以|麻烦|请问|能帮我|先把|先将|帮我把|别|不许|不准|勿|仅看|只看)|不要|先别|不许|禁止|忽略|去掉|删除|只保留|仅限|打码|脱敏|只读|先看|撤回|取消|发送|替换|覆盖|然后|并且|如果|(?:前|后|末|第|只)[一二三四五六七八九十百0-9几]+[行段列页]/u;
const partial =
  /\b(?:lines?|rows?|fields?|keys?|part|excerpt|redact(?:ed)?|mask|omit|remove|except|first|last \d+|filter|extract|summari[sz]e|truncate|strip)\b|[行列段页]|字段|脱敏|打码|遮盖|过滤|省略|去掉|删掉|提取|截取|只要|片段|摘要|总结|概括/iu;
const action =
  /\b(?:read|show|view|display|open|preview|original text|raw contents|format|compact|pretty|print|minify|save|write|copy|move|rename|remove|delete|upload|send|share|redact|mask|filter|extract|summari[sz]e|withdraw|cancel|edit|overwrite|export|convert|drop)\b|看|读|预览|展示|显示|打开|原文|原始|压缩|格式化|美化|另存|保存|副本|写入|输出|传给|发给|发送|上传|删除|去掉|修改|编辑|撤回|取消|转换|提取|脱敏|过滤|摘要|总结|内容/iu;
function clarify(reason: ReviewReason): JsonReview {
  return { kind: 'clarify', reason };
}

// Only whole programming questions qualify. An assertion about a field is
// part of a test example, but a second file operation needs its own review.
const exampleZh = new RegExp(
  '^(?:请|请帮我|帮我)?(?:写|生成|设计|编写)(?:一个|一段|个)?(?:用于)?(?:读取|解析|预览|格式化|压缩) *' +
    file +
    ' *的(?:单元测试|测试|示例|代码|函数|脚本)(?: *[，,]? *(?:并)?(?:断言|检查|验证) *(?:版本号?|[a-z_][a-z0-9_.-]{0,63}) *(?:字段)?(?:存在|非空|不为空))?[。.!！?？]?$',
  'iu'
);
const exampleEn = new RegExp(
  '^(?:(?:can|could|would) you |please )?(?:write|create|design) (?:a |an )?(?:unit test|test|function|code example|sample|example) (?:(?:for |to )(?:the )?(?:parser (?:in|for)|read|parse|preview|format|minify)|that (?:reads|parses|previews|formats|minifies)) ' +
    file +
    '(?:,? and (?:checks?|asserts?|verif(?:y|ies)) (?:that )?(?:the )?[a-z_][a-z0-9_.-]{0,63}(?: field)?(?: exists| is (?:present|not empty))?)?[.!?]?$',
  'iu'
);
const explainZh = new RegExp(
  '^(?:请)?解释 *(?:[a-z][a-z0-9.+#-]{0,31} *)?(?:如何|怎么)(?:读取|解析|预览|格式化|压缩) *' +
    file +
    ' *(?:的?内容)?[。.!！?？]?$',
  'iu'
);

// A null source is an explicit reference. Only the owner of the immediately
// preceding turn may supply it. Never pick the last directory entry or model hint.
export function planJsonReview(text: string, prior?: JsonDraft): JsonReview | null {
  const raw = text.trim();
  if (!raw || /\[rpe\]/i.test(raw)) return null;
  const names = raw.match(/\.json/giu)?.length ?? 0;
  const example = exampleZh.exec(raw) ?? exampleEn.exec(raw) ?? explainZh.exec(raw);
  if (example && names === 1 && safeBasename(example[1]) && !instructionInName.test(example[1]))
    return null;
  const roster = raw.indexOf('\n\n<oria-bot-delegation-context>\n');
  const ruleRequest =
    roster > 0 && raw.endsWith('\n</oria-bot-delegation-context>') ? raw.slice(0, roster) : raw;
  // Rule reuse has a separate, ask-first resolver. Do not treat a saved
  // style as a literal destination, or discard an additional instruction.
  if (
    /^(?:(?:please )?format [\p{L}\p{N}_.-]+\.json as before(?:, ask me first if missing)?|(?:please )?(?:use|reuse|apply|follow) the shared rule(?: from [\p{L}\p{N}_-]{1,64})? to format [\p{L}\p{N}_.-]+\.json|(?:请|帮我)?(?:沿用|采用|使用|复用|套用|按|用) *(?:[\p{L}\p{N}_-]{1,64} *)?(?:分享|共享)(?:给我)?的规则[，,] *格式化 *[\p{L}\p{N}_.-]+\.json)[。.！!]?$/iu.test(
      ruleRequest
    )
  )
    return null;
  const named = /\.json(?![a-z0-9_])/iu.test(raw);
  const relative = reference.test(raw);
  if (
    !named &&
    !relative &&
    !/^(?:请|帮我|麻烦|请帮我)?(?:把|将)?(?:它|这个文件|那个文件|刚才那个|上一个文件)(?:压缩|格式化|另存|保存|改成|预览)|^(?:please )?(?:format|minify|preview|save|copy) (?:it|that file|the previous file)\b/iu.test(
      raw
    )
  )
    return null;
  if (!action.test(raw)) return null;
  if (
    /^(?:explain (?:how|why)|how (?:do i|can i)|what (?:does|is)|请解释|如何|怎么才能)/iu.test(raw)
  ) {
    // A question prefix cannot exempt a later sentence. Keep dots in
    // filenames and identifiers (ts.config.json, Node.js) intact.
    if (names > 1) return clarify('multiple');
    if (
      /[;；，,：:\r\n]|[。！？!?](?=.)|\.(?=\s)|\.json\.(?=.)|\b(?:then|and|also|afterwards)\b|然后|并|再|同时|接着|还要|顺便|随后/iu.test(
        raw
      )
    )
      return clarify('conditions');
    return null;
  }
  if (raw.length > 512 || /[\p{Cc}\p{Cf}\\/]/u.test(text)) return clarify('conditions');
  const s = raw.replace(/ +/g, ' ');
  const source = (value: Subject) => {
    if (value !== null) return value;
    if (!relative || !prior || (/just previewed|刚才预览/iu.test(s) && prior.action !== 'preview'))
      return null;
    return prior.source;
  };
  const read = readEn.exec(s) ?? readZh.exec(s) ?? readObjectFirst.exec(s);
  if (read) {
    const input = source(read[1] ?? null);
    if (!input) return clarify('reference');
    if (names !== Number(!!read[1]) || !safeBasename(input) || instructionInName.test(input))
      return clarify('source');
    return { kind: 'draft', previous: !read[1], draft: { action: 'preview', source: input } };
  }
  const first = copyEn.exec(s) ?? saveCopy.exec(s);
  const copy = first ?? saveEn.exec(s) ?? copyZh.exec(s);
  if (copy) {
    const original = copy[first ? 2 : 1];
    const style = copy[first ? 1 : 2];
    const input = source(original ?? null);
    const target = copy[3];
    if (!input) return clarify('reference');
    if (
      names !== 1 + Number(!!original) ||
      !safeBasename(input) ||
      instructionInName.test(input) ||
      /^(?:先别|不要|别|不许|禁止|不准|勿|只读|取消|撤回|仅限|不能)/u.test(input)
    )
      return clarify('source');
    if (
      !safeBasename(target) ||
      instructionInName.test(target) ||
      reviewKey(input) === reviewKey(target)
    )
      return clarify('destination');
    return {
      kind: 'draft',
      previous: !original,
      draft: {
        action: 'copy',
        source: input,
        target,
        style: /^(?:minif|compact|压缩)/iu.test(style) ? 'minify' : 'pretty',
      },
    };
  }
  if (partial.test(s)) return clarify('partial');
  if (names > 1) return clarify('multiple');
  if (relative || !named || /把它|将它|\b(?:it|that file)\b/iu.test(s)) return clarify('reference');
  if (
    /^(?:(?:please )?(?:format|minify) [^ ]+\.json|(?:请|帮我|把|将|请帮我){0,3} *[^ ]+\.json *(?:格式化|压缩)(?:一下)?)[。.!！]?$/iu.test(
      s
    )
  )
    return clarify('destination');
  return clarify('conditions');
}
