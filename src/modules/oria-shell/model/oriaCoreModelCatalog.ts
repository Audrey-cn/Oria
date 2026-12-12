import { isForeignModelFamily } from '@/shared/lib/modelDiscoveryFilter';
import {
  MISSING_CATALOG_IDENTITY_WARNING,
  isUnavailableCatalogStandIn,
} from '@/shared/lib/oria-core/modelCatalogIdentity';

export { isUnavailableCatalogStandIn };

export type PublicOriaCoreModelCatalog = Awaited<
  ReturnType<ElectronAPI['oriaCore']['listModelOptions']>
> & { sessionFast?: boolean };
export type OriaCoreAdvancedModelSettings = Awaited<
  ReturnType<ElectronAPI['oriaCore']['listAdvancedModelSettings']>
>;
export type OriaCoreModelIdentity = NonNullable<PublicOriaCoreModelCatalog['current']>;
export type OriaCoreModelOption = PublicOriaCoreModelCatalog['providers'][number]['models'][number];
export type OriaCoreModelProvider = PublicOriaCoreModelCatalog['providers'][number];
export type OriaCoreModelCatalog = PublicOriaCoreModelCatalog;
export type OriaCoreSetModelInput = Parameters<ElectronAPI['oriaCore']['setModel']>[0];
export type OriaCoreSetModelResult = Awaited<ReturnType<ElectronAPI['oriaCore']['setModel']>>;
export type OriaCoreSessionModelCapabilityInput = Parameters<
  ElectronAPI['oriaCore']['setSessionModelCapability']
>[0];
export type OriaCoreSessionModelCapabilityResult = Awaited<
  ReturnType<ElectronAPI['oriaCore']['setSessionModelCapability']>
>;
export type OriaCoreModelAuthAttempt = Awaited<
  ReturnType<ElectronAPI['oriaCore']['startModelProviderAuth']>
>;
export type OriaCoreModelAuthStatus = Awaited<
  ReturnType<ElectronAPI['oriaCore']['getModelProviderAuthStatus']>
>;
export type OriaCoreCustomProviderMutation = Parameters<
  ElectronAPI['oriaCore']['testCustomModelProvider']
>[0];
export type OriaCoreConnectionTestResult = Awaited<
  ReturnType<ElectronAPI['oriaCore']['testCustomModelProvider']>
>;
export type OriaCoreProviderTarget = Parameters<
  ElectronAPI['oriaCore']['disconnectModelProvider']
>[0];
export type OriaCoreProviderConnectionTestInput = Parameters<
  ElectronAPI['oriaCore']['testModelProvider']
>[0];
export type OriaCoreProviderConnectionTestResult = Awaited<
  ReturnType<ElectronAPI['oriaCore']['testModelProvider']>
>;
export type OriaCoreProviderDeleteImpact = Awaited<
  ReturnType<ElectronAPI['oriaCore']['preflightDeleteCustomModelProvider']>
>;
export type OriaCoreProviderDeleteRequest = Parameters<
  ElectronAPI['oriaCore']['deleteCustomModelProvider']
>[0];
export type OriaCoreProfileCopyTarget = Parameters<
  ElectronAPI['oriaCore']['preflightCopyProfileModels']
>[0];
export type OriaCoreProfileCopyResult = Awaited<
  ReturnType<ElectronAPI['oriaCore']['copyProfileModels']>
>;
export type OriaCoreSessionModelRepairRequest = Parameters<
  ElectronAPI['oriaCore']['repairSessionModelIdentity']
>[0];
export type OriaCoreSessionModelRepairResult = Awaited<
  ReturnType<ElectronAPI['oriaCore']['repairSessionModelIdentity']>
>;

const applicationPrivateProviderPattern = /^openai-compatible-\d+$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isCanonicalText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isExactCanonicalText(value: unknown): value is string {
  return isCanonicalText(value) && value.trim() === value;
}

