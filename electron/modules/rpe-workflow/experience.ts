import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  columnSchema,
  digestSchema,
  fingerprint,
  isFilterRequest,
  learnFilter,
  learnRecipe,
  learnFormat,
  recallFilter,
  recallFormat,
  recallRecipe,
  requestsReuse,
} from '../rsi/rpe-experience';
import type { RsiRpeSignal } from '../rsi/rpe-evolve';
import type { RpeHostCapabilities } from './types';
type Data = Record<string, unknown>;
function obj(x: unknown): Data {
  return x && typeof x === 'object' && !Array.isArray(x) ? (x as Data) : {};
}
const hash = (v: unknown) => digestSchema.safeParse(v).data;
const id = (v: unknown) =>
  typeof v === 'string' && /^[a-zA-Z0-9._/-]{1,96}$/.test(v) ? v : undefined;

export function readinessFrom(payload: Data) {
  if (!Array.isArray(payload.contracts) || !payload.contract_readiness) return;
  const entries: NonNullable<RpeHostCapabilities['contractReadiness']> = Object.create(null);
  for (const name of payload.contracts) {
    if (!id(name) || typeof name !== 'string' || name === '__proto__') continue;
    const { status, reason } = obj(obj(payload.contract_readiness)[name]);
    entries[name] = {
      status: status === 'ready' || status === 'unsupported' ? status : 'unavailable',
      ...(id(reason) ? { reason: id(reason) } : {}),
    };
  }
  return entries;
}

function execution(artifact: Data) {
  const actual = obj(artifact.actual_executor);
  if (
    !hash(artifact.plan_sha256) ||
    actual.plan_sha256 !== artifact.plan_sha256 ||
    !id(actual.executor_id) ||
    !['builtin', 'candidate', 'recipe'].includes(String(actual.kind)) ||
    !hash(actual.code_sha256)
  )
    return;
  const version =
    actual.kind === 'candidate' ? id(actual.candidate_version_id) : id(actual.recipe_version_id);
  if (actual.kind !== 'builtin' && !version) return;
  return {
    name: id(actual.executor_id),
    kind: actual.kind,
    version,
    code: hash(actual.code_sha256)!,
    digest: fingerprint(
      actual.kind,
      actual.executor_id,
      actual.code_sha256,
      version,
      hash(actual.recipe_content_sha256),
      hash(actual.script_sha256)
    ),
  };
}
export function executorSummary(value: unknown) {
  const actual = execution(obj(value));
  if (!actual) return '执行器未知';
  return [actual.kind, actual.name, actual.version, actual.code.slice(0, 12)]
    .filter(Boolean)
    .join(' · ');
}

// Only read the single named source, never walk the workspace or follow links.
async function readSource(root: string, file: string, kind: 'csv' | 'json', expected?: string) {
  const resolved = path.resolve(root, file);
  if (
    path.dirname(resolved) !== root ||
    path.extname(resolved).toLowerCase() !== '.' + kind ||
    file.split(/[\\/]/u).includes('..')
  )
    return;
  const entry = await lstat(resolved);
  if (!entry.isFile() || entry.nlink !== 1 || (await realpath(resolved)) !== resolved) return;
  const handle = await open(
    resolved,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  );
  try {
    const meta = await handle.stat();
    if (
      !meta.isFile() ||
      meta.nlink !== 1 ||
      meta.ino !== entry.ino ||
      meta.dev !== entry.dev ||
      meta.size > (kind === 'json' ? 1 : 16) * 1024 * 1024
    )
      return;
    const bytes = Buffer.alloc(kind === 'csv' && !expected ? Math.min(meta.size, 8192) : meta.size);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    const after = await handle.stat();
    if (
      bytesRead !== bytes.length ||
      after.size !== meta.size ||
      after.ctimeMs !== meta.ctimeMs ||
      (expected && createHash('sha256').update(bytes).digest('hex') !== expected)
    )
      return;
    return bytes;
  } finally {
    await handle.close();
  }
}

