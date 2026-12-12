import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  jsonStyleSchema,
  rpeColumnSchema,
  rpeReuseProposalSchema,
  type RsiProposal,
} from '../../shared/rsi';
import type { RsiRpeSignal } from './rpe-evolve';

export const fingerprint = (...args: unknown[]) =>
  createHash('sha256').update(JSON.stringify(args)).digest('hex');
export const experienceScope = (profile: string, workspace: string) =>
  fingerprint('rpe-v1', profile, workspace);
export const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const columnSchema = rpeColumnSchema;
const csvRecipeSchema = z.strictObject({
  schema: digestSchema,
  keys: z.array(columnSchema).min(1).max(4),
  keep: z.enum(['first', 'last']),
});
const formatRecipeSchema = z.strictObject({ schema: digestSchema, style: jsonStyleSchema });
const filterRecipeSchema = z.strictObject({
  schema: digestSchema,
  column: columnSchema,
  operator: z.literal('equals'),
});
export const recipeSchema = z.union([csvRecipeSchema, formatRecipeSchema, filterRecipeSchema]);
type Recipe = z.infer<typeof recipeSchema>;
type Verified = RsiRpeSignal & { scope: string; recipe: Recipe; eventId: string; version: string };
type Query = { scope: string; header: string[]; text: string; approved?: readonly RsiProposal[] };

export function learnRecipe(input: {
  scope: string;
  header: string[];
  operationId: string;
  runId: string;
  keys: unknown;
  keep: unknown;
  version: string;
}): Verified | undefined {
  const { scope, header, operationId, runId, version } = input;
  const result = csvRecipeSchema.safeParse({
    schema: fingerprint(header),
    keys: input.keys,
    keep: input.keep,
  });
  if (
    input.keep !== 'first' ||
    !result.success ||
    !result.data.keys.every((key) => header.includes(key)) ||
    new Set(result.data.keys).size !== result.data.keys.length ||
    new Set(header).size !== header.length
  )
    return;
  return {
    scope,
    version,
    capability: 'tabular.deduplicate',
    eventId: fingerprint(scope, operationId, runId),
    recipe: result.data,
    toolCategory: 'spreadsheet',
    failureKind: null,
    succeeded: true,
    timestamp: new Date().toISOString(),
  };
}

export function learnFormat(input: {
  scope: string;
  schema: string;
  operationId: string;
  runId: string;
  version: string;
  style: unknown;
}): Verified | undefined {
  const recipe = formatRecipeSchema.safeParse({ schema: input.schema, style: input.style });
  if (!recipe.success) return;
  return {
    scope: input.scope,
    version: input.version,
    capability: 'json.normalize',
    eventId: fingerprint(input.scope, input.operationId, input.runId),
    recipe: recipe.data,
    toolCategory: 'file',
    failureKind: null,
    succeeded: true,
    timestamp: new Date().toISOString(),
  };
}

// The verified contract changed even when the new operator cannot be reused.
// Retire the old series for this header without retaining the new predicate.
export function learnFilter(input: {
  scope: string;
  header: string[];
  operationId: string;
  runId: string;
  version: string;
  column: unknown;
  operator: unknown;
}): RsiRpeSignal | undefined {
  const { scope, header, operationId, runId, version, column, operator } = input;
  if (
    !columnSchema.safeParse(column).success ||
    typeof column !== 'string' ||
    !header.includes(column) ||
    new Set(header).size !== header.length ||
    (operator !== 'equals' &&
      operator !== 'not_equals' &&
      operator !== 'in' &&
      operator !== 'not_empty')
  )
    return;
  const schema = fingerprint(header);
  return {
    scope,
    version,
    capability: 'tabular.filter',
    eventId: fingerprint(scope, operationId, runId),
    ...(operator === 'equals'
      ? { recipe: { schema, column, operator } }
      : { filterResetSchema: schema }),
    toolCategory: 'spreadsheet',
    failureKind: null,
    succeeded: true,
    timestamp: new Date().toISOString(),
  };
}