function isNullableText(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isNullableFiniteNumber(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
}

function projectIdentity(value: unknown, label: string): OriaCoreModelIdentity {
  if (!isRecord(value) || !isCanonicalText(value.provider) || !isCanonicalText(value.model)) {
    throw new Error(`Oria Core model catalog has a malformed ${label} identity`);
  }
  if (applicationPrivateProviderPattern.test(value.provider)) {
    throw new Error('Oria Core model catalog contains an application-private provider identity');
  }
  return { provider: value.provider, model: value.model };
}

function identityKey(identity: OriaCoreModelIdentity): string {
  return `${identity.provider}\u0000${identity.model}`;
}

function projectModel(value: unknown, provider: string): OriaCoreModelOption | null {
  if (isRecord(value) && isCanonicalText(value.provider) && value.provider !== provider)
    return null;
  const identity = projectIdentity(value, 'model');
  const entry = value as unknown as Record<string, unknown>;
  if (
    !isCanonicalText(entry.name) ||
    typeof entry.featured !== 'boolean' ||
    typeof entry.supportsFast !== 'boolean' ||
    typeof entry.supportsReasoning !== 'boolean' ||
    !isNullableFiniteNumber(entry.contextWindow) ||
    !isNullableFiniteNumber(entry.inputPrice) ||
    !isNullableFiniteNumber(entry.outputPrice) ||
    !isNullableText(entry.warning)
  ) {
    throw new Error('Oria Core model catalog has malformed model metadata');
  }
  return {
    ...identity,
    name: entry.name,
    featured: entry.featured,
    supportsFast: entry.supportsFast,
    supportsReasoning: entry.supportsReasoning,
    ...(Array.isArray(entry.reasoningEfforts) ? { reasoningEfforts: entry.reasoningEfforts } : {}),
    contextWindow: entry.contextWindow,
    inputPrice: entry.inputPrice,
    outputPrice: entry.outputPrice,
    warning: entry.warning,
  };
}

const customConfigFields = new Set(['baseUrl', 'apiMode', 'defaultModel', 'models', 'discovery']);

function projectCustomConfig(value: unknown): NonNullable<OriaCoreModelProvider['customConfig']> {
  if (!isRecord(value) || Object.keys(value).some((field) => !customConfigFields.has(field))) {
    throw new Error('Oria Core model catalog has malformed custom provider metadata');
  }
  if (
    Object.keys(value).length !== customConfigFields.size ||
    !isExactCanonicalText(value.baseUrl) ||
    value.baseUrl.endsWith('/') ||
    (value.apiMode !== 'chat_completions' &&
      value.apiMode !== 'anthropic_messages' &&
      value.apiMode !== 'codex_responses') ||
    !isExactCanonicalText(value.defaultModel) ||
    !Array.isArray(value.models) ||
    value.models.length === 0 ||
    !value.models.every(isExactCanonicalText) ||
    new Set(value.models).size !== value.models.length ||
    !value.models.includes(value.defaultModel) ||
    typeof value.discovery !== 'boolean'
  ) {
    throw new Error('Oria Core model catalog has malformed custom provider metadata');
  }
  let parsed: URL;
  try {
    parsed = new URL(value.baseUrl);
  } catch {
    throw new Error('Oria Core model catalog has malformed custom provider metadata');
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password
  ) {
    throw new Error('Oria Core model catalog has malformed custom provider metadata');
  }
  return {
    baseUrl: value.baseUrl,
    apiMode: value.apiMode,
    defaultModel: value.defaultModel,
    models: [...value.models],
    discovery: value.discovery,
  };
}

function projectProvider(value: unknown): OriaCoreModelProvider {
  if (!isRecord(value) || !isCanonicalText(value.slug) || !isCanonicalText(value.name)) {
    throw new Error('Oria Core model catalog has a malformed provider');
  }
  if (applicationPrivateProviderPattern.test(value.slug)) {
    throw new Error('Oria Core model catalog contains an application-private provider identity');
  }
  if (
    (value.source !== 'builtin' && value.source !== 'custom' && value.source !== 'local') ||
    typeof value.configured !== 'boolean' ||
    typeof value.authenticated !== 'boolean' ||
    typeof value.available !== 'boolean' ||
    typeof value.current !== 'boolean' ||
    typeof value.userDefined !== 'boolean' ||
    (value.authKind !== 'none' &&
      value.authKind !== 'api_key' &&
      value.authKind !== 'oauth' &&
      value.authKind !== 'local') ||
    !isNullableText(value.warning) ||
    !Array.isArray(value.models)
  ) {
    throw new Error('Oria Core model catalog has malformed provider metadata');
  }
  const slug = value.slug;
  const quarantined: string[] = [];
  const models = value.models.flatMap((raw) => {
    const model = projectModel(raw, slug);
    if (model && !(isUnavailableCatalogStandIn(model) && isForeignModelFamily(slug, model.model))) {
      return [model];
    }
    if (isRecord(raw) && isCanonicalText(raw.model)) quarantined.push(raw.model);
    return [];
  });
  const customConfig =
    value.customConfig === undefined ? undefined : projectCustomConfig(value.customConfig);
  if (customConfig && (value.source !== 'custom' || value.userDefined !== true)) {
    throw new Error('Oria Core model catalog has custom metadata on a non-custom provider');
  }
  const identities = new Set<string>();
  for (const model of models) {
    const key = identityKey(model);
    if (identities.has(key))
      throw new Error('Oria Core model catalog has a duplicate model identity');
    identities.add(key);
  }
  return {
    slug: value.slug,
    name: value.name,
    source: value.source,
    configured: value.configured,
    authenticated: value.authenticated,
    available: value.available,
    current: value.current,
    userDefined: value.userDefined,
    authKind: value.authKind,
    warning:
      [
        value.warning,
        quarantined.length ? `Quarantined model identities: ${quarantined.join(', ')}` : null,
      ]
        .filter(Boolean)
        .join(' · ') || null,
    ...(customConfig ? { customConfig } : {}),
    models,
  };
}

function unavailableCatalogModel(identity: OriaCoreModelIdentity): OriaCoreModelOption {
  return {
    ...identity,
    name: identity.model,
    featured: false,
    supportsFast: false,
    supportsReasoning: false,
    contextWindow: null,
    inputPrice: null,
    outputPrice: null,
    warning: MISSING_CATALOG_IDENTITY_WARNING,
  };
}

function withCatalogIdentity(
  providers: OriaCoreModelProvider[],
  identity: OriaCoreModelIdentity | null,
  markProviderCurrent: boolean
): OriaCoreModelProvider[] {
  if (!identity) return providers;
  const key = identityKey(identity);
  if (providers.some((provider) => provider.models.some((model) => identityKey(model) === key))) {
    return providers;
  }
  if (isForeignModelFamily(identity.provider, identity.model)) {
    return providers.map((provider) => {
      if (provider.slug !== identity.provider) return provider;
      const note = `Quarantined stale route: ${identity.model}`;
      const warnings = new Set([...(provider.warning?.split(' · ') ?? []), note]);
      return { ...provider, warning: [...warnings].join(' · ') };
    });
  }
  const existing = providers.find((provider) => provider.slug === identity.provider);
  const model = unavailableCatalogModel(identity);
  if (existing) {
    return providers.map((provider) =>
      provider === existing ? { ...provider, models: [...provider.models, model] } : provider
    );
  }
  return [
    ...providers,
    {
      slug: identity.provider,
      name: identity.provider,
      source: 'local',
      configured: false,
      authenticated: false,
      available: false,
      current: markProviderCurrent,
      userDefined: false,
      authKind: 'none',
      warning: MISSING_CATALOG_IDENTITY_WARNING,
      models: [model],
    },
  ];
}

export function projectOriaCoreModelCatalog(raw: PublicOriaCoreModelCatalog): OriaCoreModelCatalog {
  if (!isRecord(raw) || (raw.profile !== null && !isCanonicalText(raw.profile))) {
    throw new Error('Oria Core model catalog has a malformed Profile identity');
  }
  if (!Array.isArray(raw.providers) || !isCanonicalText(raw.refreshedAt)) {
    throw new Error('Oria Core model catalog is incomplete');
  }
  if (!Number.isFinite(Date.parse(raw.refreshedAt))) {
    throw new Error('Oria Core model catalog has a malformed refresh timestamp');
  }
  const current = raw.current === null ? null : projectIdentity(raw.current, 'current');
  const sessionCurrent =
    raw.sessionCurrent === null ? null : projectIdentity(raw.sessionCurrent, 'session-current');
  const deferred = raw.deferred === null ? null : projectIdentity(raw.deferred, 'deferred');
  let providers = raw.providers.map(projectProvider);
  const providerSlugs = new Set<string>();
  const identities = new Set<string>();
  for (const provider of providers) {
    if (providerSlugs.has(provider.slug)) {
      throw new Error('Oria Core model catalog has a duplicate provider identity');
    }
    providerSlugs.add(provider.slug);
    for (const model of provider.models) identities.add(identityKey(model));
  }
  if (current === null && providers.some((provider) => provider.current)) {
    throw new Error('Oria Core model catalog provider-current marker is inconsistent');
  }
  const currentWasMissing = current !== null && !identities.has(identityKey(current));
  providers = withCatalogIdentity(providers, current, true);
  providers = withCatalogIdentity(providers, sessionCurrent, false);
  providers = withCatalogIdentity(providers, deferred, false);
  providers = providers.map((provider) => ({
    ...provider,
    current: provider.slug === current?.provider,
  }));
  // A synthesized stand-in for a missing current identity may be unconfigured;
  // a real current provider must still be configured.
  if (
    current &&
    !currentWasMissing &&
    !providers.find((provider) => provider.current)?.configured
  ) {
    throw new Error('Oria Core model catalog provider-current marker is inconsistent');
  }
  return {
    profile: raw.profile,
    ...(raw.profileCredentials === true && { profileCredentials: true }),
    current,
    ...(raw.sessionReasoningEffort ? { sessionReasoningEffort: raw.sessionReasoningEffort } : {}),
    ...(typeof raw.sessionFast === 'boolean' ? { sessionFast: raw.sessionFast } : {}),
    sessionCurrent,
    deferred,
    providers,
    refreshedAt: raw.refreshedAt,
  };
}

export function hasOriaCoreModelIdentity(
  catalog: OriaCoreModelCatalog,
  identity: OriaCoreModelIdentity
): boolean {
  if (
    !isCanonicalText(identity.provider) ||
    !isCanonicalText(identity.model) ||
    applicationPrivateProviderPattern.test(identity.provider)
  ) {
    return false;
  }
  return catalog.providers.some(
    (provider) =>
      provider.slug === identity.provider &&
      provider.models.some(
        (model) => model.provider === identity.provider && model.model === identity.model
      )
  );
}

/**
 * A selectable identity must resolve to a non-stand-in model on a configured
 * provider; application-private compatible-provider identities stay unselectable.
 * Unlike `hasOriaCoreModelIdentity` (projection membership for display, stand-ins
 * included), this gates submit paths so a missing catalog identity cannot be
 * committed again.
 */
export function isSelectableOriaCoreModelIdentity(
  catalog: OriaCoreModelCatalog,
  identity: OriaCoreModelIdentity
): boolean {
  if (
    !isCanonicalText(identity.provider) ||
    !isCanonicalText(identity.model) ||
    applicationPrivateProviderPattern.test(identity.provider)
  ) {
    return false;
  }
  return catalog.providers.some(
    (provider) =>
      provider.slug === identity.provider &&
      provider.configured &&
      provider.models.some(
        (model) =>
          model.provider === identity.provider &&
          model.model === identity.model &&
          !isUnavailableCatalogStandIn(model)
      )
  );
}

export function configuredOriaCoreProviders(
  catalog: OriaCoreModelCatalog
): OriaCoreModelProvider[] {
  return catalog.providers.filter((provider) => provider.configured);
}

export function availableOriaCoreProviders(catalog: OriaCoreModelCatalog): OriaCoreModelProvider[] {
  return catalog.providers.filter((provider) => !provider.configured);
}

/**
 * Resolves the `{ profile, sessionId }` authority used by the composer model
 * selector. When an active/historical session is open (and no new-conversation
 * draft is active), it preserves the session's exact owning profile — including
 * `null` for the default profile — so selecting a model in a historical thread
 * mutates that session in place instead of falling back to draft creation.
 */
export function resolveComposerModelAuthority(input: {
  draftProfile: string | null;
  hasDraft: boolean;
  activeSession: { publicSessionId: string; profile: string | null } | null;
  activeProfile: string | null;
}): { profile: string | null; sessionId: string | null } {
  if (input.hasDraft) {
    return { profile: input.draftProfile, sessionId: null };
  }
  if (input.activeSession) {
    return {
      profile: input.activeSession.profile,
      sessionId: input.activeSession.publicSessionId,
    };
  }
  return { profile: input.activeProfile, sessionId: null };
}
