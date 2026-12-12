import { describe, expect, it } from 'vitest';

import {
  availableOriaCoreProviders,
  configuredOriaCoreProviders,
  hasOriaCoreModelIdentity,
  isSelectableOriaCoreModelIdentity,
  isUnavailableCatalogStandIn,
  projectOriaCoreModelCatalog,
} from '../../src/modules/oria-shell/model/oriaCoreModelCatalog';

function rawCatalog(
  overrides: Partial<PublicOriaCoreModelCatalog> = {}
): PublicOriaCoreModelCatalog {
  return {
    profile: 'qa',
    current: { provider: 'anthropic', model: 'claude-opus-4-6' },
    sessionCurrent: { provider: 'anthropic', model: 'claude-sonnet-4-5' },
    deferred: { provider: 'anthropic', model: 'claude-opus-4-6' },
    providers: [
      {
        slug: 'anthropic',
        name: 'Anthropic',
        source: 'builtin',
        configured: true,
        authenticated: true,
        available: true,
        current: true,
        userDefined: false,
        authKind: 'oauth',
        warning: null,
        models: [
          {
            provider: 'anthropic',
            model: 'claude-opus-4-6',
            name: 'Claude Opus 4.6',
            featured: true,
            supportsFast: false,
            supportsReasoning: true,
            contextWindow: 200_000,
            inputPrice: 5,
            outputPrice: 25,
            warning: 'Expensive model',
          },
          {
            provider: 'anthropic',
            model: 'claude-sonnet-4-5',
            name: 'Claude Sonnet 4.5',
            featured: false,
            supportsFast: true,
            supportsReasoning: true,
            contextWindow: null,
            inputPrice: null,
            outputPrice: null,
            warning: null,
          },
        ],
      },
      {
        slug: 'local',
        name: 'Local',
        source: 'local',
        configured: true,
        authenticated: true,
        available: false,
        current: false,
        userDefined: true,
        authKind: 'local',
        warning: 'Offline',
        models: [
          {
            provider: 'local',
            model: 'qwen3',
            name: 'Qwen 3',
            featured: true,
            supportsFast: true,
            supportsReasoning: false,
            contextWindow: 32_768,
            inputPrice: 0,
            outputPrice: 0,
            warning: null,
          },
        ],
      },
      {
        slug: 'openrouter',
        name: 'OpenRouter',
        source: 'builtin',
        configured: false,
        authenticated: false,
        available: false,
        current: false,
        userDefined: false,
        authKind: 'api_key',
        warning: null,
        models: [
          {
            provider: 'openrouter',
            model: 'meta-llama/llama-4',
            name: 'Llama 4',
            featured: true,
            supportsFast: false,
            supportsReasoning: false,
            contextWindow: 128_000,
            inputPrice: 0.2,
            outputPrice: 0.8,
            warning: null,
          },
        ],
      },
    ],
    refreshedAt: '2026-08-16T04:05:06.000Z',
    ...overrides,
  };
}

