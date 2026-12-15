export type OriaCoreRpcMethod =
  | 'client.capabilities'
  | 'composer.rewrite'
  | 'composer.rewrite.cancel'
  | 'gateway.capabilities'
  | 'gateway.ping'
  | 'groups.capabilities'
  | 'groups.list'
  | 'groups.create'
  | 'groups.state'
  | 'groups.log'
  | 'groups.rename'
  | 'groups.context'
  | 'groups.disband'
  | 'groups.send'
  | 'groups.stop'
  | 'groups.retry'
  | 'groups.discard'
  | 'groups.approve'
  | 'groups.attachment.upload'
  | 'groups.attachment.download'
  | 'session.create'
  | 'session.branch'
  | 'session.branch.discard'
  | 'session.list'
  | 'session.resume'
  | 'session.events.since'
  | 'session.mutate'
  | 'session.workspace.move'
  | 'session.activate'
  | 'session.history'
  | 'session.interrupt'
  | 'session.steer'
  | 'session.queue.list'
  | 'session.queue.enqueue'
  | 'session.queue.edit'
  | 'session.queue.move'
  | 'session.queue.remove'
  | 'session.queue.send_now'
  | 'session.queue.pause'
  | 'session.queue.resume'
  | 'session.mode.get'
  | 'session.mode.set'
  | 'session.control.read'
  | 'session.set_hidden'
  | 'session.close'
  | 'session.archive'
  | 'session.delete'
  | 'session.activity.tree'
  | 'session.metadata.update'
  | 'session.export'
  | 'session.semantic_archive.create'
  | 'session.semantic_archive.get'
  | 'session.semantic_archive.search'
  | 'session.semantic_archive.commit'
  | 'session.semantic_archive.cancel'
  | 'session.semantic_archive.retain_source'
  | 'session.semantic_archive.purge_source'
  | 'session.semantic_archive.purge_due'
  | 'session.semantic_archive.export_source'
  | 'session.semantic_archive.continue'
  | 'session.semantic_archive.continuation.discard'
  | 'prompt.resume_queue'
  | 'prompt.receipt'
  | 'prompt.resolve_unknown'
  | 'prompt.submit'
  | 'command.dispatch'
  | 'approval.list'
  | 'approval.respond'
  | 'clarify.respond'
  | 'clarify.lock'
  | 'sudo.respond'
  | 'secret.respond'
  | 'terminal.read.respond'
  | 'preview.read.respond'
  | 'preview.act.respond'
  | 'window.read.respond'
  | 'profiles.list'
  | 'profiles.create'
  | 'profiles.describe'
  | 'profiles.configure'
  | 'profiles.set_asset'
  | 'profiles.get_asset'
  | 'newcc.profiles.catalog'
  | 'newcc.profiles.rename'
  | 'newcc.profiles.delete'
  | 'newcc.profiles.soul.get'
  | 'newcc.profiles.soul.set'
  | 'newcc.profiles.export'
  | 'newcc.profiles.import'
  | 'newcc.profiles.active.get'
  | 'newcc.profiles.active.set'
  | 'messaging.onboarding'
  | 'messaging.platforms.list'
  | 'messaging.platforms.update'
  | 'messaging.gateway.restart'
  | 'messaging.platforms.test'
  | 'messaging.pairing.list'
  | 'messaging.pairing.approve'
  | 'messaging.pairing.revoke'
  | 'projects.tree'
  | 'projects.path.upsert'
  | 'projects.rename'
  | 'projects.remove'
  | 'projects.resolve'
  | 'model.options'
  | 'model.advanced'
  | 'model.set'
  | 'config.set'
  | 'vault.invalidate_profile'
  | 'model.save_key'
  | 'model.disconnect'
  | 'model.auth.start'
  | 'model.auth.status'
  | 'model.auth.complete'
  | 'model.auth.cancel'
  | 'model.provider.test'
  | 'model.custom.test'
  | 'model.custom.upsert'
  | 'model.custom.preflight_delete'
  | 'model.custom.delete'
  | 'model.profile.copy_preflight'
  | 'model.profile.copy'
  | 'model.session.repair'
  | 'commands.catalog';

