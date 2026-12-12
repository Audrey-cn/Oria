/**
 * Capability-hub contract: Skills hub, Cron, MCP catalog, Memory, Webhooks,
 * Curator, and background action status.
 *
 * These shapes mirror the official Desktop REST contract
 * (`runtime/oria-engine/apps/desktop/src/hermes.ts`) served by `hermes
 * serve`. New CC parses them defensively at the main-process boundary —
 * identity fields are strict, display decoration is tolerant — and exposes
 * camelCase records to the renderer. Mutations keep the same defensive
 * parsing so a malformed backend response never reaches the renderer.
 */

import {
  record,
  requiredString,
  nullableString,
  optionalBoolean,
  optionalNonNegativeInteger,
  stringArray,
  optionalNumber,
  nonNegativeNumber,
} from './capability-hub-parsers';

export * from './capability-hub-tools';
export * from './capability-hub-automation';

export interface OriaCoreSkillSummary {
  name: string;
  description: string;
  category: string | null;
  enabled: boolean;
  usage: number;
  provenance: 'agent' | 'bundled' | 'hub';
}

export interface OriaCoreSkillDetail {
  name: string;
  content: string;
  path: string;
}

export interface OriaCoreMemoryProviderStatus {
  name: string;
  description: string;
  configured: boolean;
}

export interface OriaCoreMemoryStatus {
  active: string;
  providers: OriaCoreMemoryProviderStatus[];
  builtinMemoryBytes: number;
  builtinUserBytes: number;
}

export interface OriaCoreMemoryProviderField {
  key: string;
  label: string;
  kind: string;
  description: string;
  group: string;
  isSet: boolean;
  value: string;
}

export interface OriaCoreMemoryProviderConfig {
  name: string;
  label: string;
  docsUrl: string;
  fields: OriaCoreMemoryProviderField[];
}

export function parseOriaCoreSkillListPayload(payload: unknown): OriaCoreSkillSummary[] {
  if (!Array.isArray(payload)) throw new Error('Oria Core returned an invalid skill list');
  return payload.map((entry, index) => {
    const row = record(entry, `skill[${index}]`);
    const provenance = row.provenance;
    return {
      name: requiredString(row.name, `skill[${index}].name`),
      description: typeof row.description === 'string' ? row.description : '',
      category: nullableString(row.category, `skill[${index}].category`),
      enabled: optionalBoolean(row.enabled, `skill[${index}].enabled`, true),
      usage: optionalNonNegativeInteger(row.usage, `skill[${index}].usage`, 0),
      provenance:
        provenance === 'bundled' || provenance === 'hub' ? provenance : ('agent' as const),
    };
  });
}

export function parseOriaCoreSkillDetailPayload(
  payload: unknown,
  requestedName: string
): OriaCoreSkillDetail {
  const row = record(payload, 'skill detail');
  const name = requiredString(row.name, 'skill detail name');
  if (name !== requestedName) {
    throw new Error(`Oria Core returned a mismatched skill detail for ${requestedName}`);
  }
  return {
    name,
    content: requiredString(row.content, 'skill detail content'),
    path: nullableString(row.path, 'skill detail path') ?? '',
  };
}

export function parseOriaCoreMemoryStatusPayload(payload: unknown): OriaCoreMemoryStatus {
  const row = record(payload, 'memory status');
  const providers = row.providers;
  if (!Array.isArray(providers)) throw new Error('Oria Core returned an invalid memory status');
  const builtinFiles = record(row.builtin_files, 'memory builtin_files');
  return {
    active: typeof row.active === 'string' ? row.active : '',
    providers: providers.map((entry, index) => {
      const provider = record(entry, `memory provider[${index}]`);
      return {
        name: requiredString(provider.name, `memory provider[${index}].name`),
        description: typeof provider.description === 'string' ? provider.description : '',
        configured: optionalBoolean(
          provider.configured,
          `memory provider[${index}].configured`,
          false
        ),
      };
    }),
    builtinMemoryBytes: optionalNonNegativeInteger(
      builtinFiles.memory,
      'memory builtin_files.memory',
      0
    ),
    builtinUserBytes: optionalNonNegativeInteger(builtinFiles.user, 'memory builtin_files.user', 0),
  };
}

/**
 * Slash-command inventory (`commands.catalog` over the stdio gateway). The
 * registry-backed commands are grouped by category; skill commands ride in
 * the flat `pairs` list plus a `skills` map carrying usage + origin. Rows are
 * flattened and deduped for the composer popover — identity (the command) is
 * strict, decoration is tolerant.
 */
export interface OriaCoreSlashCatalogPayload {
  commands: Array<{
    command: string;
    description: string;
    category: string;
    kind: 'command' | 'skill';
    usage: number;
  }>;
}