describe('Oria Core model catalog projection', () => {
  it('preserves canonical provider/model/featured order and all Hermes metadata', () => {
    const raw = rawCatalog();

    const projected = projectOriaCoreModelCatalog(raw);

    expect(projected).toEqual(raw);
    expect(projected).not.toBe(raw);
    expect(projected.providers).not.toBe(raw.providers);
    expect(projected.providers.map(({ slug }) => slug)).toEqual([
      'anthropic',
      'local',
      'openrouter',
    ]);
    expect(projected.providers[0]?.models.map(({ model, featured }) => [model, featured])).toEqual([
      ['claude-opus-4-6', true],
      ['claude-sonnet-4-5', false],
    ]);
    expect(projected.providers[0]?.models[0]).toMatchObject({
      supportsFast: false,
      supportsReasoning: true,
      contextWindow: 200_000,
      inputPrice: 5,
      outputPrice: 25,
      warning: 'Expensive model',
    });
  });

  it('keeps Profile default, provider-current, session-current, and deferred markers exact', () => {
    const projected = projectOriaCoreModelCatalog(rawCatalog());

    expect(projected.profile).toBe('qa');
    expect(projected.current).toEqual({ provider: 'anthropic', model: 'claude-opus-4-6' });
    expect(projected.sessionCurrent).toEqual({
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
    });
    expect(projected.deferred).toEqual({ provider: 'anthropic', model: 'claude-opus-4-6' });
    expect(projected.providers.map(({ slug, current }) => [slug, current])).toEqual([
      ['anthropic', true],
      ['local', false],
      ['openrouter', false],
    ]);
  });

  it('separates configured daily providers from unconfigured available inventory without sorting', () => {
    const projected = projectOriaCoreModelCatalog(rawCatalog());

    expect(configuredOriaCoreProviders(projected).map(({ slug }) => slug)).toEqual([
      'anthropic',
      'local',
    ]);
    expect(availableOriaCoreProviders(projected).map(({ slug }) => slug)).toEqual(['openrouter']);
  });

  it('passes through exact canonical custom edit metadata without sharing mutable arrays', () => {
    const raw = rawCatalog();
    const custom = {
      baseUrl: 'https://custom.example/v1',
      apiMode: 'anthropic_messages' as const,
      defaultModel: 'meta-llama/llama-4',
      models: ['meta-llama/llama-4'],
      discovery: false,
    };
    raw.providers[2] = {
      ...raw.providers[2]!,
      source: 'custom',
      userDefined: true,
      customConfig: custom,
    } as PublicOriaCoreModelProvider;

    const projected = projectOriaCoreModelCatalog(raw);

    expect(projected.providers[2]?.customConfig).toEqual(custom);
    expect(projected.providers[2]?.customConfig).not.toBe(custom);
    expect(projected.providers[2]?.customConfig?.models).not.toBe(custom.models);
  });

  it('rejects malformed custom edit metadata rather than inferring replacement values', () => {
    const raw = rawCatalog();
    raw.providers[2] = {
      ...raw.providers[2]!,
      source: 'custom',
      userDefined: true,
      customConfig: {
        baseUrl: 'https://custom.example/v1',
        apiMode: 'chat_completions',
        defaultModel: 'not-in-models',
        models: ['meta-llama/llama-4'],
        discovery: true,
      },
    } as PublicOriaCoreModelProvider;

    expect(() => projectOriaCoreModelCatalog(raw)).toThrow(/custom|provider|metadata/i);
  });

  it('rejects custom edit metadata attached to a non-custom provider', () => {
    const raw = rawCatalog();
    raw.providers[0] = {
      ...raw.providers[0]!,
      customConfig: {
        baseUrl: 'https://custom.example/v1',
        apiMode: 'chat_completions',
        defaultModel: 'claude-opus-4-6',
        models: ['claude-opus-4-6'],
        discovery: true,
      },
    } as PublicOriaCoreModelProvider;

    expect(() => projectOriaCoreModelCatalog(raw)).toThrow(/custom|provider|metadata/i);
  });

  it('uses byte-exact provider and model identity membership', () => {
    const projected = projectOriaCoreModelCatalog(rawCatalog());

    expect(
      hasOriaCoreModelIdentity(projected, {
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
      })
    ).toBe(true);
    expect(
      hasOriaCoreModelIdentity(projected, {
        provider: 'Anthropic',
        model: 'claude-sonnet-4-5',
      })
    ).toBe(false);
    expect(
      hasOriaCoreModelIdentity(projected, {
        provider: 'anthropic',
        model: ' claude-sonnet-4-5',
      })
    ).toBe(false);
  });

  it.each([
    [
      'duplicate provider slugs',
      () => {
        const raw = rawCatalog();
        raw.providers.push({ ...raw.providers[0]!, models: [...raw.providers[0]!.models] });
        return raw;
      },
    ],
    [
      'duplicate model identities',
      () => {
        const raw = rawCatalog();
        raw.providers[0]!.models.push({ ...raw.providers[0]!.models[0]! });
        return raw;
      },
    ],
    ['malformed required identities', () => rawCatalog({ current: { provider: '', model: 'x' } })],
  ])('rejects %s instead of committing a partial authority', (_label, makeRaw) => {
    expect(() => projectOriaCoreModelCatalog(makeRaw())).toThrow(/catalog|identity|duplicate/i);
  });

  it('keeps listing options when the current identity is missing and marks it unavailable', () => {
    const projected = projectOriaCoreModelCatalog(
      rawCatalog({ current: { provider: 'anthropic', model: 'not-in-catalog' } })
    );
    expect(projected.current).toEqual({ provider: 'anthropic', model: 'not-in-catalog' });
    expect(projected.providers.map((provider) => provider.slug)).toEqual([
      'anthropic',
      'local',
      'openrouter',
    ]);
    const currentProvider = projected.providers.find((provider) => provider.current);
    expect(currentProvider?.slug).toBe('anthropic');
    expect(currentProvider?.configured).toBe(true);
    const missing = currentProvider?.models.find((model) => model.model === 'not-in-catalog');
    expect(missing).toMatchObject({
      provider: 'anthropic',
      model: 'not-in-catalog',
      warning: 'Unavailable in the current catalog',
    });
    expect(
      hasOriaCoreModelIdentity(projected, { provider: 'anthropic', model: 'claude-opus-4-6' })
    ).toBe(true);
    expect(
      hasOriaCoreModelIdentity(projected, { provider: 'anthropic', model: 'not-in-catalog' })
    ).toBe(true);
  });

  it('synthesizes an unavailable provider when the current identity belongs to a missing provider', () => {
    const projected = projectOriaCoreModelCatalog(
      rawCatalog({ current: { provider: 'ghost-lab', model: 'custom-mid' } })
    );
    const currentProvider = projected.providers.find((provider) => provider.current);
    expect(currentProvider).toMatchObject({
      slug: 'ghost-lab',
      source: 'local',
      configured: false,
      authenticated: false,
      available: false,
      current: true,
      warning: 'Unavailable in the current catalog',
    });
    expect(currentProvider?.models).toEqual([
      expect.objectContaining({
        provider: 'ghost-lab',
        model: 'custom-mid',
        warning: 'Unavailable in the current catalog',
      }),
    ]);
    expect(projected.providers.filter((provider) => provider.current)).toHaveLength(1);
    expect(projected.providers.some((provider) => provider.slug === 'anthropic')).toBe(true);
  });

  it('keeps listing options when an optional identity is missing and marks it unavailable', () => {
    const projected = projectOriaCoreModelCatalog(
      rawCatalog({ deferred: { provider: 'anthropic', model: 'not-in-catalog' } })
    );
    expect(projected.deferred).toEqual({ provider: 'anthropic', model: 'not-in-catalog' });
    const deferred = projected.providers[0]?.models.find(
      (model) => model.model === 'not-in-catalog'
    );
    expect(deferred?.warning).toBe('Unavailable in the current catalog');
    expect(projected.current).toEqual({ provider: 'anthropic', model: 'claude-opus-4-6' });
    expect(projected.providers.find((provider) => provider.current)?.slug).toBe('anthropic');
  });

  it('rejects application-private compatible-provider identities before they can be choices', () => {
    const privateProvider = 'openai-compatible-1784802071250';
    const raw = rawCatalog();
    raw.providers[2] = {
      ...raw.providers[2]!,
      slug: privateProvider,
      models: raw.providers[2]!.models.map((model) => ({ ...model, provider: privateProvider })),
    };

    expect(() => projectOriaCoreModelCatalog(raw)).toThrow(/private|canonical/i);
    expect(
      hasOriaCoreModelIdentity(projectOriaCoreModelCatalog(rawCatalog()), {
        provider: privateProvider,
        model: 'mimo-v2.5',
      })
    ).toBe(false);
  });

  it('exposes stand-in availability by marker and blocks stand-in selection while keeping membership', () => {
    const projected = projectOriaCoreModelCatalog(
      rawCatalog({ current: { provider: 'anthropic', model: 'not-in-catalog' } })
    );
    const anthropic = projected.providers.find((provider) => provider.slug === 'anthropic');
    const standIn = anthropic?.models.find((model) => model.model === 'not-in-catalog');
    const expensiveReal = anthropic?.models.find((model) => model.model === 'claude-opus-4-6');
    expect(standIn).toBeDefined();
    expect(expensiveReal).toBeDefined();

    expect(isUnavailableCatalogStandIn(standIn!)).toBe(true);
    // A real model with an ordinary cost warning is not a stand-in.
    expect(isUnavailableCatalogStandIn(expensiveReal!)).toBe(false);
    expect(
      isSelectableOriaCoreModelIdentity(projected, {
        provider: 'anthropic',
        model: 'not-in-catalog',
      })
    ).toBe(false);
    expect(
      hasOriaCoreModelIdentity(projected, { provider: 'anthropic', model: 'not-in-catalog' })
    ).toBe(true);
    expect(
      isSelectableOriaCoreModelIdentity(projected, {
        provider: 'anthropic',
        model: 'claude-opus-4-6',
      })
    ).toBe(true);
    expect(
      isSelectableOriaCoreModelIdentity(projected, {
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
      })
    ).toBe(true);
  });

  it('marks a synthesized missing-provider stand-in unavailable and unselectable on both levels', () => {
    const projected = projectOriaCoreModelCatalog(
      rawCatalog({ current: { provider: 'ghost-lab', model: 'custom-mid' } })
    );
    const ghost = projected.providers.find((provider) => provider.slug === 'ghost-lab');
    expect(ghost).toBeDefined();

    expect(isUnavailableCatalogStandIn(ghost!)).toBe(true);
    expect(isUnavailableCatalogStandIn(ghost!.models[0]!)).toBe(true);
    expect(
      isSelectableOriaCoreModelIdentity(projected, { provider: 'ghost-lab', model: 'custom-mid' })
    ).toBe(false);
    expect(
      hasOriaCoreModelIdentity(projected, { provider: 'ghost-lab', model: 'custom-mid' })
    ).toBe(true);
  });

  it('gates selection on configured membership and canonical outbound identities', () => {
    const projected = projectOriaCoreModelCatalog(rawCatalog());

    // Real model on an unconfigured provider stays listed but not submittable.
    expect(
      isSelectableOriaCoreModelIdentity(projected, {
        provider: 'openrouter',
        model: 'meta-llama/llama-4',
      })
    ).toBe(false);
    expect(
      isSelectableOriaCoreModelIdentity(projected, {
        provider: 'openai-compatible-1784802071250',
        model: 'mimo-v2.5',
      })
    ).toBe(false);
    expect(
      isSelectableOriaCoreModelIdentity(projected, { provider: 'local', model: 'qwen3' })
    ).toBe(true);
  });
});