export interface OriaCoreGatewayEvent<T = unknown> {
  type: string;
  payload: T;
  session_id?: string;
  execution_generation?: number;
  // Untrusted until the session's authenticated attach snapshot is available.
  seq?: unknown;
  replay_epoch?: unknown;
  authority_epoch?: unknown;
}

export interface JsonRpcErrorShape {
  code: number;
  message: string;
  data?: unknown;
}

type GatewayModelScope = 'profile' | 'session' | 'once';
type GatewayModelAuthKind = 'none' | 'api_key' | 'oauth' | 'local';
type GatewayModelAuthState = 'pending' | 'connected' | 'failed' | 'cancelled' | 'expired';

interface GatewayModelIdentityPayload {
  provider: string;
  model: string;
}

const reasoningEfforts = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
] as const;
type ReasoningEffort = (typeof reasoningEfforts)[number];

function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return reasoningEfforts.some((effort) => effort === value);
}

interface GatewayModelOptionPayload extends GatewayModelIdentityPayload {
  name: string;
  featured: boolean;
  supports_fast: boolean;
  supports_reasoning: boolean;
  reasoning_efforts?: ReasoningEffort[];
  context_window: number | null;
  input_price: number | null;
  output_price: number | null;
  warning: string | null;
}

interface GatewayModelProviderPayload {
  slug: string;
  name: string;
  source: 'builtin' | 'custom' | 'local';
  configured: boolean;
  authenticated: boolean;
  available: boolean;
  current: boolean;
  user_defined: boolean;
  auth_kind: GatewayModelAuthKind;
  warning: string | null;
  custom_config?: {
    base_url: string;
    api_mode: 'chat_completions' | 'anthropic_messages' | 'codex_responses';
    default_model: string;
    models: string[];
    discovery: boolean;
  };
  models: GatewayModelOptionPayload[];
}

interface GatewayModelCatalogPayload {
  profile: string | null;
  current: GatewayModelIdentityPayload | null;
  session_current: GatewayModelIdentityPayload | null;
  session_reasoning_effort?: ReasoningEffort;
  deferred: GatewayModelIdentityPayload | null;
  providers: GatewayModelProviderPayload[];
  refreshed_at: string;
}

interface GatewayAuxiliaryModelTaskPayload {
  task: string;
  provider: string;
  model: string;
  base_url: string;
}

interface GatewayAdvancedModelSettingsPayload {
  profile: string | null;
  auxiliary: {
    main: GatewayModelIdentityPayload;
    tasks: GatewayAuxiliaryModelTaskPayload[];
  };
  moa: {
    default_preset: string;
    active_preset: string;
    preset_count: number;
    enabled_preset_count: number;
    default_preset_complete: boolean;
    enabled: boolean;
    aggregator: GatewayModelIdentityPayload;
    reference_model_count: number;
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function canonicalId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.trim() === value ? value : null;
}

function nullableText(value: unknown): string | null | undefined {
  return value === null ? null : typeof value === 'string' ? value : undefined;
}

function nullableNumber(value: unknown): number | null | undefined {
  return value === null
    ? null
    : typeof value === 'number' && Number.isFinite(value) && value >= 0
      ? value
      : undefined;
}

function timestamp(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() !== value) return null;
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(
      value
    );
  if (!match) return null;
  const [
    ,
    year,
    month,
    day,
    hour,
    minute,
    second,
    fraction = '',
    zone,
    sign,
    offsetHour,
    offsetMinute,
  ] = match;
  const parts = [year, month, day, hour, minute, second].map(Number);
  const milliseconds = Number(fraction.slice(0, 3).padEnd(3, '0'));
  const wallClock = new Date(0);
  wallClock.setUTCFullYear(parts[0], parts[1] - 1, parts[2]);
  wallClock.setUTCHours(parts[3], parts[4], parts[5], milliseconds);
  if (
    wallClock.getUTCFullYear() !== parts[0] ||
    wallClock.getUTCMonth() !== parts[1] - 1 ||
    wallClock.getUTCDate() !== parts[2] ||
    wallClock.getUTCHours() !== parts[3] ||
    wallClock.getUTCMinutes() !== parts[4] ||
    wallClock.getUTCSeconds() !== parts[5]
  ) {
    return null;
  }
  const offsetMinutes =
    zone === 'Z' ? 0 : (sign === '+' ? 1 : -1) * (Number(offsetHour) * 60 + Number(offsetMinute));
  if (Math.abs(offsetMinutes) > 23 * 60 + 59 || Number(offsetMinute) > 59) return null;
  const parsed = new Date(value);
  const expected = wallClock.getTime() - offsetMinutes * 60_000;
  return parsed.getTime() === expected ? parsed.toISOString() : null;
}