function batches(rows: readonly RsiRpeSignal[]) {
  const seen = new Set<string>();
  const groups = new Map<string, Verified[]>();
  const cutoff = Date.now() - 90 * 86400000;
  for (const row of rows) {
    if (Date.parse(row.timestamp) < cutoff) continue;
    if (
      !row.scope ||
      !row.eventId ||
      seen.has(row.eventId) ||
      (row.capability !== 'tabular.deduplicate' &&
        row.capability !== 'tabular.filter' &&
        row.capability !== 'json.normalize')
    )
      continue;
    seen.add(row.eventId);
    if (row.failureKind === 'verification-failed' && row.version) {
      for (const [key, group] of groups)
        if (
          group[0].scope === row.scope &&
          group[0].capability === row.capability &&
          group[0].version === row.version
        )
          groups.delete(key);
    }
    if (!row.version || !row.succeeded) continue;
    if (row.capability === 'tabular.filter' && row.filterResetSchema) {
      groups.delete(fingerprint(row.scope, row.capability, row.filterResetSchema));
      continue;
    }
    if (!row.recipe) continue;
    if (
      'style' in row.recipe
        ? row.capability !== 'json.normalize'
        : 'column' in row.recipe
          ? row.capability !== 'tabular.filter' || row.recipe.operator !== 'equals'
          : row.capability !== 'tabular.deduplicate' || row.recipe.keep !== 'first'
    )
      continue;
    const key = fingerprint(row.scope, row.capability, row.recipe.schema);
    const group = groups.get(key);
    // A later correction is a barrier, even when the new series has only one example.
    if (row.withdrawn) {
      if (group?.at(-1)?.eventId === row.withdrawn) groups.delete(key);
      continue;
    }
    const event = row as Verified;
    if (
      group &&
      fingerprint(group[0].recipe, group[0].version) === fingerprint(event.recipe, event.version)
    )
      group.push(event);
    else groups.set(key, [event]);
  }
  return groups;
}

function seriesId(first: Verified) {
  return fingerprint(first.scope, first.recipe, first.version, first.eventId);
}

export function activeRecipeIds(rows: readonly RsiRpeSignal[]) {
  return new Set(Array.from(batches(rows).values(), (group) => group.at(-1)!.eventId));
}

export function withdrawExperience(
  rows: readonly RsiRpeSignal[],
  scope: string,
  operationId: string,
  runId: string
) {
  const target = fingerprint(scope, operationId, runId);
  for (const group of batches(rows).values()) {
    const last = group.at(-1)!;
    if (last.eventId === target && last.scope === scope)
      return {
        ...last,
        eventId: fingerprint('withdraw', target),
        withdrawn: target,
        timestamp: new Date().toISOString(),
      };
  }
}

export function requestsReuse(text: string) {
  return /上次|照旧|沿用|以前|之前|上回|同样|惯例|老规矩|as (?:last|before|usual)|same (?:as|rule|style)|previous/iu.test(
    text
  );
}

function overridesHistory(text: string) {
  return /纠正|改用|改按|改成|不再|(?:不要|别|不用|无需|不必|不使用)\s*(?:沿用|用|按|照|复用|采纳|跟|像|上次|上回|之前|以前)|取消|换成|忽略|(?:上次|上回|之前).{0,6}(?:不同|不一样)|instead|forget|ignore|(?:don't|do not|never)\s+(?:use|reuse|follow)/iu.test(
    text
  );
}

function accepted(group: readonly Verified[], approved?: readonly RsiProposal[]) {
  const first = group[0];
  const recipe = first.recipe;
  return approved?.some((p) => {
    if (p.status !== 'accepted' || p.kind !== 'workflow-rule' || !('series' in p.evidence))
      return false;
    const e = p.evidence;
    if (
      e.scope !== first.scope ||
      e.series !== seriesId(first) ||
      p.id !== 'rsi-' + e.series.slice(0, 32) ||
      e.samples !== e.occurrences ||
      e.samples > group.length
    )
      return false;
    if ('column' in recipe)
      return 'column' in e && e.column === recipe.column && e.operator === recipe.operator;
    return 'style' in recipe
      ? 'style' in e && recipe.style === e.style
      : 'keys' in e && recipe.keep === e.keep && fingerprint(recipe.keys) === fingerprint(e.keys);
  });
}