export function parseOriaCoreSlashCatalogPayload(payload: unknown): OriaCoreSlashCatalogPayload {
  const row = record(payload, 'slash catalog');
  const pairs = row.pairs;
  if (!Array.isArray(pairs)) throw new Error('Oria Core returned an invalid slash catalog');

  const categories = Array.isArray(row.categories) ? row.categories : [];
  const categoryByCommand = new Map<string, string>();
  for (const category of categories) {
    const cat = record(category, 'slash catalog category');
    const name = typeof cat.name === 'string' ? cat.name : '';
    const catPairs = Array.isArray(cat.pairs) ? cat.pairs : [];
    for (const pair of catPairs) {
      if (!Array.isArray(pair) || typeof pair[0] !== 'string') continue;
      categoryByCommand.set(pair[0], name);
    }
  }

  const skills = record(row.skills ?? {}, 'slash catalog skills');
  const seen = new Set<string>();
  const commands: OriaCoreSlashCatalogPayload['commands'] = [];
  for (const pair of pairs) {
    if (!Array.isArray(pair)) continue;
    const command = typeof pair[0] === 'string' ? pair[0] : '';
    // Catalog rows are always `/command`; anything else is a malformed row
    // the popover must not offer.
    if (!command.startsWith('/') || seen.has(command)) continue;
    seen.add(command);
    const skillEntry = skills[command];
    const skillInfo =
      skillEntry && typeof skillEntry === 'object' && !Array.isArray(skillEntry)
        ? (skillEntry as Record<string, unknown>)
        : null;
    const isSkill = Boolean(skillInfo);
    commands.push({
      command,
      description: typeof pair[1] === 'string' ? pair[1] : '',
      category: categoryByCommand.get(command) ?? (isSkill ? 'Skills' : 'Commands'),
      kind: isSkill ? 'skill' : 'command',
      usage: optionalNonNegativeInteger(skillInfo?.usage, 'slash skill usage', 0),
    });
  }
  return { commands };
}