function identity(value: unknown): GatewayModelIdentityPayload | null {
  const entry = record(value);
  if (!entry) return null;
  const provider = canonicalId(entry.provider);
  const model = canonicalId(entry.model);
  return provider && model ? { provider, model } : null;
}

function optionalIdentity(value: unknown): GatewayModelIdentityPayload | null | undefined {
  return value === undefined || value === null ? null : (identity(value) ?? undefined);
}

function looseIdentity(value: unknown): GatewayModelIdentityPayload | null {
  const entry = record(value);
  if (!entry) return null;
  const provider =
    typeof entry.provider === 'string' && entry.provider.trim() === entry.provider
      ? entry.provider
      : null;
  const model =
    typeof entry.model === 'string' && entry.model.trim() === entry.model ? entry.model : null;
  return provider !== null && model !== null ? { provider, model } : null;
}

function optionalBoolean(value: unknown, fallback: boolean): boolean | null {
  return value === undefined ? fallback : typeof value === 'boolean' ? value : null;
}

function price(value: unknown): number | null | undefined {
  const direct = nullableNumber(value);
  if (direct !== undefined) return direct;
  if (value === '' || value === undefined) return null;
  if (value === 'free') return 0;
  if (typeof value !== 'string' || !/^\$\d+(?:\.\d+)?$/.test(value)) return undefined;
  const parsed = Number(value.slice(1));
  return Number.isFinite(parsed) ? parsed : undefined;
}

function metadataRecord(value: unknown): Record<string, unknown> {
  return record(value) ?? {};
}