async function csvHeader(root: string, file: string, expected?: string) {
  const bytes = await readSource(root, file, 'csv', expected);
  if (!bytes) return;
  const end = bytes.indexOf(10);
  if (end < 1 || end >= 8192) return;
  const header = bytes
    .subarray(0, end)
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .replace(/\r$/, '')
    .split(',');
  return header.length <= 128 &&
    header.every((k) => columnSchema.safeParse(k).success) &&
    new Set(header).size === header.length
    ? header
    : undefined;
}

// Fingerprint object keys and value *types* locally. Array order, count and
// scalar values are immaterial; never persist keys, example values or paths.
async function jsonStructure(root: string, file: string, expected?: string) {
  const bytes = await readSource(root, file, 'json', expected);
  if (!bytes || !bytes.length || bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191]))) return;
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const data: unknown = JSON.parse(text);
  if (!data || typeof data !== 'object' || !Object.keys(data).length) return;
  // JSON.parse keeps the last duplicate. Count actual member separators so
  // duplicate decoded names cannot masquerade as a matching document.
  let members = 0,
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === '\\') i++;
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === ':') members++;
  }
  let nodes = 0;
  function shape(value: unknown, depth: number): string {
    if (depth > 32 || ++nodes > 16000) throw new Error('JSON structure exceeds the reuse budget');
    if (value === null) return 'null';
    if (typeof value !== 'object') return typeof value;
    if (Array.isArray(value)) {
      const kinds = new Set(value.map((v) => shape(v, depth + 1)));
      return fingerprint('array', [...kinds].sort());
    }
    const obj = value as Data;
    const names = Object.keys(obj).sort();
    members -= names.length;
    return fingerprint(
      'object',
      names.map((k) => [k, shape(obj[k], depth + 1)])
    );
  }
  const digest = shape(data, 0);
  return members === 0 ? digest : undefined;
}