// File names such as filter.csv and runner.csv do not express a choice.
function csvInstruction(text: string) {
  return text.replace(/[^\s`"'“”「」,，。()（）;；:：]+\.(?:csv|json)\b/giu, ' ');
}

export function isFilterRequest(text: string) {
  return /筛选|过滤|筛出|\bfilter(?:ing|ed|s)?\b|(?:仅|只)保留(?:值|.*的行)|\bkeep only rows\b/iu.test(
    csvInstruction(text)
  );
}

function otherTableTask(text: string) {
  return /统计|总数|求和|汇总|检查|查看|解释|分析|总结|排序|合并|提取|格式化|排版|\.json\b|\b(?:count|inspect|describe|explain|analy[sz]e|summari[sz]e|sort|merge|extract|format|normali[sz]e)\b/iu.test(
    text
  );
}

function overridesFilter(text: string) {
  const instruction = csvInstruction(text);
  if (overridesHistory(instruction) || otherTableTask(instruction)) return true;
  if (
    /去重|重复|dedup|改为|改列|换列|另一个|按\s*[a-z_]|(?:筛选|过滤)列\s*(?:为|是|[:：=])|\b(?:filter by|column\s*(?:is|[:=])|different|change|switch)\b/iu.test(
      instruction
    )
  )
    return true;
  return /不等|不为|非空|为空|排除|不含|包含|大于|小于|以上|以下|之一|属于|任一|任意|或者?|并且|匹配|不是|不要筛选|不要过滤|!=|[<>≠≥≤]|not_equals|not_empty|\b(?:not|exclude|except|contains?|matches|between|or|one of|any of|greater|less|empty)\b|\bin\s*[[({]/iu.test(
    instruction.replace(/\bdo not guess\b/giu, '')
  );
}

// Require exactly one current literal. Discard it before checking whether
// the request names a column or asks to reuse history.
function filterInstruction(text: string) {
  const instruction = csvInstruction(text);
  const markerPattern =
    /(?:只|仅)保留(?:值\s*(?:等于|为|是|[:：=])|等于)?|值\s*(?:等于|为|是|[:：=])|等于|==?|\b(?:equal to|equals?|value(?: is| of)?(?!\s*(?:equals?|=))|for(?=\s+["'`“])|keep only(?! rows))\b/iu;
  const marker = markerPattern.exec(instruction);
  if (!marker) return;
  const rest = instruction.slice(marker.index + marker[0].length).trimStart();
  if (
    /^(?:的|值|上次|上一次|上回|之前|以前|同样|原来|旧|照旧|沿用|未知|待定|符合|满足|\b(?:same|last|previous|unknown|the|as|rows?|value|it|to|from|in|and|is|of|used|given|specified)\b)/iu.test(
      rest
    )
  )
    return;
  const literal =
    /^(?:"[^"\r\n]+"|'[^'\r\n]+'|`[^`\r\n]+`|“[^”\r\n]+”|「[^」\r\n]+」|[\p{L}\p{N}_+-][\p{L}\p{N}_.+-]*?)(?=$|[\s,，。.;；、]|的行|的记录)/u.exec(
      rest
    );
  if (!literal) return;
  const suffix = rest.slice(literal[0].length).trimStart();
  if (
    markerPattern.test(suffix) ||
    /^(?:、|和|与|及|\band\s+(?!save|write|export)|[,，]\s*(?:["'`“「]|(?!save\b|write\b|export\b|ask\b)[a-z0-9_-]))/iu.test(
      suffix
    )
  )
    return;
  return instruction.slice(0, marker.index) + ' ' + suffix;
}

export function recallFilter(rows: readonly RsiRpeSignal[], query: Query) {
  const { scope, text, header, approved } = query;
  if (!isFilterRequest(text) || overridesFilter(text)) return;
  const instruction = filterInstruction(text);
  if (
    !instruction ||
    header.some((name) =>
      new RegExp('(?<![a-z0-9_])' + name.replaceAll('.', '\\.') + '(?![a-z0-9_])', 'iu').test(
        instruction
      )
    )
  )
    return;
  const group = batches(rows).get(fingerprint(scope, 'tabular.filter', fingerprint(header)));
  const requested = requestsReuse(instruction);
  if (!group || (!requested && !accepted(group, approved))) return;
  const row = group.at(-1)!;
  if ('column' in row.recipe && header.includes(row.recipe.column))
    return { ...row, recipe: row.recipe, requested };
}

export function recallRecipe(rows: readonly RsiRpeSignal[], query: Query) {
  const groups = batches(rows);
  const schema = fingerprint(query.header);
  const group = groups.get(fingerprint(query.scope, 'tabular.deduplicate', schema));
  if (
    !group ||
    isFilterRequest(query.text) ||
    otherTableTask(csvInstruction(query.text)) ||
    (!/去重|dedup|重复/iu.test(query.text) &&
      groups.has(fingerprint(query.scope, 'tabular.filter', schema))) ||
    overridesHistory(query.text) ||
    /保留(?:每组)?(?:最)?(?:后|末)|keep (?:the )?last|去重(?:列|键)(?:为|是|改)|去重依据|dedup(?:licate)? (?:on|by)/iu.test(
      query.text
    )
  )
    return;
  // Explicit columns take precedence; a list of all available headers is not a choice.
  const instruction = query.text.split(/列名(?:为|是)|columns? (?:are|include)/iu)[0];
  if (
    query.header.some((key) =>
      new RegExp(
        '(?:按|依据|使用|by|using)\\s*[`“"\\x27]?' +
          key.replaceAll('.', '\\.') +
          '(?![\\p{L}\\p{N}_])',
        'iu'
      ).test(instruction)
    )
  )
    return;
  if (
    !requestsReuse(query.text) &&
    !(accepted(group, query.approved) && /去重|dedup/iu.test(query.text))
  )
    return;
  const row = group.at(-1)!;
  if ('keys' in row.recipe) return { ...row, recipe: row.recipe };
}

function overridesFormat(text: string) {
  if (
    isFilterRequest(text) ||
    overridesHistory(text) ||
    /压缩|单行|紧凑|缩进|多行|美化|易读|可读|pretty|minif(?:y|ied)|indent|compact|single.line|readable/iu.test(
      text
    )
  )
    return true;
  if (
    /补丁|修改|改写|更新|解释|解读|检查|总结|提取|删除|比较|合并|patch|explain|inspect|merge|summari[sz]e|extract|replace/iu.test(
      text
    )
  )
    return true;
  return false;
}

// Narrow the tool surface only when the user explicitly asks to clarify a
// missing past choice. Regular requests and subsequent answers stay usable.
export function missingReuseChoice(text: string, shared = false) {
  if (
    !requestsReuse(text) ||
    (!shared &&
      !/先问|先询问|先向我确认|不要猜|别猜|ask (?:me )?first|do not guess|don't guess/iu.test(text))
  )
    return;
  const json = /\.json\b|json\.normalize/iu.test(text);
  const csv = /\.csv\b|tabular\.(?:deduplicate|filter)/iu.test(text);
  if (json === csv || overridesHistory(text)) return;
  if (isFilterRequest(text))
    return csv && !overridesFilter(text) ? ('filter-column' as const) : undefined;
  if (
    json &&
    (shared || /格式|排版|json\.normalize|format|normali[sz]e/iu.test(text)) &&
    !overridesFormat(text)
  )
    return 'json-style' as const;
  if (
    csv &&
    (shared
      ? /去重|dedup/iu.test(text) && !otherTableTask(csvInstruction(text))
      : /去重(?:列|键)|dedup(?:lication)? keys?/iu.test(text)) &&
    !/去重(?:列|键)(?:为|是|改)|按\s*[a-z_]|dedup(?:licate)? (?:on|by)/iu.test(text)
  )
    return 'csv-keys' as const;
}

export function recallFormat(
  rows: readonly RsiRpeSignal[],
  query: Omit<Query, 'header'> & { schema: string }
) {
  const { scope, text, schema, approved } = query;
  if (overridesFormat(text)) return;
  const group = batches(rows).get(fingerprint(scope, 'json.normalize', schema));
  if (
    !group ||
    !(
      requestsReuse(text) ||
      (accepted(group, approved) && /格式化|排版|json\.normalize|format|normali[sz]e/iu.test(text))
    )
  )
    return;
  const row = group.at(-1)!;
  if ('style' in row.recipe) return { ...row, recipe: row.recipe };
}

export function synthesizeReuse(
  rows: readonly RsiRpeSignal[]
): z.infer<typeof rpeReuseProposalSchema>[] {
  const proposals: z.infer<typeof rpeReuseProposalSchema>[] = [];
  for (const group of batches(rows).values()) {
    if (group.length < 3) continue;
    const { scope, recipe } = group[0];
    const series = seriesId(group[0]);
    proposals.push(
      rpeReuseProposalSchema.parse({
        id: 'rsi-' + series.slice(0, 32),
        kind: 'workflow-rule',
        status: 'pending',
        verifierGate: 'workflow-review',
        rationale:
          'style' in recipe
            ? 'Suggest the verified JSON formatting style for matching structures in this workspace. Each delivery still requires confirmation.'
            : 'column' in recipe
              ? 'Suggest the verified CSV filter column for exact matches in this workspace. Each request needs its own value and confirmation.'
              : 'Suggest the verified CSV deduplication rule for matching tables in this workspace. Each delivery still requires confirmation.',
        evidence: {
          series,
          scope,
          ...('style' in recipe
            ? { style: recipe.style }
            : 'column' in recipe
              ? { column: recipe.column, operator: recipe.operator }
              : { keys: recipe.keys, keep: recipe.keep }),
          samples: group.length,
          occurrences: group.length,
        },
      })
    );
  }
  return proposals;
}