function modelOption(
  value: unknown,
  provider: string,
  metadata: {
    featured: Set<string>;
    capabilities: Record<string, unknown>;
    contexts: Record<string, unknown>;
    pricing: Record<string, unknown>;
  }
): GatewayModelOptionPayload | null {
  if (typeof value === 'string') {
    const model = canonicalId(value);
    if (!model) return null;
    const capability = metadataRecord(metadata.capabilities[model]);
    const pricing = metadataRecord(metadata.pricing[model]);
    const supportsFast = optionalBoolean(capability.fast, false);
    const supportsReasoning = optionalBoolean(capability.reasoning, false);
    const contextWindow = nullableNumber(metadata.contexts[model] ?? null);
    const inputPrice = price(pricing.input);
    const outputPrice = price(pricing.output);
    if (
      supportsFast === null ||
      supportsReasoning === null ||
      contextWindow === undefined ||
      inputPrice === undefined ||
      outputPrice === undefined
    ) {
      return null;
    }
    return {
      provider,
      model,
      name: model,
      featured: metadata.featured.has(model),
      supports_fast: supportsFast,
      supports_reasoning: supportsReasoning,
      ...(Array.isArray(capability.reasoning_efforts)
        ? { reasoning_efforts: capability.reasoning_efforts.filter(isReasoningEffort) }
        : {}),
      context_window: contextWindow,
      input_price: inputPrice,
      output_price: outputPrice,
      warning: null,
    };
  }

  const entry = record(value);
  const model = canonicalId(entry?.id ?? entry?.model);
  if (!entry || !model) return null;
  const name = entry.name === undefined ? model : canonicalId(entry.name);
  const featured = optionalBoolean(entry.featured, false);
  const supportsFast = optionalBoolean(entry.supports_fast, false);
  const supportsReasoning = optionalBoolean(entry.supports_reasoning, false);
  const contextWindow = nullableNumber(entry.context_window ?? null);
  const inputPrice = nullableNumber(entry.input_price ?? null);
  const outputPrice = nullableNumber(entry.output_price ?? null);
  const warning = nullableText(entry.warning ?? null);
  if (
    !name ||
    featured === null ||
    supportsFast === null ||
    supportsReasoning === null ||
    contextWindow === undefined ||
    inputPrice === undefined ||
    outputPrice === undefined ||
    warning === undefined
  ) {
    return null;
  }
  return {
    provider,
    model,
    name,
    featured,
    supports_fast: supportsFast,
    supports_reasoning: supportsReasoning,
    ...(Array.isArray(entry.reasoning_efforts)
      ? { reasoning_efforts: entry.reasoning_efforts.filter(isReasoningEffort) }
      : {}),
    context_window: contextWindow,
    input_price: inputPrice,
    output_price: outputPrice,
    warning,
  };
}

function providerSource(entry: Record<string, unknown>): 'builtin' | 'custom' | 'local' {
  // User ownership and transport are independent: a loopback custom provider
  // still has editable custom configuration and its own canonical identity.
  if ((entry.is_user_defined ?? entry.user_defined) === true && entry.custom_config !== undefined) {
    return 'custom';
  }
  const authType = entry.auth_type;
  const apiUrl = typeof entry.api_url === 'string' ? entry.api_url : '';
  if (
    authType === 'local' ||
    /^https?:\/\/(?:localhost|127(?:\.\d+){3}|\[::1\])(?::|\/|$)/i.test(apiUrl)
  ) {
    return 'local';
  }
  if (
    entry.is_user_defined === true ||
    entry.source === 'custom' ||
    entry.source === 'user-config' ||
    entry.source === 'model-config'
  ) {
    return 'custom';
  }
  return 'builtin';
}

function authKind(value: unknown): GatewayModelAuthKind | null {
  if (value === undefined || value === 'none' || value === 'virtual') return 'none';
  if (value === 'api_key' || value === 'aws_sdk' || value === 'vertex') return 'api_key';
  if (
    value === 'oauth' ||
    value === 'browser' ||
    value === 'device_code' ||
    value === 'oauth_device_code' ||
    value === 'oauth_external' ||
    value === 'oauth_minimax'
  ) {
    return 'oauth';
  }
  return value === 'local' || value === 'external_process' ? 'local' : null;
}

const CUSTOM_CONFIG_FIELDS = new Set([
  'base_url',
  'api_mode',
  'default_model',
  'models',
  'discovery',
]);

function customProviderConfig(value: unknown): GatewayModelProviderPayload['custom_config'] | null {
  const entry = record(value);
  if (!entry || Object.keys(entry).some((field) => !CUSTOM_CONFIG_FIELDS.has(field))) return null;
  const baseUrl = canonicalId(entry.base_url);
  const defaultModel = canonicalId(entry.default_model);
  const apiMode = entry.api_mode;
  if (
    !baseUrl ||
    baseUrl.endsWith('/') ||
    !defaultModel ||
    (apiMode !== 'chat_completions' &&
      apiMode !== 'anthropic_messages' &&
      apiMode !== 'codex_responses') ||
    !Array.isArray(entry.models) ||
    entry.models.length === 0 ||
    typeof entry.discovery !== 'boolean'
  ) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return null;
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password
  ) {
    return null;
  }
  const models = entry.models.map(canonicalId);
  if (
    models.some((model) => model === null) ||
    new Set(models).size !== models.length ||
    !models.includes(defaultModel)
  ) {
    return null;
  }
  return {
    base_url: baseUrl,
    api_mode: apiMode,
    default_model: defaultModel,
    models: models as string[],
    discovery: entry.discovery,
  };
}