async function namedInput(root: string, text: string, extension: 'csv' | 'json') {
  const files = [
    ...text.matchAll(
      /(?:^|[\s`"'“「，（(])([^\s`"'”」,，。()（）]+\.(?:csv|json))(?=$|[\s`"'”」,，。()（）;；:：])/giu
    ),
  ].map((match) => match[1]);
  if (
    files.length < 1 ||
    files.length > 2 ||
    files.some((file) => path.extname(file).toLowerCase() !== '.' + extension)
  )
    return;
  // A second name can only be a new output. Do not substitute it for a
  // missing or untrusted first path, even if the second file matches.
  if (files[1]) {
    const dest = path.resolve(root, files[1]);
    if (path.dirname(dest) !== root || files[1].split(/[\\/]/u).includes('..')) return;
    try {
      await lstat(dest);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return;
    }
  }
  return files[0];
}
export async function readMatchingHeader(root: string, text: string) {
  const file = await namedInput(root, text, 'csv');
  return file ? csvHeader(root, file).catch(() => undefined) : undefined;
}

// Only independently failed verification or explicit quarantine of a candidate
// can cool a version. A missing file, cancellation or connection loss cannot.
export function executionFailure(payload: Data, scope: string): RsiRpeSignal | undefined {
  const run = obj(payload.run),
    capability = id(obj(payload.draft ?? obj(payload.proposal).draft).capability);
  const { operation_id: op, run_id: runId } = payload;
  if (
    !capability ||
    !op ||
    typeof op !== 'string' ||
    !runId ||
    typeof runId !== 'string' ||
    run.run_id !== runId ||
    !Array.isArray(run.steps)
  )
    return;
  const steps = run.steps.map(obj);
  const fallback = steps.find((step) => step.stage === 'candidate_fallback');
  if (!fallback && obj(run.verification).passed !== false) return;
  const evidence = obj(
    (fallback ?? steps.find((step) => obj(step.evidence).actual_executor))?.evidence
  );
  const actual = execution(evidence);
  if (!actual || (fallback && actual.kind !== 'candidate')) return;
  if (!fallback && obj(run.verification).plan_sha256 !== evidence.plan_sha256) return;
  return {
    scope,
    capability,
    version: actual.digest,
    eventId: fingerprint(scope, op, runId, 'failure', actual.digest),
    timestamp: new Date().toISOString(),
    succeeded: false,
    failureKind: 'verification-failed',
    toolCategory: category(capability),
  };
}

function category(capability: string): RsiRpeSignal['toolCategory'] {
  if (capability.startsWith('tabular.') || capability === 'xlsx.inspect') return 'spreadsheet';
  if (/^(?:json|sqlite|env)\./.test(capability)) return 'file';
  return 'other';
}

// Host show_task includes the normalized, approved contract. When available
// it must agree with the draft before learning a choice or retiring a series.
function matchesFilterContract(payload: Data, params: Data, root: string) {
  const approved = obj(payload.proposal).machine_contract;
  if (approved === undefined) return true;
  const contract = obj(approved);
  const options = obj(contract.execution);
  return (
    contract.capability === 'tabular.filter' &&
    typeof params.input_path === 'string' &&
    options.input_path === path.resolve(root, params.input_path) &&
    options.encoding === 'utf-8' &&
    options.delimiter === ',' &&
    options.column === params.column &&
    options.operator === params.operator &&
    (params.operator !== 'equals' || options.value === params.value)
  );
}

export async function verifiedSignal(
  payload: Data,
  scope: string,
  root: string
): Promise<RsiRpeSignal | undefined> {
  const run = obj(payload.run),
    artifact = obj(payload.artifact ?? run.artifact),
    verification = obj(run.verification);
  const actual = execution(artifact),
    draft = obj(payload.draft ?? obj(payload.proposal).draft),
    params = obj(draft.execution);
  const capability = id(draft.capability),
    operationId = payload.operation_id,
    runId = payload.run_id;
  if (
    !actual ||
    !capability ||
    typeof operationId !== 'string' ||
    !operationId ||
    typeof runId !== 'string' ||
    !runId ||
    payload.status !== 'succeeded' ||
    run.status !== 'succeeded' ||
    run.run_id !== runId ||
    artifact.published !== true ||
    verification.passed !== true ||
    !hash(artifact.sha256) ||
    verification.output_sha256 !== artifact.sha256 ||
    verification.plan_sha256 !== artifact.plan_sha256 ||
    !hash(artifact.input_sha256) ||
    verification.input_sha256 !== artifact.input_sha256
  )
    return;
  const version = actual.digest;
  if (
    capability === 'tabular.filter' &&
    artifact.format === 'csv' &&
    typeof params.input_path === 'string' &&
    (params.delimiter === undefined || params.delimiter === ',') &&
    (params.encoding === undefined || params.encoding === 'utf-8') &&
    obj(verification.checks).header_preserved === true &&
    obj(verification.checks).rows_match_predicate_and_order === true &&
    obj(verification.checks).leading_zeros_preserved === true &&
    matchesFilterContract(payload, params, root) &&
    (params.operator !== 'equals' ||
      (typeof params.value === 'string' && params.values === undefined))
  ) {
    const header = await csvHeader(root, params.input_path, hash(artifact.input_sha256)).catch(
      () => undefined
    );
    const learned =
      header &&
      learnFilter({
        scope,
        header,
        operationId,
        runId,
        version,
        column: params.column,
        operator: params.operator,
      });
    if (learned) return learned;
  }
  if (
    capability === 'tabular.deduplicate' &&
    typeof params.input_path === 'string' &&
    (!params.delimiter || params.delimiter === ',')
  ) {
    const header = await csvHeader(root, params.input_path, hash(artifact.input_sha256)).catch(
      () => undefined
    );
    const learned =
      header &&
      learnRecipe({
        scope,
        header,
        operationId,
        runId,
        version,
        keys: params.key_columns,
        keep: params.keep ?? 'first',
      });
    if (learned) return learned;
  }
  if (
    capability === 'json.normalize' &&
    typeof params.input_path === 'string' &&
    artifact.format === 'json' &&
    obj(verification.checks).requested_style === true &&
    obj(verification.checks).raw_tokens_preserved === true
  ) {
    const schema = await jsonStructure(root, params.input_path, hash(artifact.input_sha256)).catch(
      () => undefined
    );
    const learned =
      schema && learnFormat({ scope, schema, operationId, runId, version, style: params.style });
    if (learned) return learned;
  }
  return {
    scope,
    eventId: fingerprint(scope, operationId, runId),
    version,
    capability,
    toolCategory: category(capability),
    succeeded: true,
    failureKind: null,
    timestamp: new Date().toISOString(),
  };
}

export async function workflowContext(
  vault: string,
  scope: string,
  workspace: string,
  text: string,
  readiness: RpeHostCapabilities['contractReadiness'],
  sharedReceipt?: RsiRpeSignal
) {
  const { readRsiRpeSignals } = await import('../rsi/rpe-evolve');
  const { readAcceptedWorkflowRules } = await import('../rsi/vault-review');
  const approved = sharedReceipt ? [] : await readAcceptedWorkflowRules(vault);
  const signals = async () => (sharedReceipt ? [sharedReceipt] : readRsiRpeSignals(vault));
  const rules = approved
    .flatMap(({ evidence, rationale }) =>
      'failureKind' in evidence &&
      evidence.scope === scope &&
      evidence.capability &&
      text.includes(evidence.capability)
        ? [evidence.capability + ': ' + rationale.replace(/\p{Cc}/gu, ' ').slice(0, 220)]
        : []
    )
    .slice(-5);
  const source = sharedReceipt ? 'shared' : requestsReuse(text) ? 'requested' : 'accepted';
  // Never fall through to another family when the requested filter is unavailable,
  // incomplete, or incompatible with the last verified selection.
  if (isFilterRequest(text)) {
    if (readiness?.['tabular.filter']?.status === 'ready' && /\.csv\b/iu.test(text)) {
      const header = await readMatchingHeader(workspace, text);
      const match = header && recallFilter(await signals(), { scope, text, header, approved });
      if (match)
        return {
          rules,
          hint: JSON.stringify({
            source: sharedReceipt ? 'shared' : match.requested ? 'requested' : 'accepted',
            capability: 'tabular.filter',
            column: match.recipe.column,
            operator: match.recipe.operator,
          }),
        };
    }
    return { rules, hint: undefined };
  }
  if (
    readiness?.['tabular.deduplicate']?.status === 'ready' &&
    /\.csv/iu.test(text) &&
    (requestsReuse(text) || /去重|dedup|重复/iu.test(text))
  ) {
    const header = await readMatchingHeader(workspace, text);
    const match = header && recallRecipe(await signals(), { scope, text, header, approved });
    if (match)
      return {
        rules,
        hint: JSON.stringify({
          source,
          capability: 'tabular.deduplicate',
          key_columns: match.recipe.keys,
          keep: match.recipe.keep,
        }),
      };
  }
  if (
    readiness?.['json.normalize']?.status === 'ready' &&
    /\.json/iu.test(text) &&
    (requestsReuse(text) || /格式化|排版|json\.normalize|format|normali[sz]e/iu.test(text))
  ) {
    const file = await namedInput(workspace, text, 'json');
    const schema = file && (await jsonStructure(workspace, file).catch(() => undefined));
    const match = schema && recallFormat(await signals(), { scope, text, schema, approved });
    if (match)
      return {
        rules,
        hint: JSON.stringify({ source, capability: 'json.normalize', style: match.recipe.style }),
      };
  }
  return { rules, hint: undefined };
}