export function parseOriaCoreMemoryProviderConfigPayload(
  payload: unknown,
  requestedProvider: string
): OriaCoreMemoryProviderConfig {
  const row = record(payload, 'memory provider config');
  const name = requiredString(row.name, 'memory provider config name');
  if (name !== requestedProvider) {
    throw new Error(
      `Oria Core returned a mismatched memory provider config for ${requestedProvider}`
    );
  }
  const fields = row.fields;
  if (!Array.isArray(fields))
    throw new Error('Oria Core returned an invalid memory provider config');
  return {
    name,
    label: typeof row.label === 'string' ? row.label : name,
    docsUrl: typeof row.docs_url === 'string' ? row.docs_url : '',
    fields: fields.map((entry, index) => {
      const field = record(entry, `memory provider field[${index}]`);
      return {
        key: requiredString(field.key, `memory provider field[${index}].key`),
        label: typeof field.label === 'string' ? field.label : String(field.key),
        kind: typeof field.kind === 'string' ? field.kind : 'text',
        description: typeof field.description === 'string' ? field.description : '',
        group: typeof field.group === 'string' ? field.group : '',
        isSet: optionalBoolean(field.is_set, `memory provider field[${index}].is_set`, false),
        value: typeof field.value === 'string' ? field.value : '',
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Usage analytics (GET /api/analytics/usage). Read-only account-wide usage
// served from the Oria Core sessions DB; the renderer merges this with New CC's
// own per-session usage tracking, labelling each source explicitly.
// ---------------------------------------------------------------------------

export interface OriaCoreUsageAnalyticsTotals {
  totalSessions: number;
  totalInput: number | null;
  totalOutput: number | null;
  totalCacheRead: number | null;
  totalReasoning: number | null;
  totalApiCalls: number | null;
  totalEstimatedCost: number;
  totalActualCost: number;
}

export interface OriaCoreUsageAnalyticsDailyEntry {
  day: string;
  sessions: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  reasoningTokens: number;
  apiCalls: number;
  estimatedCost: number;
  actualCost: number;
}

export interface OriaCoreUsageAnalyticsModelEntry {
  model: string;
  sessions: number;
  inputTokens: number;
  outputTokens: number;
  apiCalls: number;
  estimatedCost: number;
}

export interface OriaCoreUsageAnalytics {
  periodDays: number;
  totals: OriaCoreUsageAnalyticsTotals;
  daily: OriaCoreUsageAnalyticsDailyEntry[];
  byModel: OriaCoreUsageAnalyticsModelEntry[];
}

export function parseOriaCoreUsageAnalyticsPayload(payload: unknown): OriaCoreUsageAnalytics {
  const row = record(payload, 'usage analytics');
  const totalsRow = record(row.totals, 'usage analytics totals');
  const daily = row.daily === null || row.daily === undefined ? [] : row.daily;
  if (!Array.isArray(daily)) throw new Error('Oria Core returned an invalid usage analytics daily');
  const byModel = row.by_model === null || row.by_model === undefined ? [] : row.by_model;
  if (!Array.isArray(byModel)) {
    throw new Error('Oria Core returned an invalid usage analytics by_model');
  }
  return {
    periodDays: optionalNonNegativeInteger(row.period_days, 'usage analytics period_days', 0),
    totals: {
      totalSessions: optionalNonNegativeInteger(
        totalsRow.total_sessions,
        'usage analytics totals.total_sessions',
        0
      ),
      totalInput: optionalNumber(totalsRow.total_input, 'usage analytics totals.total_input'),
      totalOutput: optionalNumber(totalsRow.total_output, 'usage analytics totals.total_output'),
      totalCacheRead: optionalNumber(
        totalsRow.total_cache_read,
        'usage analytics totals.total_cache_read'
      ),
      totalReasoning: optionalNumber(
        totalsRow.total_reasoning,
        'usage analytics totals.total_reasoning'
      ),
      totalApiCalls: optionalNumber(
        totalsRow.total_api_calls,
        'usage analytics totals.total_api_calls'
      ),
      totalEstimatedCost: nonNegativeNumber(
        totalsRow.total_estimated_cost ?? 0,
        'usage analytics totals.total_estimated_cost'
      ),
      totalActualCost: nonNegativeNumber(
        totalsRow.total_actual_cost ?? 0,
        'usage analytics totals.total_actual_cost'
      ),
    },
    daily: daily.map((entry, index) => {
      const day = record(entry, `usage analytics daily[${index}]`);
      return {
        day: requiredString(day.day, `usage analytics daily[${index}].day`),
        sessions: optionalNonNegativeInteger(
          day.sessions,
          `usage analytics daily[${index}].sessions`,
          0
        ),
        inputTokens: nonNegativeNumber(
          day.input_tokens ?? 0,
          `usage analytics daily[${index}].input_tokens`
        ),
        outputTokens: nonNegativeNumber(
          day.output_tokens ?? 0,
          `usage analytics daily[${index}].output_tokens`
        ),
        cacheReadTokens: nonNegativeNumber(
          day.cache_read_tokens ?? 0,
          `usage analytics daily[${index}].cache_read_tokens`
        ),
        reasoningTokens: nonNegativeNumber(
          day.reasoning_tokens ?? 0,
          `usage analytics daily[${index}].reasoning_tokens`
        ),
        apiCalls: nonNegativeNumber(
          day.api_calls ?? 0,
          `usage analytics daily[${index}].api_calls`
        ),
        estimatedCost: nonNegativeNumber(
          day.estimated_cost ?? 0,
          `usage analytics daily[${index}].estimated_cost`
        ),
        actualCost: nonNegativeNumber(
          day.actual_cost ?? 0,
          `usage analytics daily[${index}].actual_cost`
        ),
      };
    }),
    byModel: byModel.map((entry, index) => {
      const model = record(entry, `usage analytics by_model[${index}]`);
      return {
        model: requiredString(model.model, `usage analytics by_model[${index}].model`),
        sessions: optionalNonNegativeInteger(
          model.sessions,
          `usage analytics by_model[${index}].sessions`,
          0
        ),
        inputTokens: nonNegativeNumber(
          model.input_tokens ?? 0,
          `usage analytics by_model[${index}].input_tokens`
        ),
        outputTokens: nonNegativeNumber(
          model.output_tokens ?? 0,
          `usage analytics by_model[${index}].output_tokens`
        ),
        apiCalls: nonNegativeNumber(
          model.api_calls ?? 0,
          `usage analytics by_model[${index}].api_calls`
        ),
        estimatedCost: nonNegativeNumber(
          model.estimated_cost ?? 0,
          `usage analytics by_model[${index}].estimated_cost`
        ),
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Webhooks (GET /api/webhooks). Read-only catalog of dynamic webhook
// subscriptions served by the Oria Core dashboard backend.
// ---------------------------------------------------------------------------

export interface OriaCoreHubAction {
  name: string;
  ok: boolean;
  pid: number | null;
  actionId: string | null;
  alreadyRunning: boolean;
}

export interface OriaCoreSkillHubSource {
  id: string;
  label: string;
  available: boolean;
  rateLimited: boolean;
  searchable: boolean;
}

export interface OriaCoreSkillHubInstalledEntry {
  name: string | null;
  trustLevel: string | null;
  scanVerdict: string | null;
}

export interface OriaCoreSkillHubResult {
  name: string;
  description: string;
  source: string;
  identifier: string;
  trustLevel: string;
  repo: string | null;
  tags: string[];
}

export interface OriaCoreSkillHubSources {
  sources: OriaCoreSkillHubSource[];
  indexAvailable: boolean;
  featured: OriaCoreSkillHubResult[];
  installed: Record<string, OriaCoreSkillHubInstalledEntry>;
}

export interface OriaCoreSkillHubSearch {
  results: OriaCoreSkillHubResult[];
  sourceCounts: Record<string, number>;
  timedOut: string[];
  installed: Record<string, OriaCoreSkillHubInstalledEntry>;
}

export interface OriaCoreSkillHubPreview {
  name: string;
  description: string;
  source: string;
  identifier: string;
  trustLevel: string;
  repo: string | null;
  tags: string[];
  skillMd: string;
  files: string[];
}

export interface OriaCoreSkillHubScanFinding {
  severity: string;
  category: string;
  file: string;
  line: number | null;
  description: string;
}

export interface OriaCoreSkillHubScanResult {
  name: string;
  identifier: string;
  source: string;
  trustLevel: string;
  verdict: string;
  summary: string;
  policy: 'allow' | 'ask' | 'block';
  policyReason: string | null;
  findings: OriaCoreSkillHubScanFinding[];
  severityCounts: Record<string, number>;
}

export function parseOriaCoreHubActionPayload(payload: unknown): OriaCoreHubAction {
  const row = record(payload, 'hub action');
  return {
    name: requiredString(row.name, 'hub action name'),
    ok: optionalBoolean(row.ok, 'hub action ok', true),
    pid:
      row.pid === null || row.pid === undefined
        ? null
        : optionalNonNegativeInteger(row.pid, 'hub action pid', 0),
    actionId: nullableString(row.action_id, 'hub action action_id'),
    alreadyRunning: optionalBoolean(row.already_running, 'hub action already_running', false),
  };
}

function parseSkillHubResultPayload(payload: unknown, field: string): OriaCoreSkillHubResult {
  const row = record(payload, field);
  return {
    name: requiredString(row.name, `${field}.name`),
    description: typeof row.description === 'string' ? row.description : '',
    source: typeof row.source === 'string' ? row.source : '',
    identifier: requiredString(row.identifier, `${field}.identifier`),
    trustLevel: typeof row.trust_level === 'string' ? row.trust_level : 'community',
    repo: nullableString(row.repo, `${field}.repo`),
    tags: stringArray(row.tags, `${field}.tags`),
  };
}

function parseInstalledHubSkills(value: unknown): Record<string, OriaCoreSkillHubInstalledEntry> {
  const row = record(value, 'installed hub skills');
  const out: Record<string, OriaCoreSkillHubInstalledEntry> = {};
  for (const [key, entry] of Object.entries(row)) {
    if (entry === null || entry === undefined) {
      out[key] = { name: null, trustLevel: null, scanVerdict: null };
      continue;
    }
    const item = record(entry, `installed hub skill ${key}`);
    out[key] = {
      name: nullableString(item.name, `installed hub skill ${key}.name`),
      trustLevel: nullableString(item.trust_level, `installed hub skill ${key}.trust_level`),
      scanVerdict: nullableString(item.scan_verdict, `installed hub skill ${key}.scan_verdict`),
    };
  }
  return out;
}

function nonNegativeStringCounts(value: unknown, field: string): Record<string, number> {
  if (value === undefined || value === null) return {};
  const row = record(value, field);
  const out: Record<string, number> = {};
  for (const [key, count] of Object.entries(row)) {
    if (typeof count === 'number' && Number.isInteger(count) && count >= 0) out[key] = count;
  }
  return out;
}

export function parseOriaCoreSkillHubSourcesPayload(payload: unknown): OriaCoreSkillHubSources {
  const row = record(payload, 'skill hub sources');
  const sources = row.sources;
  if (!Array.isArray(sources))
    throw new Error('Oria Core returned an invalid skill hub sources list');
  return {
    sources: sources.map((entry, index) => {
      const source = record(entry, `skill hub source[${index}]`);
      return {
        id: requiredString(source.id, `skill hub source[${index}].id`),
        label: typeof source.label === 'string' ? source.label : '',
        available: optionalBoolean(source.available, `skill hub source[${index}].available`, true),
        rateLimited: optionalBoolean(
          source.rate_limited,
          `skill hub source[${index}].rate_limited`,
          false
        ),
        searchable: optionalBoolean(
          source.searchable,
          `skill hub source[${index}].searchable`,
          true
        ),
      };
    }),
    indexAvailable: optionalBoolean(
      row.index_available,
      'skill hub sources index_available',
      false
    ),
    featured: Array.isArray(row.featured)
      ? row.featured.map((entry, index) =>
          parseSkillHubResultPayload(entry, `skill hub featured[${index}]`)
        )
      : [],
    installed: parseInstalledHubSkills(row.installed ?? {}),
  };
}

export function parseOriaCoreSkillHubSearchPayload(payload: unknown): OriaCoreSkillHubSearch {
  const row = record(payload, 'skill hub search');
  const results = row.results;
  if (!Array.isArray(results)) throw new Error('Oria Core returned an invalid skill hub search');
  return {
    results: results.map((entry, index) =>
      parseSkillHubResultPayload(entry, `skill hub result[${index}]`)
    ),
    sourceCounts: nonNegativeStringCounts(row.source_counts, 'skill hub search source_counts'),
    timedOut: stringArray(row.timed_out, 'skill hub search timed_out'),
    installed: parseInstalledHubSkills(row.installed ?? {}),
  };
}

export function parseOriaCoreSkillHubPreviewPayload(payload: unknown): OriaCoreSkillHubPreview {
  const row = record(payload, 'skill hub preview');
  return {
    name: requiredString(row.name, 'skill hub preview name'),
    description: typeof row.description === 'string' ? row.description : '',
    source: typeof row.source === 'string' ? row.source : '',
    identifier: requiredString(row.identifier, 'skill hub preview identifier'),
    trustLevel: typeof row.trust_level === 'string' ? row.trust_level : 'community',
    repo: nullableString(row.repo, 'skill hub preview repo'),
    tags: stringArray(row.tags, 'skill hub preview tags'),
    skillMd: typeof row.skill_md === 'string' ? row.skill_md : '',
    files: stringArray(row.files, 'skill hub preview files'),
  };
}

export function parseOriaCoreSkillHubScanPayload(payload: unknown): OriaCoreSkillHubScanResult {
  const row = record(payload, 'skill hub scan');
  const policy = row.policy;
  if (policy !== 'allow' && policy !== 'ask' && policy !== 'block') {
    throw new Error('Oria Core returned an invalid skill hub scan policy');
  }
  const findings = row.findings;
  if (!Array.isArray(findings))
    throw new Error('Oria Core returned an invalid skill hub scan findings');
  return {
    name: requiredString(row.name, 'skill hub scan name'),
    identifier: requiredString(row.identifier, 'skill hub scan identifier'),
    source: typeof row.source === 'string' ? row.source : '',
    trustLevel: typeof row.trust_level === 'string' ? row.trust_level : 'community',
    verdict: typeof row.verdict === 'string' ? row.verdict : '',
    summary: typeof row.summary === 'string' ? row.summary : '',
    policy,
    policyReason: nullableString(row.policy_reason, 'skill hub scan policy_reason'),
    findings: findings.map((entry, index) => {
      const finding = record(entry, `skill hub scan finding[${index}]`);
      return {
        severity: typeof finding.severity === 'string' ? finding.severity : '',
        category: typeof finding.category === 'string' ? finding.category : '',
        file: typeof finding.file === 'string' ? finding.file : '',
        line:
          finding.line === null || finding.line === undefined
            ? null
            : optionalNonNegativeInteger(finding.line, `skill hub scan finding[${index}].line`, 0),
        description: typeof finding.description === 'string' ? finding.description : '',
      };
    }),
    severityCounts: nonNegativeStringCounts(row.severity_counts, 'skill hub scan severity_counts'),
  };
}

// ---------------------------------------------------------------------------
// Cron delivery targets + automation blueprints (GET /api/cron/*). Job
// create/update payloads mirror CronJobCreatePayload / CronJobUpdates.
// ---------------------------------------------------------------------------

export interface OriaCoreMemoryProviderOAuthStatus {
  auth: 'apikey' | 'oauth' | null;
  connected: boolean;
  detail: string;
  state: 'connected' | 'error' | 'idle' | 'pending';
}

export function parseOriaCoreMemoryProviderOAuthStatusPayload(
  payload: unknown
): OriaCoreMemoryProviderOAuthStatus {
  const row = record(payload, 'memory provider oauth status');
  const auth = row.auth;
  const state = row.state;
  if (auth !== null && auth !== undefined && auth !== 'apikey' && auth !== 'oauth') {
    throw new Error('Oria Core returned an invalid memory provider oauth auth');
  }
  if (state !== 'connected' && state !== 'error' && state !== 'idle' && state !== 'pending') {
    throw new Error('Oria Core returned an invalid memory provider oauth state');
  }
  return {
    auth: auth === 'apikey' || auth === 'oauth' ? auth : null,
    connected: optionalBoolean(row.connected, 'memory provider oauth connected', false),
    detail: typeof row.detail === 'string' ? row.detail : '',
    state,
  };
}

// ---------------------------------------------------------------------------
// Webhook mutations. Create returns the one-time secret; reads stay masked.
// ---------------------------------------------------------------------------

export interface OriaCoreCuratorStatus {
  enabled: boolean;
  paused: boolean;
  intervalHours: number | null;
  lastRunAt: string | null;
  minIdleHours: number | null;
  staleAfterDays: number | null;
  archiveAfterDays: number | null;
}

export interface OriaCoreHubActionStatus {
  name: string;
  running: boolean;
  exitCode: number | null;
  pid: number | null;
  lines: string[];
}

export function parseOriaCoreCuratorStatusPayload(payload: unknown): OriaCoreCuratorStatus {
  const row = record(payload, 'curator status');
  return {
    enabled: optionalBoolean(row.enabled, 'curator status enabled', false),
    paused: optionalBoolean(row.paused, 'curator status paused', false),
    intervalHours:
      row.interval_hours === null || row.interval_hours === undefined
        ? null
        : optionalNonNegativeInteger(row.interval_hours, 'curator status interval_hours', 0),
    lastRunAt: nullableString(row.last_run_at, 'curator status last_run_at'),
    minIdleHours:
      row.min_idle_hours === null || row.min_idle_hours === undefined
        ? null
        : optionalNonNegativeInteger(row.min_idle_hours, 'curator status min_idle_hours', 0),
    staleAfterDays:
      row.stale_after_days === null || row.stale_after_days === undefined
        ? null
        : optionalNonNegativeInteger(row.stale_after_days, 'curator status stale_after_days', 0),
    archiveAfterDays:
      row.archive_after_days === null || row.archive_after_days === undefined
        ? null
        : optionalNonNegativeInteger(
            row.archive_after_days,
            'curator status archive_after_days',
            0
          ),
  };
}

export function parseOriaCoreHubActionStatusPayload(payload: unknown): OriaCoreHubActionStatus {
  const row = record(payload, 'hub action status');
  return {
    name: requiredString(row.name, 'hub action status name'),
    running: optionalBoolean(row.running, 'hub action status running', false),
    exitCode:
      row.exit_code === null || row.exit_code === undefined
        ? null
        : optionalNonNegativeInteger(row.exit_code, 'hub action status exit_code', 0),
    pid:
      row.pid === null || row.pid === undefined
        ? null
        : optionalNonNegativeInteger(row.pid, 'hub action status pid', 0),
    lines: stringArray(row.lines, 'hub action status lines'),
  };
}

// ---------------------------------------------------------------------------
// Desktop settings slice: terminal execution backends and configurable
// toolsets. These are the same REST payloads the official dashboard's
// Capabilities panel consumes, narrowed to the read/select surface New CC
// needs. Env-var editing and post-setup are deliberately omitted here.
// ---------------------------------------------------------------------------

export function parseOriaCoreOkReceipt(payload: unknown, field: string): { ok: boolean } {
  const row = record(payload, field);
  return { ok: optionalBoolean(row.ok, `${field} ok`, false) };
}

export function parseOriaCoreToggleReceipt(
  payload: unknown,
  field: string
): { ok: boolean; name: string; enabled: boolean } {
  const row = record(payload, field);
  return {
    ok: optionalBoolean(row.ok, `${field} ok`, false),
    name: requiredString(row.name, `${field} name`),
    enabled: optionalBoolean(row.enabled, `${field} enabled`, false),
  };
}

export function parseOriaCorePausedReceipt(
  payload: unknown,
  field: string
): { ok: boolean; paused: boolean } {
  const row = record(payload, field);
  return {
    ok: optionalBoolean(row.ok, `${field} ok`, false),
    paused: optionalBoolean(row.paused, `${field} paused`, false),
  };
}

export function parseOriaCoreMemoryResetReceipt(payload: unknown): {
  ok: boolean;
  deleted: string[];
} {
  const row = record(payload, 'memory reset');
  return {
    ok: optionalBoolean(row.ok, 'memory reset ok', false),
    deleted: stringArray(row.deleted, 'memory reset deleted'),
  };
}

// ---------------------------------------------------------------------------
// Dashboard plugin bridges: Kanban (/api/plugins/kanban) and Achievements
// (/api/plugins/hermes-achievements). These are served by the same `hermes
// serve` backend as the capability hubs; bundled plugins mount by default.
// ---------------------------------------------------------------------------

export interface OriaCoreKanbanTask {
  id: string;
  title: string;
  body: string | null;
  status: string;
  assignee: string | null;
  priority: number | null;
  tenant: string | null;
  createdAt: number | null;
  latestSummary: string | null;
  commentCount: number;
  linkCounts: { parents: number; children: number } | null;
  progress: { done: number; total: number } | null;
  warnings: { count: number; highestSeverity: string | null } | null;
  startedAt: number | null;
  workerPid: number | null;
  lastHeartbeatAt: number | null;
}

export interface OriaCoreKanbanColumn {
  name: string;
  tasks: OriaCoreKanbanTask[];
}

export interface OriaCoreKanbanBoard {
  columns: OriaCoreKanbanColumn[];
  tenants: string[];
  assignees: string[];
  latestEventId: number;
  now: number;
}

export interface OriaCoreKanbanBoardMeta {
  slug: string;
  name: string | null;
  description: string | null;
  isCurrent: boolean;
  total: number | null;
  defaultWorkdir: string | null;
  defaultWorkspaceKind: string | null;
  projectId: string | null;
  projectName: string | null;
}

export interface OriaCoreKanbanBoardsResponse {
  boards: OriaCoreKanbanBoardMeta[];
  current: string;
}

export interface OriaCoreKanbanStats {
  byStatus: Record<string, number>;
  byAssignee: Record<string, Record<string, number>>;
  oldestReadyAgeSeconds: number | null;
  now: number;
}

function parseKanbanLinkCounts(
  value: unknown,
  field: string
): { parents: number; children: number } {
  const row = record(value, field);
  return {
    parents: optionalNonNegativeInteger(row.parents, `${field}.parents`, 0),
    children: optionalNonNegativeInteger(row.children, `${field}.children`, 0),
  };
}

function parseKanbanProgress(value: unknown, field: string): { done: number; total: number } {
  const row = record(value, field);
  return {
    done: optionalNonNegativeInteger(row.done, `${field}.done`, 0),
    total: optionalNonNegativeInteger(row.total, `${field}.total`, 0),
  };
}

function parseKanbanWarnings(
  value: unknown,
  field: string
): { count: number; highestSeverity: string | null } {
  const row = record(value, field);
  return {
    count: optionalNonNegativeInteger(row.count, `${field}.count`, 0),
    highestSeverity: nullableString(row.highest_severity, `${field}.highest_severity`),
  };
}

function parseKanbanTask(entry: unknown, index: number): OriaCoreKanbanTask {
  const row = record(entry, `kanban task[${index}]`);
  return {
    id: requiredString(row.id, `kanban task[${index}].id`),
    title: requiredString(row.title, `kanban task[${index}].title`),
    body: nullableString(row.body, `kanban task[${index}].body`),
    status: nullableString(row.status, `kanban task[${index}].status`) ?? 'todo',
    assignee: nullableString(row.assignee, `kanban task[${index}].assignee`),
    priority: optionalNumber(row.priority, `kanban task[${index}].priority`),
    tenant: nullableString(row.tenant, `kanban task[${index}].tenant`),
    createdAt: optionalNumber(row.created_at, `kanban task[${index}].created_at`),
    latestSummary: nullableString(row.latest_summary, `kanban task[${index}].latest_summary`),
    commentCount: optionalNonNegativeInteger(
      row.comment_count,
      `kanban task[${index}].comment_count`,
      0
    ),
    linkCounts:
      row.link_counts === null || row.link_counts === undefined
        ? null
        : parseKanbanLinkCounts(row.link_counts, `kanban task[${index}].link_counts`),
    progress:
      row.progress === null || row.progress === undefined
        ? null
        : parseKanbanProgress(row.progress, `kanban task[${index}].progress`),
    warnings:
      row.warnings === null || row.warnings === undefined
        ? null
        : parseKanbanWarnings(row.warnings, `kanban task[${index}].warnings`),
    startedAt: optionalNumber(row.started_at, `kanban task[${index}].started_at`),
    workerPid: optionalNumber(row.worker_pid, `kanban task[${index}].worker_pid`),
    lastHeartbeatAt: optionalNumber(
      row.last_heartbeat_at,
      `kanban task[${index}].last_heartbeat_at`
    ),
  };
}

export function parseOriaCoreKanbanBoardPayload(payload: unknown): OriaCoreKanbanBoard {
  const row = record(payload, 'kanban board');
  if (!Array.isArray(row.columns))
    throw new Error('Oria Core returned an invalid kanban board columns');
  return {
    columns: row.columns.map((entry, index) => {
      const column = record(entry, `kanban column[${index}]`);
      const tasks = column.tasks;
      return {
        name: requiredString(column.name, `kanban column[${index}].name`),
        tasks: Array.isArray(tasks)
          ? tasks.map((task, taskIndex) => parseKanbanTask(task, taskIndex))
          : [],
      };
    }),
    tenants: stringArray(row.tenants, 'kanban board tenants'),
    assignees: stringArray(row.assignees, 'kanban board assignees'),
    latestEventId: optionalNonNegativeInteger(
      row.latest_event_id,
      'kanban board latest_event_id',
      0
    ),
    now: optionalNonNegativeInteger(row.now, 'kanban board now', 0),
  };
}

export function parseOriaCoreKanbanBoardsPayload(payload: unknown): OriaCoreKanbanBoardsResponse {
  const row = record(payload, 'kanban boards');
  if (!Array.isArray(row.boards))
    throw new Error('Oria Core returned an invalid kanban board list');
  return {
    boards: row.boards.map((entry, index) => {
      const board = record(entry, `kanban board meta[${index}]`);
      return {
        slug: requiredString(board.slug, `kanban board meta[${index}].slug`),
        name: nullableString(board.name, `kanban board meta[${index}].name`),
        description: nullableString(board.description, `kanban board meta[${index}].description`),
        isCurrent: optionalBoolean(
          board.is_current,
          `kanban board meta[${index}].is_current`,
          false
        ),
        total: optionalNumber(board.total, `kanban board meta[${index}].total`),
        defaultWorkdir: nullableString(
          board.default_workdir,
          `kanban board meta[${index}].default_workdir`
        ),
        defaultWorkspaceKind: nullableString(
          board.default_workspace_kind,
          `kanban board meta[${index}].default_workspace_kind`
        ),
        projectId: nullableString(board.project_id, `kanban board meta[${index}].project_id`),
        projectName: nullableString(board.project_name, `kanban board meta[${index}].project_name`),
      };
    }),
    current: requiredString(row.current, 'kanban boards current'),
  };
}

function parseStringNumberMap(value: unknown, field: string): Record<string, number> {
  const row = record(value, field);
  const result: Record<string, number> = {};
  for (const [key, raw] of Object.entries(row)) {
    result[key] = optionalNonNegativeInteger(raw, `${field}.${key}`, 0);
  }
  return result;
}

export function parseOriaCoreKanbanStatsPayload(payload: unknown): OriaCoreKanbanStats {
  const row = record(payload, 'kanban stats');
  const byAssignee = row.by_assignee;
  const assigneeMap: Record<string, Record<string, number>> = {};
  if (byAssignee !== null && byAssignee !== undefined) {
    const assigneeRow = record(byAssignee, 'kanban stats by_assignee');
    for (const [assignee, counts] of Object.entries(assigneeRow)) {
      assigneeMap[assignee] = parseStringNumberMap(counts, `kanban stats by_assignee.${assignee}`);
    }
  }
  return {
    byStatus: parseStringNumberMap(row.by_status, 'kanban stats by_status'),
    byAssignee: assigneeMap,
    oldestReadyAgeSeconds: optionalNumber(
      row.oldest_ready_age_seconds,
      'kanban stats oldest_ready_age_seconds'
    ),
    now: optionalNonNegativeInteger(row.now, 'kanban stats now', 0),
  };
}

export interface OriaCoreAchievementTier {
  name: string;
  threshold: number;
}

export interface OriaCoreAchievement {
  id: string;
  name: string;
  description: string;
  category: string;
  kind: string;
  icon: string;
  state: string;
  unlocked: boolean;
  tier: string | null;
  progress: number | null;
  progressPct: number | null;
  nextTier: string | null;
  nextThreshold: number | null;
  unlockedAt: number | null;
  criteria: string | null;
  tiers: OriaCoreAchievementTier[] | null;
}

export interface OriaCoreAchievementScanStatus {
  state: string;
  startedAt: number | null;
  finishedAt: number | null;
  lastError: string | null;
  lastDurationMs: number | null;
  runCount: number;
  ttlSeconds: number;
  snapshotGeneratedAt: number | null;
  snapshotAgeSeconds: number | null;
  snapshotStale: boolean;
}

export interface OriaCoreAchievementsState {
  achievements: OriaCoreAchievement[];
  unlockedCount: number;
  discoveredCount: number;
  secretCount: number;
  totalCount: number;
  error: string | null;
  generatedAt: number;
  isStale: boolean;
  scanStatus: OriaCoreAchievementScanStatus;
}

export function parseOriaCoreAchievementScanStatusPayload(
  payload: unknown
): OriaCoreAchievementScanStatus {
  const row = record(payload, 'achievement scan status');
  return {
    state: nullableString(row.state, 'achievement scan status state') ?? 'idle',
    startedAt: optionalNumber(row.started_at, 'achievement scan status started_at'),
    finishedAt: optionalNumber(row.finished_at, 'achievement scan status finished_at'),
    lastError: nullableString(row.last_error, 'achievement scan status last_error'),
    lastDurationMs: optionalNumber(
      row.last_duration_ms,
      'achievement scan status last_duration_ms'
    ),
    runCount: optionalNonNegativeInteger(row.run_count, 'achievement scan status run_count', 0),
    ttlSeconds: optionalNonNegativeInteger(
      row.ttl_seconds,
      'achievement scan status ttl_seconds',
      120
    ),
    snapshotGeneratedAt: optionalNumber(
      row.snapshot_generated_at,
      'achievement scan status snapshot_generated_at'
    ),
    snapshotAgeSeconds: optionalNumber(
      row.snapshot_age_seconds,
      'achievement scan status snapshot_age_seconds'
    ),
    snapshotStale: optionalBoolean(
      row.snapshot_stale,
      'achievement scan status snapshot_stale',
      false
    ),
  };
}

function parseAchievementTiers(value: unknown, field: string): OriaCoreAchievementTier[] {
  if (!Array.isArray(value)) throw new Error(`Oria Core returned an invalid ${field}`);
  return value.map((entry, index) => {
    const tier = record(entry, `${field}[${index}]`);
    return {
      name: requiredString(tier.name, `${field}[${index}].name`),
      threshold: optionalNonNegativeInteger(tier.threshold, `${field}[${index}].threshold`, 0),
    };
  });
}

export function parseOriaCoreAchievementItem(entry: unknown, index: number): OriaCoreAchievement {
  const row = record(entry, `achievement[${index}]`);
  return {
    id: requiredString(row.id, `achievement[${index}].id`),
    name: requiredString(row.name, `achievement[${index}].name`),
    description: nullableString(row.description, `achievement[${index}].description`) ?? '',
    category: nullableString(row.category, `achievement[${index}].category`) ?? '',
    kind: nullableString(row.kind, `achievement[${index}].kind`) ?? '',
    icon: nullableString(row.icon, `achievement[${index}].icon`) ?? '',
    state: nullableString(row.state, `achievement[${index}].state`) ?? 'discovered',
    unlocked: optionalBoolean(row.unlocked, `achievement[${index}].unlocked`, false),
    tier: nullableString(row.tier, `achievement[${index}].tier`),
    progress: optionalNumber(row.progress, `achievement[${index}].progress`),
    progressPct: optionalNumber(row.progress_pct, `achievement[${index}].progress_pct`),
    nextTier: nullableString(row.next_tier, `achievement[${index}].next_tier`),
    nextThreshold: optionalNumber(row.next_threshold, `achievement[${index}].next_threshold`),
    unlockedAt: optionalNumber(row.unlocked_at, `achievement[${index}].unlocked_at`),
    criteria: nullableString(row.criteria, `achievement[${index}].criteria`),
    tiers:
      row.tiers === null || row.tiers === undefined
        ? null
        : parseAchievementTiers(row.tiers, `achievement[${index}].tiers`),
  };
}

export function parseOriaCoreAchievementsPayload(payload: unknown): OriaCoreAchievementsState {
  const row = record(payload, 'achievements');
  if (!Array.isArray(row.achievements))
    throw new Error('Oria Core returned an invalid achievements list');
  const scanMeta =
    row.scan_meta === null || row.scan_meta === undefined
      ? null
      : record(row.scan_meta, 'achievements scan_meta');
  return {
    achievements: row.achievements.map((entry, index) =>
      parseOriaCoreAchievementItem(entry, index)
    ),
    unlockedCount: optionalNonNegativeInteger(row.unlocked_count, 'achievements unlocked_count', 0),
    discoveredCount: optionalNonNegativeInteger(
      row.discovered_count,
      'achievements discovered_count',
      0
    ),
    secretCount: optionalNonNegativeInteger(row.secret_count, 'achievements secret_count', 0),
    totalCount: optionalNonNegativeInteger(row.total_count, 'achievements total_count', 0),
    error: nullableString(row.error, 'achievements error'),
    generatedAt: optionalNonNegativeInteger(row.generated_at, 'achievements generated_at', 0),
    isStale: optionalBoolean(row.is_stale, 'achievements is_stale', false),
    scanStatus:
      scanMeta && scanMeta.status !== null && scanMeta.status !== undefined
        ? parseOriaCoreAchievementScanStatusPayload(scanMeta.status)
        : {
            state: 'idle',
            startedAt: null,
            finishedAt: null,
            lastError: null,
            lastDurationMs: null,
            runCount: 0,
            ttlSeconds: 120,
            snapshotGeneratedAt: null,
            snapshotAgeSeconds: null,
            snapshotStale: false,
          },
  };
}