function provider(value: unknown): GatewayModelProviderPayload | null {
  const entry = record(value);
  if (!entry || !Array.isArray(entry.models)) return null;
  const slug = canonicalId(entry.slug);
  const name = entry.name === undefined ? slug : canonicalId(entry.name);
  const authenticated = optionalBoolean(entry.authenticated, false);
  const current = optionalBoolean(entry.is_current ?? entry.current, false);
  const userDefined = optionalBoolean(entry.is_user_defined ?? entry.user_defined, false);
  const available = optionalBoolean(entry.available, authenticated ?? false);
  const configured = optionalBoolean(entry.configured, entry.source !== 'canonical');
  const kind = authKind(entry.auth_type ?? entry.auth_kind);
  const warning = nullableText(entry.warning ?? null);
  const source = providerSource(entry);
  const customConfig =
    entry.custom_config === undefined ? undefined : customProviderConfig(entry.custom_config);
  if (
    !slug ||
    !name ||
    authenticated === null ||
    current === null ||
    userDefined === null ||
    available === null ||
    configured === null ||
    !kind ||
    warning === undefined ||
    customConfig === null ||
    (customConfig !== undefined && (source !== 'custom' || userDefined !== true))
  ) {
    return null;
  }
  const featured = Array.isArray(entry.featured_models)
    ? new Set(entry.featured_models.map(canonicalId).filter((item): item is string => !!item))
    : new Set<string>();
  const metadata = {
    featured,
    capabilities: metadataRecord(entry.capabilities),
    contexts: metadataRecord(entry.context_windows ?? entry.context_lengths),
    pricing: metadataRecord(entry.pricing),
  };
  const quarantined = entry.models.flatMap((item) => {
    const row = record(item);
    const owner = canonicalId(row?.provider);
    const id = canonicalId(row?.model ?? row?.id);
    return owner && owner !== slug ? [id ?? owner] : [];
  });
  return {
    slug,
    name,
    source,
    configured,
    authenticated,
    available,
    current,
    user_defined: userDefined,
    auth_kind: kind,
    warning:
      [
        warning,
        quarantined.length ? `Quarantined model identities: ${quarantined.join(', ')}` : null,
      ]
        .filter(Boolean)
        .join(' · ') || null,
    ...(customConfig === undefined ? {} : { custom_config: customConfig }),
    models: entry.models
      .filter((item) => {
        const owner = canonicalId(record(item)?.provider);
        return !owner || owner === slug;
      })
      .map((item) => modelOption(item, slug, metadata))
      .filter((item): item is GatewayModelOptionPayload => item !== null),
  };
}

export function parseOriaCoreModelCatalogPayload(
  value: unknown,
  receivedAt = new Date()
): GatewayModelCatalogPayload {
  const entry = record(value);
  const profile = entry?.profile === null ? null : canonicalId(entry?.profile);
  if (!entry || (profile === null && entry.profile !== null)) {
    throw new Error('Oria Core returned an invalid model catalog profile');
  }
  const current = identity(entry.current ?? { provider: entry.provider, model: entry.model });
  // A profile without a selected provider can still have a model hint from
  // Oria Core's startup defaults. The hint alone cannot identify a current model.
  const hasNoCurrentProvider =
    entry.current === undefined &&
    entry.provider === '' &&
    (entry.model === '' || canonicalId(entry.model) !== null);
  if ((!current && !hasNoCurrentProvider) || !Array.isArray(entry.providers)) {
    throw new Error('Oria Core returned an invalid model catalog authority');
  }
  const refreshedAt =
    entry.refreshed_at === undefined ? receivedAt.toISOString() : timestamp(entry.refreshed_at);
  if (!refreshedAt) throw new Error('Oria Core returned an invalid model catalog timestamp');
  const sessionCurrent = optionalIdentity(entry.session_current);
  const deferred = optionalIdentity(entry.deferred);
  if (sessionCurrent === undefined || deferred === undefined) {
    throw new Error('Oria Core returned an invalid model catalog authority');
  }
  const rows = entry.providers.map(provider);
  if (!current && rows.some((row) => row === null || row.current)) {
    throw new Error('Oria Core returned an invalid model catalog authority');
  }
  return {
    profile,
    current,
    session_current: sessionCurrent,
    ...(isReasoningEffort(entry.session_reasoning_effort)
      ? { session_reasoning_effort: entry.session_reasoning_effort }
      : {}),
    deferred,
    providers: rows.filter((item): item is GatewayModelProviderPayload => item !== null),
    refreshed_at: refreshedAt,
  };
}

function auxiliaryTask(value: unknown): GatewayAuxiliaryModelTaskPayload | null {
  const entry = record(value);
  const task = canonicalId(entry?.task);
  const provider =
    typeof entry?.provider === 'string' && entry.provider.trim() === entry.provider
      ? entry.provider
      : null;
  const model =
    typeof entry?.model === 'string' && entry.model.trim() === entry.model ? entry.model : null;
  const baseUrl =
    typeof entry?.base_url === 'string' && entry.base_url.trim() === entry.base_url
      ? entry.base_url
      : null;
  if (!entry || !task || provider === null || model === null || baseUrl === null) return null;
  return { task, provider, model, base_url: baseUrl };
}

export function parseOriaCoreAdvancedModelSettingsPayload(
  value: unknown
): GatewayAdvancedModelSettingsPayload {
  const entry = record(value);
  const profile = entry?.profile === null ? null : canonicalId(entry?.profile);
  if (!entry || (profile === null && entry.profile !== null)) {
    throw new Error('Oria Core returned invalid advanced model settings profile');
  }
  const auxiliary = record(entry.auxiliary);
  const main = looseIdentity(auxiliary?.main);
  if (!auxiliary || !main || !Array.isArray(auxiliary.tasks)) {
    throw new Error('Oria Core returned invalid advanced model settings auxiliary');
  }
  const tasks = auxiliary.tasks.map(auxiliaryTask);
  if (tasks.some((task) => task === null)) {
    throw new Error('Oria Core returned invalid advanced model settings auxiliary');
  }

  const moa = record(entry.moa);
  if (!moa) {
    throw new Error('Oria Core returned invalid advanced model settings MoA');
  }
  const defaultPreset = canonicalId(moa.default_preset);
  const activePreset =
    typeof moa.active_preset === 'string' && moa.active_preset.trim() === moa.active_preset
      ? moa.active_preset
      : null;
  const presets = record(moa.presets);
  if (!defaultPreset || activePreset === null || !presets) {
    throw new Error('Oria Core returned invalid advanced model settings MoA');
  }
  const presetEntries = Object.entries(presets);
  if (presetEntries.length === 0 || !Object.prototype.hasOwnProperty.call(presets, defaultPreset)) {
    throw new Error('Oria Core returned invalid advanced model settings MoA');
  }
  const defaultPresetEntry = record(presets[defaultPreset]);
  const aggregator = looseIdentity(defaultPresetEntry?.aggregator);
  const referenceModels = Array.isArray(defaultPresetEntry?.reference_models)
    ? defaultPresetEntry.reference_models.map(looseIdentity)
    : null;
  if (
    !defaultPresetEntry ||
    typeof defaultPresetEntry.enabled !== 'boolean' ||
    !aggregator ||
    !referenceModels ||
    referenceModels.some((model) => model === null)
  ) {
    throw new Error('Oria Core returned invalid advanced model settings MoA');
  }
  let enabledPresetCount = 0;
  for (const [, presetValue] of presetEntries) {
    const preset = record(presetValue);
    if (!preset || typeof preset.enabled !== 'boolean') {
      throw new Error('Oria Core returned invalid advanced model settings MoA');
    }
    if (preset.enabled) enabledPresetCount += 1;
  }

  return {
    profile,
    auxiliary: { main, tasks: tasks as GatewayAuxiliaryModelTaskPayload[] },
    moa: {
      default_preset: defaultPreset,
      active_preset: activePreset,
      preset_count: presetEntries.length,
      enabled_preset_count: enabledPresetCount,
      default_preset_complete: true,
      enabled: defaultPresetEntry.enabled,
      aggregator,
      reference_model_count: referenceModels.length,
    },
  };
}

export function parseOriaCoreModelProviderPayload(value: unknown): GatewayModelProviderPayload {
  const parsed = provider(record(value)?.provider ?? value);
  if (!parsed) throw new Error('Oria Core returned an invalid model provider');
  return parsed;
}

export function parseOriaCoreSetModelPayload(value: unknown): {
  provider: string;
  model: string;
  scope: GatewayModelScope;
  deferred: boolean;
  confirmation_required: boolean;
  message: string | null;
} {
  const entry = record(value);
  const selected = identity(entry);
  const scope = entry?.scope;
  const message = nullableText(entry?.message ?? null);
  if (
    !entry ||
    !selected ||
    (scope !== 'profile' && scope !== 'session' && scope !== 'once') ||
    typeof entry.deferred !== 'boolean' ||
    typeof entry.confirmation_required !== 'boolean' ||
    message === undefined
  ) {
    throw new Error('Oria Core returned an invalid model selection result');
  }
  return {
    ...selected,
    scope,
    deferred: entry.deferred,
    confirmation_required: entry.confirmation_required,
    message,
  };
}

export function parseOriaCoreModelAuthAttemptPayload(value: unknown): {
  attempt_id: string;
  kind: 'browser';
  authorization_url: string;
  user_code: string | null;
  expires_at: string;
} {
  const entry = record(value);
  const attemptId = canonicalId(entry?.attempt_id);
  const authorizationUrl = canonicalId(entry?.authorization_url);
  const userCode = nullableText(entry?.user_code ?? null);
  const expiresAt = timestamp(entry?.expires_at);
  if (
    !entry ||
    !attemptId ||
    entry.kind !== 'browser' ||
    !authorizationUrl ||
    userCode === undefined ||
    !expiresAt
  ) {
    throw new Error('Oria Core returned an invalid model authentication attempt');
  }
  return {
    attempt_id: attemptId,
    kind: 'browser',
    authorization_url: authorizationUrl,
    user_code: userCode,
    expires_at: expiresAt,
  };
}

export function parseOriaCoreModelAuthStatusPayload(value: unknown): {
  attempt_id: string;
  status: GatewayModelAuthState;
} {
  const entry = record(value);
  const attemptId = canonicalId(entry?.attempt_id);
  const status = entry?.status;
  if (
    !attemptId ||
    !['pending', 'connected', 'failed', 'cancelled', 'expired'].includes(String(status))
  ) {
    throw new Error('Oria Core returned an invalid model authentication status');
  }
  return { attempt_id: attemptId, status: status as GatewayModelAuthState };
}

export function parseOriaCoreConnectionTestPayload(value: unknown): {
  ok: boolean;
  reachable: boolean;
  models: string[];
} {
  const entry = record(value);
  if (
    !entry ||
    typeof entry.ok !== 'boolean' ||
    typeof entry.reachable !== 'boolean' ||
    !Array.isArray(entry.models)
  ) {
    throw new Error('Oria Core returned an invalid custom provider connection result');
  }
  return {
    ok: entry.ok,
    reachable: entry.reachable,
    models: entry.models.map(canonicalId).filter((item): item is string => !!item),
  };
}

export function parseOriaCoreProviderConnectionTestPayload(value: unknown): {
  provider: string;
  ok: boolean;
  reachable: boolean;
  authenticated: boolean;
  message: string | null;
  checkedAt: string;
} {
  const entry = record(value);
  const provider = canonicalId(entry?.provider);
  const message = nullableText(entry?.message);
  const checkedAt = timestamp(entry?.checkedAt);
  if (
    !entry ||
    !provider ||
    typeof entry.ok !== 'boolean' ||
    typeof entry.reachable !== 'boolean' ||
    typeof entry.authenticated !== 'boolean' ||
    entry.ok !== (entry.reachable && entry.authenticated) ||
    message === undefined ||
    !checkedAt
  ) {
    throw new Error('Oria Core returned an invalid model provider connection test');
  }
  return {
    provider,
    ok: entry.ok,
    reachable: entry.reachable,
    authenticated: entry.authenticated,
    message,
    checkedAt,
  };
}

function nonnegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

export function parseOriaCoreProviderDeleteImpactPayload(value: unknown) {
  const entry = record(value);
  const provider = canonicalId(entry?.provider);
  const sessionCount = nonnegativeInteger(entry?.session_count);
  const automationCount = nonnegativeInteger(entry?.automation_count);
  const fallbackCount = nonnegativeInteger(entry?.fallback_count);
  const auxiliaryCount = nonnegativeInteger(entry?.auxiliary_count);
  const revision = canonicalId(entry?.revision);
  if (
    !entry ||
    !provider ||
    typeof entry.profile_default !== 'boolean' ||
    sessionCount === null ||
    automationCount === null ||
    fallbackCount === null ||
    auxiliaryCount === null ||
    typeof entry.requires_confirmation !== 'boolean' ||
    !revision
  ) {
    throw new Error('Oria Core returned an invalid custom provider delete impact');
  }
  return {
    provider,
    profile_default: entry.profile_default,
    session_count: sessionCount,
    automation_count: automationCount,
    fallback_count: fallbackCount,
    auxiliary_count: auxiliaryCount,
    requires_confirmation: entry.requires_confirmation,
    revision,
  };
}

const credentialEffects = new Set(['unchanged', 'copied_by_oria_core', 'requires_auth']);

export function parseOriaCoreProfileCopyPayload(value: unknown) {
  const entry = record(value);
  if (!entry || !Array.isArray(entry.providers) || typeof entry.continuous_sync !== 'boolean') {
    throw new Error('Oria Core returned an invalid Profile model copy result');
  }
  return {
    providers: entry.providers.map((value) => {
      const row = record(value);
      const provider = canonicalId(row?.provider);
      const effect =
        row?.credential_effect === 'copied_by_hermes'
          ? 'copied_by_oria_core'
          : row?.credential_effect;
      const error = nullableText(row?.error ?? null);
      if (
        !row ||
        !provider ||
        typeof row.ok !== 'boolean' ||
        !credentialEffects.has(String(effect)) ||
        error === undefined
      ) {
        throw new Error('Oria Core returned an invalid Profile model copy result');
      }
      return {
        provider,
        ok: row.ok,
        credential_effect: effect as 'unchanged' | 'copied_by_oria_core' | 'requires_auth',
        ...(error === null ? {} : { error }),
      };
    }),
    continuous_sync: entry.continuous_sync,
  };
}

export function parseOriaCoreSessionModelRepairPayload(value: unknown) {
  const entry = record(value);
  const profile = entry?.profile === null ? null : canonicalId(entry?.profile);
  const sessionId = canonicalId(entry?.session_id);
  const provider = canonicalId(entry?.provider);
  const model = canonicalId(entry?.model);
  if (
    !entry ||
    entry.status !== 'repaired' ||
    (profile === null && entry.profile !== null) ||
    !sessionId ||
    !provider ||
    !model
  ) {
    throw new Error('Oria Core returned an invalid session model identity repair result');
  }
  return { status: 'repaired' as const, profile, session_id: sessionId, provider, model };
}
