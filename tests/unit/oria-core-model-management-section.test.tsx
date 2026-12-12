import { act, create, type HostNode, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OriaCoreModelManagementSection } from '../../src/features/model-management/ui/OriaCoreModelManagementSection';
import type { OriaCoreModelCatalogController } from '../../src/modules/oria-shell';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';

type PublicOriaCoreModelCatalog = Awaited<ReturnType<ElectronAPI['oriaCore']['listModelOptions']>>;
type PublicOriaCoreModelProvider = PublicOriaCoreModelCatalog['providers'][number];
type PublicOriaCoreModelOption = PublicOriaCoreModelCatalog['providers'][number]['models'][number];
type PublicOriaCoreProviderTestResult = Awaited<
  ReturnType<ElectronAPI['oriaCore']['testModelProvider']>
>;

function clickEvent() {
  return { stopPropagation: vi.fn() };
}

function model(
  provider: string,
  id: string,
  overrides: Partial<PublicOriaCoreModelOption> = {}
): PublicOriaCoreModelOption {
  return {
    provider,
    model: id,
    name: id,
    featured: false,
    supportsFast: false,
    supportsReasoning: false,
    contextWindow: null,
    inputPrice: null,
    outputPrice: null,
    warning: null,
    ...overrides,
  };
}

function provider(
  slug: string,
  overrides: Partial<PublicOriaCoreModelProvider> = {}
): PublicOriaCoreModelProvider {
  return {
    slug,
    name: slug,
    source: 'builtin',
    configured: true,
    authenticated: true,
    available: true,
    current: false,
    userDefined: false,
    authKind: 'api_key',
    warning: null,
    models: [model(slug, `${slug}-model`)],
    ...overrides,
  };
}

function providerTestResult(
  provider: string,
  overrides: Partial<PublicOriaCoreProviderTestResult> = {}
): PublicOriaCoreProviderTestResult {
  return {
    provider,
    ok: true,
    reachable: true,
    authenticated: true,
    message: null,
    checkedAt: '2026-08-22T04:05:06.000Z',
    ...overrides,
  };
}

function catalog(): PublicOriaCoreModelCatalog {
  return {
    profile: 'qa',
    current: { provider: 'anthropic', model: 'claude-default' },
    sessionCurrent: { provider: 'anthropic', model: 'claude-session' },
    deferred: { provider: 'anthropic', model: 'claude-next' },
    refreshedAt: '2026-08-16T04:05:06.000Z',
    providers: [
      provider('anthropic', {
        name: 'Anthropic',
        current: true,
        models: [
          model('anthropic', 'claude-default', { name: 'Claude Default' }),
          model('anthropic', 'claude-session', { name: 'Claude Session' }),
        ],
      }),
      provider('local-runtime', {
        name: 'Local Runtime',
        source: 'local',
        authKind: 'local',
      }),
      provider('custom-edge', {
        name: 'Custom Edge',
        source: 'custom',
        userDefined: true,
        customConfig: {
          baseUrl: 'https://canonical.example/v1',
          apiMode: 'anthropic_messages',
          defaultModel: 'a-model',
          models: ['z-model', 'a-model'],
          discovery: true,
        },
        models: [
          model('custom-edge', 'z-model', { name: 'Zulu Model' }),
          model('custom-edge', 'a-model', { name: 'Alpha Model' }),
        ],
      }),
    ],
  };
}

function controller(
  overrides: Partial<OriaCoreModelCatalogController> = {}
): OriaCoreModelCatalogController {
  let value!: OriaCoreModelCatalogController;
  value = {
    catalog: catalog(),
    availableProviders: [
      provider('unconfigured-first', {
        name: 'Unconfigured First',
        configured: false,
        authenticated: false,
        available: false,
        authKind: 'api_key',
      }),
    ],
    stale: false,
    loading: false,
    mutation: {
      operation: null,
      pending: false,
      error: null,
      refreshError: null,
      authProvider: null,
      authAttempt: null,
      authStatus: null,
    },
    error: null,
    refresh: vi.fn(async () => 'committed'),
    loadAvailableProviders: vi.fn(async () => undefined),
    loadProfileProviders: vi.fn(async () => [provider('source-first')]),
    loadAdvancedModelSettings: vi.fn(async () => ({
      profile: 'qa',
      auxiliary: { main: { provider: 'anthropic', model: 'claude-default' }, tasks: [] },
      moa: {
        defaultPreset: 'default',
        activePreset: 'default',
        presetCount: 1,
        enabledPresetCount: 1,
        defaultPresetComplete: true,
        enabled: true,
        aggregator: { provider: 'anthropic', model: 'claude-default' },
        referenceModelCount: 0,
      },
    })),
    setAuxiliaryModel: vi.fn(async () => undefined),
    setModel: vi.fn(async (input) => ({
      ...input,
      deferred: false,
      confirmationRequired: false,
      confirmationMessage: null,
    })),
    saveModelProviderKey: vi.fn(async () => undefined),
    disconnectModelProvider: vi.fn(async () => undefined),
    startModelProviderAuth: vi.fn(async () => ({
      attemptId: 'attempt-1',
      kind: 'browser',
      authorizationUrl: 'https://auth.example/authorize',
      userCode: 'ABCD-EFGH',
      expiresAt: '2026-08-16T05:00:00.000Z',
    })),
    isModelProviderAuthAttemptCurrent: vi.fn(() => true),
    getModelProviderAuthStatus: vi.fn(async ({ attemptId }) => ({
      attemptId,
      status: 'pending',
    })),
    completeModelProviderAuth: vi.fn(async ({ attemptId }) => ({
      attemptId,
      status: 'connected',
    })),
    cancelModelProviderAuth: vi.fn(async () => undefined),
    testModelProvider: vi.fn(async ({ provider: slug }) => providerTestResult(slug)),
    testCustomModelProvider: vi.fn(async () => ({ ok: true, reachable: true, models: [] })),
    upsertCustomModelProvider: vi.fn(async () => provider('custom-edge')),
    preflightDeleteCustomModelProvider: vi.fn(async ({ provider: slug }) => ({
      provider: slug,
      profileDefault: true,
      sessionCount: 2,
      automationCount: 3,
      fallbackCount: 1,
      auxiliaryCount: 4,
      requiresConfirmation: true,
      revision: 'revision-1',
    })),
    deleteCustomModelProvider: vi.fn(async () => undefined),
    preflightCopyProfileModels: vi.fn(async ({ providers }) => ({
      providers: providers.map((slug) => ({
        provider: slug,
        ok: true,
        credentialEffect: 'requires_auth' as const,
      })),
      continuousSync: false,
    })),
    copyProfileModels: vi.fn(async ({ providers }) => ({
      providers: providers.map((slug) => ({
        provider: slug,
        ok: true,
        credentialEffect: 'requires_auth' as const,
      })),
      continuousSync: false,
    })),
    repairSessionModelIdentity: vi.fn(async () => ({
      status: 'repaired',
      profile: 'qa',
      sessionId: 'session-1',
      provider: 'anthropic',
      model: 'claude-default',
    })),
    cancelMutation: vi.fn(),
    ...overrides,
  };
  return value;
}

function providerDetailPanes(root: HostNode) {
  return root
    .findAllByType('div')
    .filter((node) => node.props['data-settings-editor-pane'] === 'details');
}

function renderedText(node: HostNode): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : renderedText(child)))
    .join('');
}

describe('OriaCoreModelManagementSection', () => {
  let renderer: RenderedTree | undefined;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', {
      electronAPI: {
        openExternalUrl: vi.fn(async () => ({ ok: true })),
        oriaCore: {
          describeProfile: vi.fn(async () => ({ reasoningEffort: 'medium' })),
          configureProfile: vi.fn(async () => ({ ok: true, applied: { reasoning: true } })),
        },
      },
      requestAnimationFrame: (callback: FrameRequestCallback) =>
        setTimeout(() => callback(performance.now()), 0),
      cancelAnimationFrame: (handle: number) => clearTimeout(handle),
    });
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.unstubAllGlobals();
  });

  function renderSection(
    value = controller(),
    options: {
      createRefValue?: import('test-renderer').CreateRefValue;
      language?: 'en' | 'zh';
      onDirtyChange?: (dirty: boolean) => void;
      selectedProfile?: string | null;
      focusedProvider?: string | null;
    } = {}
  ) {
    const language = options.language ?? 'en';
    act(() => {
      renderer = create(
        <OriaCoreModelManagementSection
          controller={value}
          language={language}
          labels={i18n[language]}
          selectedProfile={options.selectedProfile === undefined ? 'qa' : options.selectedProfile}
          focusedProvider={options.focusedProvider}

          onDirtyChange={options.onDirtyChange}
        />,
        options.createRefValue ? { createRefValue: options.createRefValue } : undefined
      );
    });
    return { controller: value, root: renderer!.root };
  }

  it('shows monochrome brand marks and the outlined custom provider glyph', () => {
    const value = controller();
    value.catalog = { ...catalog(), providers: [...catalog().providers, provider('xiaomi')] };
    const { root } = renderSection(value);
    const glyph = (slug: string, family: string) =>
      root
        .findByProps({ 'data-provider-option': slug })
        .findByProps({ 'data-provider-brand-glyph': family });
    expect(glyph('anthropic', 'anthropic').props.fill).toBe('currentColor');
    expect(glyph('xiaomi', 'xiaomi').props.width).toBe('16');
    const custom = glyph('custom-edge', 'custom');
    expect(custom.findByType('rect').props.stroke).toBe('currentColor');
    expect(custom.findAllByType('path').some((path) => path.props.stroke === 'currentColor')).toBe(
      true
    );
    expect(custom.findAllByType('text')).toHaveLength(0);
  });

  it('leads with the active default model and keeps provider configuration collapsed until selected', () => {
    const { root } = renderSection();
    const center = root.findByProps({ 'data-oria-core-model-center': true });
    expect(renderedText(center)).toContain('Anthropic');
    expect(renderedText(center)).toContain('Custom Edge');
    expect(renderedText(center)).toContain('Test all');
    expect(
      center.findAll(
        (node) => node.type === 'div' && node.props['data-settings-card'] === 'default'
      )
    ).toHaveLength(5);

    expect(renderedText(root.findByProps({ 'data-model-center-default': true }))).toContain(
      'Anthropic'
    );
    expect(renderedText(root.findByProps({ 'data-model-center-default': true }))).toContain(
      'claude-default'
    );
    expect(root.findAllByProps({ 'data-model-option': 'claude-default' })).toHaveLength(0);
    expect(providerDetailPanes(root)).toHaveLength(0);
    act(() => root.findByProps({ 'data-provider-option': 'custom-edge' }).props.onClick());
    expect(root.findByProps({ 'aria-label': 'z-model' }).props.checked).toBe(true);
    expect(providerDetailPanes(root)).toHaveLength(1);
    act(() => root.findByProps({ 'data-provider-option': 'anthropic' }).props.onClick());
    expect(root.findAllByProps({ 'aria-label': 'z-model' })).toHaveLength(0);
    expect(providerDetailPanes(root)).toHaveLength(1);
  });

  it('shows only configured providers and loads other providers in the add dialog', async () => {
    const value = controller();
    const { root } = renderSection(value);
    expect(root.findAllByProps({ 'data-provider-option': 'unconfigured-first' })).toHaveLength(0);
    expect(value.loadAvailableProviders).not.toHaveBeenCalled();
    await act(async () =>
      root.findByProps({ 'data-model-center-add-provider': true }).props.onClick()
    );
    expect(value.loadAvailableProviders).toHaveBeenCalledOnce();
    expect(root.findByProps({ 'data-model-center-add-panel': true })).toBeTruthy();
    expect(
      root.findByProps({ 'data-available-provider-option': 'unconfigured-first' })
    ).toBeTruthy();
  });

  it('deduplicates provider metadata with configured catalog identity taking precedence', () => {
    const value = controller({
      availableProviders: [
        provider('anthropic', { name: 'Old unconfigured metadata', configured: false }),
      ],
    });
    const { root } = renderSection(value);
    expect(
      root.findAll(
        (node) => node.type === 'button' && node.props['data-provider-option'] === 'anthropic'
      )
    ).toHaveLength(1);
    expect(renderedText(root.findByProps({ 'data-provider-option': 'anthropic' }))).toContain(
      '2 models'
    );
    expect(renderedText(root.findByProps({ 'data-provider-option': 'anthropic' }))).not.toContain(
      'Old unconfigured metadata'
    );
  });

  it('starts an unconfigured OAuth provider from its inline panel and keeps that panel selected', async () => {
    const value = controller({
      availableProviders: [
        provider('oauth-new', { configured: false, authenticated: false, authKind: 'oauth' }),
      ],
    });
    const { root } = renderSection(value);
    act(() => root.findByProps({ 'data-model-center-add-provider': true }).props.onClick());
    act(() => root.findByProps({ 'data-available-provider-option': 'oauth-new' }).props.onClick());
    await act(async () =>
      root.findByProps({ 'data-model-center-oauth-start': true }).props.onClick()
    );
    expect(value.startModelProviderAuth).toHaveBeenCalledWith({ provider: 'oauth-new' });
    expect(window.electronAPI.openExternalUrl).toHaveBeenCalledWith(
      'https://auth.example/authorize'
    );
    expect(root.findAllByProps({ 'data-model-center-add-panel': true })).toHaveLength(1);
    expect(root.findAllByProps({ 'data-provider-option': 'oauth-new' })).toHaveLength(0);
    expect(root.findByProps({ 'data-model-center-oauth-start': true })).toBeTruthy();
  });

  it('omits the Profile switcher and tests the current default independently of the open provider', async () => {
    const { root, controller: value } = renderSection(controller(), { selectedProfile: null });
    expect(root.findAllByProps({ id: 'oria-core-model-profile' })).toHaveLength(0);
    act(() => root.findByProps({ 'data-provider-option': 'custom-edge' }).props.onClick());
    await act(async () =>
      root.findByProps({ 'data-model-center-test-default': true }).props.onClick()
    );
    expect(value.testModelProvider).toHaveBeenCalledWith({ provider: 'anthropic' });
  });

  it('loads auxiliary settings only from the quiet advanced disclosure for the selected Profile', async () => {
    const { root, controller: value } = renderSection();
    expect(value.loadAdvancedModelSettings).not.toHaveBeenCalled();
    const advanced = root.findByProps({ 'data-oria-core-advanced-model-settings': true });
    expect(advanced.props.open).not.toBe(true);
    await act(async () => advanced.props.onToggle({ currentTarget: { open: true } }));
    expect(value.loadAdvancedModelSettings).toHaveBeenCalledWith('qa');
    expect(advanced.findAllByType('select')).toHaveLength(22);
    expect(root.findByProps({ id: 'oria-core-auxiliary-vision-model' }).props.value).toBe(
      'claude-default'
    );
  });

  it('uses the same one-step model chooser and keeps auxiliary routing outside the hero', async () => {
    const { root, controller: value } = renderSection();
    const card = root.findByProps({ 'data-model-routing': true });
    expect(card.findAllByProps({ 'data-oria-core-advanced-model-settings': true })).toHaveLength(0);
    expect(root.findByProps({ 'data-oria-core-advanced-model-settings': true }).props.open).toBe(
      false
    );
    expect(card.findAllByType('select')).toHaveLength(0);
    act(() => root.findByProps({ 'data-model-center-change-model': true }).props.onClick());
    expect(root.findByProps({ role: 'menu' }).props.className).toContain('w-[340px]');
    await act(async () =>
      root
        .findByProps({ 'data-oria-core-model-option': 'custom-edge\u0000z-model' })
        .props.onClick()
    );
    expect(value.setModel).toHaveBeenLastCalledWith({
      provider: 'custom-edge',
      model: 'z-model',
      scope: 'profile',
    });
  });

  it('keeps unavailable saved routing visible and ignores late main-model confirmations after a Profile switch', async () => {
    let resolve!: (result: Awaited<ReturnType<OriaCoreModelCatalogController['setModel']>>) => void;
    const value = controller({
      setModel: vi.fn(
        () =>
          new Promise((complete) => {
            resolve = complete;
          })
      ),
    });
    const { root } = renderSection(value);
    act(() => root.findByProps({ 'data-model-center-change-model': true }).props.onClick());
    act(() =>
      root
        .findByProps({ 'data-oria-core-model-option': 'custom-edge\u0000z-model' })
        .props.onClick()
    );
    const next = controller({
      catalog: {
        ...catalog(),
        profile: 'writer',
        current: { provider: 'removed-provider', model: 'removed-model' },
      },
    });
    await act(async () =>
      renderer!.update(
        <OriaCoreModelManagementSection
          controller={next}
          language="en"
          labels={i18n.en}
          selectedProfile="writer"
        />
      )
    );
    await act(async () => {
      resolve({
        provider: 'custom-edge',
        model: 'z-model',
        scope: 'profile',
        deferred: false,
        confirmationRequired: true,
        confirmationMessage: 'Old expensive model',
      });
      await Promise.resolve();
    });
    expect(root.findAllByProps({ role: 'alertdialog' })).toHaveLength(0);
    const card = root.findByProps({ 'data-model-routing': true });
    expect(renderedText(card)).toContain('removed-provider · Unavailable');
    expect(renderedText(card)).toContain('removed-model');
  });

  it.each([
    [
      'zh',
      [
        '视觉理解',
        '网页提取',
        '上下文压缩',
        '技能中心',
        '安全审批',
        'MCP 工具',
        '标题生成',
        '需求分流',
        '看板拆解',
        '角色描述',
        '记忆整理',
      ],
    ],
    [
      'en',
      [
        'Vision',
        'Web extract',
        'Context compression',
        'Skills hub',
        'Safety approval',
        'MCP tools',
        'Title generation',
        'Triage & spec',
        'Task decomposer',
        'Profile describer',
        'Memory curator',
      ],
    ],
  ] as const)(
    'localizes all eleven auxiliary routes in %s even without overrides',
    async (language, labels) => {
      const { root } = renderSection(controller(), { language });
      const disclosure = root.findByProps({ 'data-oria-core-advanced-model-settings': true });
      await act(async () => disclosure.props.onToggle({ currentTarget: { open: true } }));
      const rows = disclosure.findAll(
        (node) => typeof node.type === 'string' && node.props['data-auxiliary-model-task']
      );
      expect(rows).toHaveLength(11);
      labels.forEach((label, index) => expect(renderedText(rows[index]!)).toContain(label));
      expect(disclosure.findAllByType('select')).toHaveLength(22);
      for (const key of [
        'web_extract',
        'skills_hub',
        'title_generation',
        'triage_specifier',
        'kanban_decomposer',
        'profile_describer',
      ])
        expect(renderedText(disclosure)).not.toContain(key);
      expect(root.findByProps({ id: 'oria-core-auxiliary-vision-provider' }).props.value).toBe('');
      expect(root.findByProps({ id: 'oria-core-auxiliary-vision-model' }).props.disabled).toBe(
        true
      );
    }
  );

  it.each(['zh', 'en'] as const)(
    'normalizes eleven wire auto routes and the persisted Auto-clear receipt in %s',
    async (language) => {
      const value = controller();
      const settings = await value.loadAdvancedModelSettings('qa');
      const tasks = [
        'vision',
        'web_extract',
        'compression',
        'skills_hub',
        'approval',
        'mcp',
        'title_generation',
        'triage_specifier',
        'kanban_decomposer',
        'profile_describer',
        'curator',
      ];
      // model.advanced returns every known task, including implicit provider:auto routes.
      settings.auxiliary.tasks = tasks.map((task) => ({
        task,
        provider: 'auto',
        model: '',
        baseUrl: '',
      }));
      value.loadAdvancedModelSettings = vi.fn(async () => settings);
      value.setAuxiliaryModel = vi.fn(async ({ task, provider, model }) => {
        // The runtime writer persists Auto as provider:auto/model:'' rather than dropping the task.
        settings.auxiliary.tasks = settings.auxiliary.tasks.map((route) =>
          route.task === task
            ? { ...route, provider: provider ?? 'auto', model: model ?? '' }
            : route
        );
      });
      const { root } = renderSection(value, { language });
      const disclosure = root.findByProps({ 'data-oria-core-advanced-model-settings': true });
      await act(async () => disclosure.props.onToggle({ currentTarget: { open: true } }));
      const field = (task: string, suffix: string) =>
        root
          .findAllByType('select')
          .find((node) => node.props.id === `oria-core-auxiliary-${task}-${suffix}`)!;
      const autoLabel = language === 'zh' ? '自动（跟随主模型）' : 'Auto (follow main)';
      const expectAuto = (task: string) => {
        const providerSelect = field(task, 'provider');
        expect(providerSelect.props.value).toBe('');
        expect(
          renderedText(
            providerSelect.findAllByType('option').find((option) => option.props.value === '')!
          )
        ).toBe(autoLabel);
        expect(
          providerSelect.findAllByType('option').some((option) => option.props.value === 'auto')
        ).toBe(false);
        expect(renderedText(providerSelect)).not.toMatch(/auto \(unavailable\)|auto \(不可用\)/u);
        expect(field(task, 'model').props.disabled).toBe(true);
        expect(field(task, 'model').props.value).toBe('claude-default');
      };
      expect(disclosure.findAllByType('select')).toHaveLength(22);
      tasks.forEach(expectAuto);
      await act(async () =>
        field('vision', 'provider').props.onChange({ target: { value: 'custom-edge' } })
      );
      expect(field('vision', 'provider').props.value).toBe('custom-edge');
      expect(field('vision', 'model').props.disabled).toBe(false);
      await act(async () => field('vision', 'provider').props.onChange({ target: { value: '' } }));
      expect(value.setAuxiliaryModel).toHaveBeenLastCalledWith({
        task: 'vision',
        provider: null,
        model: null,
      });
      expect(settings.auxiliary.tasks.find((task) => task.task === 'vision')).toMatchObject({
        provider: 'auto',
        model: '',
      });
      expect(value.loadAdvancedModelSettings).toHaveBeenCalledTimes(3);
      tasks.forEach(expectAuto);
    }
  );

  it.each(['', 'main'])('normalizes the %j follow-main provider sentinel', async (provider) => {
    const value = controller();
    const settings = await value.loadAdvancedModelSettings('qa');
    settings.auxiliary.tasks = [{ task: 'vision', provider, model: 'claude-default', baseUrl: '' }];
    value.loadAdvancedModelSettings = vi.fn(async () => settings);
    const { root } = renderSection(value);
    await act(async () =>
      root
        .findByProps({ 'data-oria-core-advanced-model-settings': true })
        .props.onToggle({ currentTarget: { open: true } })
    );
    expect(root.findByProps({ id: 'oria-core-auxiliary-vision-provider' }).props.value).toBe('');
    expect(root.findByProps({ id: 'oria-core-auxiliary-vision-model' }).props.disabled).toBe(true);
  });

  it('edits provider and model routes, reloads persisted settings, and clears an override with Auto', async () => {
    const value = controller();
    const settings = await value.loadAdvancedModelSettings('qa');
    vi.mocked(value.loadAdvancedModelSettings).mockClear();
    value.loadAdvancedModelSettings = vi.fn(async () => settings);
    value.setAuxiliaryModel = vi.fn(async ({ task, provider, model }) => {
      settings.auxiliary.tasks = provider && model ? [{ task, provider, model, baseUrl: '' }] : [];
    });
    const { root } = renderSection(value);
    await act(async () =>
      root
        .findByProps({ 'data-oria-core-advanced-model-settings': true })
        .props.onToggle({ currentTarget: { open: true } })
    );
    const field = (suffix: string) =>
      root
        .findAllByType('select')
        .find((node) => node.props.id === `oria-core-auxiliary-vision-${suffix}`)!;
    await act(async () => field('provider').props.onChange({ target: { value: 'custom-edge' } }));
    expect(value.setAuxiliaryModel).toHaveBeenLastCalledWith({
      task: 'vision',
      provider: 'custom-edge',
      model: 'z-model',
    });
    expect(field('model').props.value).toBe('z-model');
    expect(field('model').props.disabled).toBe(false);
    expect(
      field('model')
        .findAllByType('option')
        .map((option) => option.props.value)
    ).toEqual(['', 'z-model', 'a-model']);
    await act(async () => field('model').props.onChange({ target: { value: 'a-model' } }));
    expect(value.setAuxiliaryModel).toHaveBeenLastCalledWith({
      task: 'vision',
      provider: 'custom-edge',
      model: 'a-model',
    });
    await act(async () => field('provider').props.onChange({ target: { value: '' } }));
    expect(value.setAuxiliaryModel).toHaveBeenLastCalledWith({
      task: 'vision',
      provider: null,
      model: null,
    });
    expect(field('model').props.disabled).toBe(true);
    expect(value.loadAdvancedModelSettings).toHaveBeenCalledTimes(4);
  });

  it('disables edits during a save, reports failure, and never leaks its receipt after a Profile switch', async () => {
    let reject!: (error: Error) => void;
    let saving = new Promise<void>((_resolve, rejectPromise) => {
      reject = rejectPromise;
    });
    const value = controller({ setAuxiliaryModel: vi.fn(() => saving) });
    const { root } = renderSection(value);
    await act(async () =>
      root
        .findByProps({ 'data-oria-core-advanced-model-settings': true })
        .props.onToggle({ currentTarget: { open: true } })
    );
    let pending!: Promise<void>;
    act(() => {
      pending = root
        .findByProps({ id: 'oria-core-auxiliary-vision-provider' })
        .props.onChange({ target: { value: 'custom-edge' } });
    });
    expect(root.findByProps({ id: 'oria-core-auxiliary-vision-provider' }).props.disabled).toBe(
      true
    );
    await act(async () => {
      reject(new Error('routing denied'));
      await pending;
    });
    expect(renderedText(root)).toContain('routing denied');
    expect(root.findByProps({ id: 'oria-core-auxiliary-vision-provider' }).props.disabled).toBe(
      false
    );
    saving = new Promise<void>((_resolve, rejectPromise) => {
      reject = rejectPromise;
    });
    act(() => {
      pending = root
        .findByProps({ id: 'oria-core-auxiliary-vision-provider' })
        .props.onChange({ target: { value: 'custom-edge' } });
    });
    const next = controller({
      catalog: { ...catalog(), profile: 'writer' },
      loadAdvancedModelSettings: vi.fn(async () => ({
        ...(await value.loadAdvancedModelSettings('qa')),
        profile: 'writer',
      })),
    });
    await act(async () =>
      renderer!.update(
        <OriaCoreModelManagementSection
          controller={next}
          language="en"
          labels={i18n.en}
          selectedProfile="writer"
        />
      )
    );
    await act(async () => {
      reject(new Error('old Profile failed'));
      await pending;
    });
    expect(renderedText(root)).not.toContain('old Profile failed');
    expect(renderedText(root)).not.toContain('routing denied');
    expect(next.loadAdvancedModelSettings).toHaveBeenCalledWith('writer');
    expect(root.findByProps({ id: 'oria-core-auxiliary-vision-provider' }).props.disabled).toBe(
      false
    );
  });

  it('discards late auxiliary loading from the previous Profile', async () => {
    let resolve!: (
      settings: Awaited<ReturnType<OriaCoreModelCatalogController['loadAdvancedModelSettings']>>
    ) => void;
    const value = controller();
    const oldSettings = await value.loadAdvancedModelSettings('qa');
    oldSettings.auxiliary.tasks = [
      { task: 'vision', provider: 'custom-edge', model: 'a-model', baseUrl: '' },
    ];
    value.loadAdvancedModelSettings = vi.fn(
      () =>
        new Promise((complete) => {
          resolve = complete;
        })
    );
    const { root } = renderSection(value);
    act(() =>
      root
        .findByProps({ 'data-oria-core-advanced-model-settings': true })
        .props.onToggle({ currentTarget: { open: true } })
    );
    const next = controller({
      catalog: { ...catalog(), profile: 'writer' },
      loadAdvancedModelSettings: vi.fn(async () => ({
        ...oldSettings,
        profile: 'writer',
        auxiliary: { ...oldSettings.auxiliary, tasks: [] },
      })),
    });
    await act(async () =>
      renderer!.update(
        <OriaCoreModelManagementSection
          controller={next}
          language="en"
          labels={i18n.en}
          selectedProfile="writer"
        />
      )
    );
    await act(async () => {
      resolve(oldSettings);
      await Promise.resolve();
    });
    expect(root.findByProps({ id: 'oria-core-auxiliary-vision-provider' }).props.value).toBe('');
    expect(root.findByProps({ id: 'oria-core-auxiliary-vision-provider' }).props.disabled).toBe(
      false
    );
  });

  it('persists only the supported reasoning efforts to the exact selected Profile', async () => {
    const value = controller();
    value.catalog!.providers[0]!.models[0] = model('anthropic', 'claude-default', {
      supportsReasoning: true,
      reasoningEfforts: ['low', 'medium', 'high'],
    });
    const { root } = renderSection(value);
    await act(async () => {
      await Promise.resolve();
    });
    expect(window.electronAPI.oriaCore.describeProfile).toHaveBeenCalledWith({ profile: 'qa' });
    const activeCard = root.findByProps({ 'data-model-center-default': true });
    const label = 'Default thinking effort (new conversations)';
    expect(renderedText(activeCard.findByProps({ title: label }))).toBe('Reasoning');
    expect(activeCard.findByProps({ 'data-model-reasoning-track': true }).props['aria-label']).toBe(
      label
    );
    expect(
      root.findByProps({ 'data-model-reasoning-effort': 'medium' }).props['aria-pressed']
    ).toBe(true);
    await act(async () =>
      root.findByProps({ 'data-model-reasoning-effort': 'high' }).props.onClick()
    );
    expect(window.electronAPI.oriaCore.configureProfile).toHaveBeenCalledWith({
      profile: 'qa',
      reasoningEffort: 'high',
    });
    expect(root.findByProps({ 'data-model-reasoning-effort': 'high' }).props['aria-pressed']).toBe(
      true
    );
    expect(root.findAllByProps({ 'data-model-reasoning-effort': 'ultra' })).toHaveLength(0);
  });

  it('keeps the last confirmed effort when the Profile writer rejects a change', async () => {
    const value = controller();
    value.catalog!.providers[0]!.models[0] = model('anthropic', 'claude-default', {
      supportsReasoning: true,
      reasoningEfforts: ['low', 'medium', 'high'],
    });
    vi.mocked(window.electronAPI.oriaCore.configureProfile).mockResolvedValue({
      ok: false,
      applied: { reasoning: false },
    });
    const { root } = renderSection(value);
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () =>
      root.findByProps({ 'data-model-reasoning-effort': 'high' }).props.onClick()
    );
    expect(
      root.findByProps({ 'data-model-reasoning-effort': 'medium' }).props['aria-pressed']
    ).toBe(true);
    expect(renderedText(root)).toContain('Default thinking effort was not saved');
  });

  it('saves a custom provider API key from its single expanded panel and clears the secret', async () => {
    const secretInput = { value: 'test-secret' };
    const value = controller({ saveModelProviderKey: vi.fn(async (request) => request.clear()) });
    const { root } = renderSection(value, {
      createRefValue: (element) =>
        (element.props as Record<string, unknown>)['data-model-center-api-key'] ? secretInput : {},
    });
    act(() => root.findByProps({ 'data-provider-option': 'custom-edge' }).props.onClick());
    expect(renderedText(root)).toContain('https://canonical.example/v1');
    await act(async () => root.findByProps({ 'data-model-center-save-key': true }).props.onClick());
    expect(value.saveModelProviderKey).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'custom-edge', apiKey: 'test-secret' })
    );
    expect(secretInput.value).toBe('');
    expect(providerDetailPanes(root)).toHaveLength(1);
  });

  it('honors a changed composer provider focus without requiring a Profile switch', () => {
    const value = controller();
    const { root } = renderSection(value);
    act(() =>
      renderer!.update(
        <OriaCoreModelManagementSection
          controller={value}
          language="en"
          labels={i18n.en}
          selectedProfile="qa"
          focusedProvider="custom-edge"
        />
      )
    );
    expect(root.findByProps({ 'data-provider-option': 'custom-edge' }).props['aria-expanded']).toBe(
      true
    );
    expect(root.findAllByProps({ 'aria-label': 'z-model' })).toHaveLength(1);
    expect(root.findByProps({ 'data-provider-option': 'anthropic' }).props['aria-expanded']).toBe(
      false
    );
  });

  it('does not open an OAuth URL returned after the owning Profile has changed', async () => {
    let resolveAuth!: (
      value: Awaited<ReturnType<OriaCoreModelCatalogController['startModelProviderAuth']>>
    ) => void;
    const value = controller({
      startModelProviderAuth: vi.fn(
        () =>
          new Promise<
            Awaited<ReturnType<OriaCoreModelCatalogController['startModelProviderAuth']>>
          >((resolve) => {
            resolveAuth = resolve;
          })
      ),
    });
    value.catalog!.providers[0] = provider('anthropic', { authKind: 'oauth' });
    const { root } = renderSection(value);
    act(() => root.findByProps({ 'data-provider-option': 'anthropic' }).props.onClick());
    act(() => root.findByProps({ 'data-model-center-oauth-start': true }).props.onClick());
    act(() =>
      renderer!.update(
        <OriaCoreModelManagementSection
          controller={{ ...value, catalog: { ...value.catalog!, profile: 'other' } }}
          language="en"
          labels={i18n.en}
          selectedProfile="other"
        />
      )
    );
    await act(async () =>
      resolveAuth({
        attemptId: 'old',
        kind: 'browser',
        authorizationUrl: 'https://auth.example/old',
        userCode: null,
        expiresAt: '2026-11-28T09:00:00Z',
      })
    );
    expect(window.electronAPI.openExternalUrl).not.toHaveBeenCalled();
  });

  it('uses the shared provider card boundary without an orphaned inner separator', () => {
    const { root } = renderSection();
    const surface = root.findByProps({ 'data-model-provider-surface': true });
    const surfaceClass = surface.props.className ?? '';

    expect(surfaceClass).not.toContain('border-t');
    expect(surfaceClass).not.toContain('pt-4');
    expect(surfaceClass).not.toContain('rounded-[16px]');
    expect(surfaceClass).not.toContain('bg-panel');
  });

  it('toggles an expanded provider with mouse, Enter, and Space while keeping aria-expanded in sync', () => {
    const { root } = renderSection();
    act(() => root.findByProps({ 'data-provider-option': 'anthropic' }).props.onClick());
    const header = root.findByProps({ 'data-provider-option': 'anthropic' });

    expect(header.props['aria-expanded']).toBe(true);
    act(() => header.props.onClick());
    expect(root.findByProps({ 'data-provider-option': 'anthropic' }).props['aria-expanded']).toBe(
      false
    );
    expect(root.findAllByProps({ 'data-model-option': 'claude-default' })).toHaveLength(0);

    act(() => root.findByProps({ 'data-provider-option': 'anthropic' }).props.onClick());
    expect(root.findByProps({ 'data-provider-option': 'anthropic' }).props['aria-expanded']).toBe(
      true
    );

    const enter = { key: 'Enter', preventDefault: vi.fn() };
    act(() => root.findByProps({ 'data-provider-option': 'anthropic' }).props.onKeyDown(enter));
    expect(enter.preventDefault).toHaveBeenCalledOnce();
    expect(root.findByProps({ 'data-provider-option': 'anthropic' }).props['aria-expanded']).toBe(
      false
    );

    const space = { key: ' ', preventDefault: vi.fn() };
    act(() => root.findByProps({ 'data-provider-option': 'anthropic' }).props.onKeyDown(space));
    expect(space.preventDefault).toHaveBeenCalledOnce();
    expect(root.findByProps({ 'data-provider-option': 'anthropic' }).props['aria-expanded']).toBe(
      true
    );
  });

  it('tests saved built-in and custom providers through their exact configured slugs', async () => {
    const testModelProvider = vi.fn(async ({ provider: slug }) => providerTestResult(slug));
    const value = controller({ testModelProvider });
    const { root } = renderSection(value);

    await act(async () =>
      root
        .findByProps({ 'data-model-center-test-configured-provider': 'anthropic' })
        .props.onClick(clickEvent())
    );
    await act(async () =>
      root
        .findByProps({ 'data-model-center-test-configured-provider': 'custom-edge' })
        .props.onClick(clickEvent())
    );

    expect(testModelProvider).toHaveBeenNthCalledWith(1, { provider: 'anthropic' });
    expect(testModelProvider).toHaveBeenNthCalledWith(2, { provider: 'custom-edge' });
    expect(value.refresh).not.toHaveBeenCalled();
    expect(value.testCustomModelProvider).not.toHaveBeenCalled();
  });

  it('renders live health independently from stale catalog availability and credentials', async () => {
    const testModelProvider = vi.fn(async ({ provider: slug }) =>
      providerTestResult(slug, { authenticated: true, reachable: true, ok: true })
    );
    const value = controller({ testModelProvider });
    value.catalog!.providers[0] = provider('anthropic', {
      name: 'Anthropic',
      current: true,
      warning: 'Stale catalog warning',
      available: false,
      authenticated: false,
    });
    const { root } = renderSection(value);

    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'anthropic' }))).toBe(
      'Not tested'
    );

    await act(async () =>
      root
        .findByProps({ 'data-model-center-test-configured-provider': 'anthropic' })
        .props.onClick(clickEvent())
    );

    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'anthropic' }))).toBe(
      'Reachable'
    );
    expect(
      root.findByProps({ 'data-model-provider-health-dot': 'anthropic' }).props.className
    ).toContain('bg-success');
    expect(
      root.findByProps({ 'data-model-provider-catalog-warning': 'anthropic' }).props.title
    ).toBe('Stale catalog warning');
  });

  it('shows Testing then localized Unreachable with a secondary diagnostic for a failed receipt', async () => {
    let resolveTest!: (result: PublicOriaCoreProviderTestResult) => void;
    const value = controller({
      testModelProvider: vi.fn(
        () =>
          new Promise<PublicOriaCoreProviderTestResult>((resolve) => {
            resolveTest = resolve;
          })
      ),
    });
    const { root } = renderSection(value);

    act(() =>
      root
        .findByProps({ 'data-model-center-test-configured-provider': 'anthropic' })
        .props.onClick(clickEvent())
    );
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'anthropic' }))).toBe(
      'Testing'
    );
    expect(
      root.findByProps({ 'data-model-center-test-configured-provider': 'anthropic' }).props.disabled
    ).toBe(true);

    await act(async () =>
      resolveTest(
        providerTestResult('anthropic', {
          ok: false,
          reachable: false,
          authenticated: false,
          message: 'Saved credential\u0000was rejected.',
        })
      )
    );

    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'anthropic' }))).toBe(
      'Unreachable'
    );
    expect(root.findByProps({ 'data-model-provider-health': 'anthropic' }).props.title).toContain(
      'Saved credential was rejected.'
    );
    expect(
      root.findByProps({ 'data-model-provider-health-dot': 'anthropic' }).props.className
    ).toContain('bg-danger');
  });

  it('clears and ignores a live receipt when the selected Agent authority changes', async () => {
    let resolveTest!: (result: PublicOriaCoreProviderTestResult) => void;
    const value = controller({
      testModelProvider: vi.fn(
        () =>
          new Promise<PublicOriaCoreProviderTestResult>((resolve) => {
            resolveTest = resolve;
          })
      ),
    });
    const { root } = renderSection(value);

    act(() =>
      root
        .findByProps({ 'data-model-center-test-configured-provider': 'anthropic' })
        .props.onClick(clickEvent())
    );
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'anthropic' }))).toBe(
      'Testing'
    );

    value.catalog = { ...value.catalog!, profile: 'work' };
    act(() => {
      renderer!.update(
        <OriaCoreModelManagementSection
          controller={value}
          language="en"
          labels={i18n.en}
          selectedProfile="work"
        />
      );
    });
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'anthropic' }))).toBe(
      'Not tested'
    );

    await act(async () => resolveTest(providerTestResult('anthropic')));
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'anthropic' }))).toBe(
      'Not tested'
    );
  });

  it('rejects an in-flight receipt but preserves settled receipts when the same Agent catalog is replaced', async () => {
    let resolveCustomTest!: (result: PublicOriaCoreProviderTestResult) => void;
    const value = controller({
      testModelProvider: vi.fn(({ provider: slug }) =>
        slug === 'custom-edge'
          ? new Promise<PublicOriaCoreProviderTestResult>((resolve) => {
              resolveCustomTest = resolve;
            })
          : Promise.resolve(providerTestResult(slug))
      ),
    });
    const { root } = renderSection(value);

    await act(async () =>
      root
        .findByProps({ 'data-model-center-test-configured-provider': 'anthropic' })
        .props.onClick(clickEvent())
    );
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'anthropic' }))).toBe(
      'Reachable'
    );

    act(() =>
      root
        .findByProps({ 'data-model-center-test-configured-provider': 'custom-edge' })
        .props.onClick(clickEvent())
    );
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'custom-edge' }))).toBe(
      'Testing'
    );

    value.catalog = {
      ...value.catalog!,
      providers: value.catalog!.providers.map((item) => ({ ...item })),
    };
    act(() => {
      renderer!.update(
        <OriaCoreModelManagementSection
          controller={value}
          language="en"
          labels={i18n.en}
          selectedProfile="qa"
        />
      );
    });
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'anthropic' }))).toBe(
      'Reachable'
    );
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'custom-edge' }))).toBe(
      'Not tested'
    );

    await act(async () => resolveCustomTest(providerTestResult('custom-edge')));
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'custom-edge' }))).toBe(
      'Not tested'
    );
  });

  it('keeps an unsaved custom-provider draft and dirty state when the same Agent catalog is replaced', async () => {
    const onDirtyChange = vi.fn();
    const value = controller();
    const { root } = renderSection(value, { onDirtyChange });

    await act(async () =>
      root
        .findByProps({ 'data-model-center-test-configured-provider': 'anthropic' })
        .props.onClick(clickEvent())
    );
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'anthropic' }))).toBe(
      'Reachable'
    );

    act(() => root.findByProps({ 'data-model-center-add-provider': true }).props.onClick());
    act(() =>
      root.findByProps({ 'data-model-center-create-custom-provider': true }).props.onClick()
    );
    act(() =>
      root
        .findByProps({ 'aria-label': 'Provider name' })
        .props.onChange({ target: { value: 'Unsaved Lab' } })
    );
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    value.catalog = {
      ...value.catalog!,
      providers: value.catalog!.providers.map((item) => ({ ...item })),
    };
    act(() => {
      renderer!.update(
        <OriaCoreModelManagementSection
          controller={value}
          language="en"
          labels={i18n.en}
          selectedProfile="qa"
          onDirtyChange={onDirtyChange}
        />
      );
    });

    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'anthropic' }))).toBe(
      'Reachable'
    );
    expect(root.findByProps({ 'data-model-center-custom-form': true })).toBeTruthy();
    expect(root.findByProps({ 'aria-label': 'Provider name' }).props.value).toBe('Unsaved Lab');
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  });

  it('uses no-credential and localized live-health labels from paired locale keys', async () => {
    const value = controller();
    value.catalog!.providers = [
      provider('local-no-auth', {
        name: 'Local No Auth',
        authKind: 'none',
        authenticated: false,
      }),
    ];

    const { root } = renderSection(value);
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'local-no-auth' }))).toBe(
      'Not tested'
    );

    act(() => {
      renderer!.update(
        <OriaCoreModelManagementSection
          controller={value}
          language="zh"
          labels={i18n.zh}
          selectedProfile="qa"
        />
      );
    });
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'local-no-auth' }))).toBe(
      '未测试'
    );
    await act(async () =>
      root
        .findByProps({ 'data-model-center-test-configured-provider': 'local-no-auth' })
        .props.onClick(clickEvent())
    );
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'local-no-auth' }))).toBe(
      '可连接'
    );
  });

  it('shows configured credential state instead of claiming credentials are unnecessary', () => {
    const value = controller();
    value.catalog!.providers = [
      provider('deepseek', { name: 'DeepSeek', authKind: 'api_key', authenticated: true }),
      provider('copilot', { name: 'GitHub Copilot', authKind: 'api_key', authenticated: true }),
    ];

    const { root } = renderSection(value);
    expect(renderedText(root)).not.toContain('No credential required');
    expect(root.findAllByProps({ 'data-model-center-clear-key': true })).toHaveLength(0);
    expect(root.findByProps({ 'data-model-center-delete-provider': 'copilot' }).props.title).toBe(
      'Delete'
    );

    act(() => {
      renderer!.update(
        <OriaCoreModelManagementSection
          controller={value}
          language="zh"
          labels={i18n.zh}
          selectedProfile="qa"
        />
      );
    });
    expect(root.findByProps({ 'data-model-center-delete-provider': 'copilot' }).props.title).toBe(
      '删除'
    );
  });

  it('opens the edit modal for an api_key provider with a replace-key input', () => {
    const value = controller();
    value.catalog!.providers = [
      provider('openai', { name: 'OpenAI', authKind: 'api_key', authenticated: true }),
    ];
    const { root } = renderSection(value);

    act(() =>
      root.findByProps({ 'data-model-center-edit-provider': 'openai' }).props.onClick(clickEvent())
    );
    expect(root.findAllByProps({ 'data-model-center-replace-key-input': true })).toHaveLength(1);
    expect(
      root.findAllByProps({ 'data-model-center-replace-key-save': true }).length
    ).toBeGreaterThanOrEqual(1);
  });

  it('treats MoA as a virtual provider with no direct test or delete operation', async () => {
    const testModelProvider = vi.fn(async ({ provider: slug }) => providerTestResult(slug));
    const value = controller({
      catalog: {
        ...catalog(),
        providers: [
          provider('moa', {
            name: 'Mixture of Agents',
            authKind: 'none',
            authenticated: true,
          }),
          provider('deepseek', { name: 'DeepSeek' }),
        ],
      },
      testModelProvider,
    });
    const { root } = renderSection(value);

    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'moa' }))).toBe(
      'Uses configured models'
    );
    expect(
      root.findAllByProps({ 'data-model-center-test-configured-provider': 'moa' })
    ).toHaveLength(0);
    expect(root.findAllByProps({ 'data-model-center-delete-provider': 'moa' })).toHaveLength(0);
    expect(root.findAllByProps({ 'data-model-center-edit-provider': 'moa' })).toHaveLength(0);

    await act(async () => root.findByProps({ 'data-model-center-test-all': true }).props.onClick());
    expect(testModelProvider).toHaveBeenCalledTimes(1);
    expect(testModelProvider).toHaveBeenCalledWith({ provider: 'deepseek' });
    expect(renderedText(root.findByProps({ 'data-model-center-live-status': true }))).toContain(
      '1 of 1 providers reachable.'
    );
  });

  it('labels local credentials as a fact without claiming they are unnecessary', () => {
    const value = controller();
    const { root } = renderSection(value);
    const localRow = root.findByProps({ 'data-provider-option': 'local-runtime' });

    expect(renderedText(localRow)).toContain('Local');
    expect(renderedText(localRow)).not.toContain('No credential required');
    act(() =>
      root
        .findByProps({ 'data-model-center-edit-provider': 'local-runtime' })
        .props.onClick(clickEvent())
    );
    expect(renderedText(root)).toContain(
      'Oria Core did not provide complete editable configuration.'
    );
  });

  it('announces one exact provider Testing, Reachable, and Unreachable transitions politely', async () => {
    let resolveFirstTest!: (result: PublicOriaCoreProviderTestResult) => void;
    let rejectSecondTest!: (cause: unknown) => void;
    const first = new Promise<PublicOriaCoreProviderTestResult>((resolve) => {
      resolveFirstTest = resolve;
    });
    const second = new Promise<PublicOriaCoreProviderTestResult>((_resolve, reject) => {
      rejectSecondTest = reject;
    });
    const value = controller({
      testModelProvider: vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second),
    });
    const { root } = renderSection(value);

    act(() =>
      root
        .findByProps({ 'data-model-center-test-configured-provider': 'anthropic' })
        .props.onClick(clickEvent())
    );
    const announcement = () => root.findByProps({ 'data-model-provider-live-announcement': true });
    expect(announcement().props['aria-live']).toBe('polite');
    expect(announcement().props['aria-atomic']).toBe('true');
    expect(renderedText(announcement())).toBe('Anthropic (anthropic): Testing');

    act(() => {
      renderer!.update(
        <OriaCoreModelManagementSection
          controller={value}
          language="en"
          labels={i18n.en}
          selectedProfile="qa"
        />
      );
    });
    expect(root.findAllByProps({ 'data-model-provider-live-announcement': true })).toHaveLength(1);
    expect(renderedText(announcement())).toBe('Anthropic (anthropic): Testing');

    await act(async () => resolveFirstTest(providerTestResult('anthropic')));
    expect(renderedText(announcement())).toBe('Anthropic (anthropic): Reachable');

    act(() =>
      root
        .findByProps({ 'data-model-center-test-configured-provider': 'anthropic' })
        .props.onClick(clickEvent())
    );
    expect(renderedText(announcement())).toBe('Anthropic (anthropic): Testing');
    await act(async () => rejectSecondTest(new Error('offline')));
    expect(renderedText(announcement())).toBe('Anthropic (anthropic): Unreachable');
  });

  it('shows checkbox curation without model metadata clutter', () => {
    const value = controller();
    value.catalog!.providers[0]!.models[0] = model('anthropic', 'claude-default', {
      featured: true,
      supportsFast: true,
      supportsReasoning: true,
      contextWindow: 128_000,
      inputPrice: 1.25,
      outputPrice: 5,
      warning: 'Higher fixture cost',
    });
    const { root } = renderSection(value);
    act(() => root.findByProps({ 'data-provider-option': 'anthropic' }).props.onClick());
    const curator = root.findByProps({ 'data-discovered-model-curator': true });
    expect(curator.findByProps({ 'aria-label': 'claude-default' }).props.checked).toBe(true);
    expect(renderedText(curator)).not.toMatch(/128K|Higher fixture cost|\$1.25/);
  });

  it('connects an available API-key provider and clears its key', async () => {
    const value = controller();
    const secretNode = {
      value: 'secret-key',
      focus: vi.fn(),
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    const { root } = renderSection(value, {
      createRefValue: (element) =>
        element.props['data-model-center-api-key']
          ? secretNode
          : { focus: vi.fn(), querySelector: () => null, querySelectorAll: () => [] },
    });

    act(() => root.findByProps({ 'data-model-center-add-provider': true }).props.onClick());
    expect(value.loadAvailableProviders).toHaveBeenCalled();
    act(() =>
      root.findByProps({ 'data-available-provider-option': 'unconfigured-first' }).props.onClick()
    );
    await act(async () => root.findByProps({ 'data-model-center-save-key': true }).props.onClick());
    expect(value.saveModelProviderKey).toHaveBeenCalledWith({
      provider: 'unconfigured-first',
      apiKey: 'secret-key',
      clear: expect.any(Function),
    });
  });

  it('isolates custom discovery and saving by origin and protocol', async () => {
    const { root, controller: value } = renderSection();
    act(() => root.findByProps({ 'data-model-center-add-provider': true }).props.onClick());
    act(() => root.findByProps({ 'data-model-center-mimo-token-plan': true }).props.onClick());
    const key = () => root.findByProps({ type: 'password' });
    const setUrl = (value: string) =>
      act(() =>
        root.findByProps({ 'aria-label': 'Base URL' }).props.onChange({ target: { value } })
      );
    act(() => key().props.onChange({ target: { value: 'synthetic-cn-key' } }));
    setUrl('https://token-plan-cn.xiaomimimo.com/v2');
    expect(key().props.value).toBe('synthetic-cn-key');
    const mode = () => root.findByProps({ 'aria-label': 'API mode' });
    act(() => mode().props.onChange({ target: { value: 'anthropic_messages' } }));
    expect(key().props.value).toBe('');
    act(() => mode().props.onChange({ target: { value: 'auto' } }));
    expect(key().props.value).toBe('synthetic-cn-key');
    setUrl('https://token-plan-sgp.xiaomimimo.com/v1');
    expect(key().props.value).toBe('');
    expect(renderedText(root)).toContain(
      'Your key will be sent to https://token-plan-sgp.xiaomimimo.com'
    );
    await act(async () =>
      root.findByProps({ 'data-model-center-test-provider': true }).props.onClick()
    );
    expect(value.testCustomModelProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        baseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1',
        preview: { auto: true },
      })
    );
    await act(async () =>
      root.findByProps({ 'data-model-center-save-provider': true }).props.onClick()
    );
    expect(value.saveModelProviderKey).not.toHaveBeenCalled();
  });

  it('preserves an authenticated provider instead of silently rebinding its stored key', async () => {
    const { root, controller: value } = renderSection();
    act(() =>
      root
        .findByProps({ 'data-model-center-edit-provider': 'custom-edge' })
        .props.onClick(clickEvent())
    );
    act(() =>
      root
        .findByProps({ 'aria-label': 'Base URL' })
        .props.onChange({ target: { value: 'https://new.test/v1' } })
    );
    const save = root.findByProps({ 'data-model-center-save-provider': true });
    expect(save.props.disabled).toBe(true);
    expect(renderedText(root)).toContain('Add a separate provider for the new address');
    await act(async () => save.props.onClick());
    expect(value.upsertCustomModelProvider).not.toHaveBeenCalled();
    expect(value.saveModelProviderKey).not.toHaveBeenCalled();
  });

  it('previews protected discovery, defaults to recommended chat and saves only checked models', async () => {
    const value = controller({
      testCustomModelProvider: vi.fn(async () => ({
        ok: true,
        reachable: true,
        models: [
          'mimo-v2.6-pro',
          'mimo-v2.6-flash',
          'mimo-v2.5-pro',
          'mimo-v2.6',
          'mimo-v2.5-asr',
          'mimo-v2.5-tts',
        ],
      })),
    });
    const { root } = renderSection(value);
    act(() => root.findByProps({ 'data-model-center-add-provider': true }).props.onClick());
    act(() =>
      root.findByProps({ 'data-model-center-create-custom-provider': true }).props.onClick()
    );
    const change = (label: string, input: string) => {
      act(() =>
        root.findByProps({ 'aria-label': label }).props.onChange({ target: { value: input } })
      );
    };
    change('Provider name', 'Fixture Lab');
    change('Base URL', 'https://fixture-lab.example/v1');
    act(() =>
      root.findByProps({ type: 'password' }).props.onChange({ target: { value: 'fixture-secret' } })
    );
    await act(async () =>
      root.findByProps({ 'data-model-center-test-provider': true }).props.onClick()
    );
    expect(value.testCustomModelProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Fixture Lab',
        baseUrl: 'https://fixture-lab.example/v1',
        preview: { auto: true, apiKey: 'fixture-secret' },
      })
    );
    const checkbox = (id: string) => root.findByProps({ 'aria-label': id });
    expect(checkbox('mimo-v2.6-pro').props.checked).toBe(true);
    expect(checkbox('mimo-v2.6-flash').props.checked).toBe(true);
    expect(checkbox('mimo-v2.6').props.checked).toBe(false);
    expect(checkbox('mimo-v2.5-asr').props.checked).toBe(false);
    expect(renderedText(root)).toContain('2 speech models hidden by default');
    act(() => checkbox('mimo-v2.6-flash').props.onChange());
    act(() => checkbox('mimo-v2.5-asr').props.onChange());
    await act(async () =>
      root.findByProps({ 'data-model-center-save-provider': true }).props.onClick()
    );
    expect(value.upsertCustomModelProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Fixture Lab',
        defaultModel: 'mimo-v2.6-pro',
        discovery: false,
        models: ['mimo-v2.6-pro', 'mimo-v2.5-pro', 'mimo-v2.5-asr'],
      })
    );
    expect(value.saveModelProviderKey).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: 'fixture-secret' })
    );
  });

  it.each(['resolve', 'reject'] as const)(
    'keeps the writer draft and suppresses stale qa edit-save callbacks when the old save %ss',
    async (outcome) => {
      let resolve!: (provider: PublicOriaCoreModelProvider) => void;
      let reject!: (cause: Error) => void;
      const pendingSave = new Promise<PublicOriaCoreModelProvider>((complete, fail) => {
        resolve = complete;
        reject = fail;
      });
      const value = controller({ upsertCustomModelProvider: vi.fn(() => pendingSave) });
      const onDirtyChange = vi.fn();
      const { root } = renderSection(value, { onDirtyChange });
      act(() =>
        root
          .findByProps({ 'data-model-center-edit-provider': 'custom-edge' })
          .props.onClick(clickEvent())
      );
      act(() => root.findByProps({ 'data-model-center-save-provider': true }).props.onClick());
      expect(value.upsertCustomModelProvider).toHaveBeenCalledOnce();
      value.catalog = { ...value.catalog!, profile: 'writer' };
      await act(async () =>
        renderer!.update(
          <OriaCoreModelManagementSection
            controller={value}
            language="en"
            labels={i18n.en}
            selectedProfile="writer"
            onDirtyChange={onDirtyChange}
          />
        )
      );
      act(() => root.findByProps({ 'data-model-center-add-provider': true }).props.onClick());
      act(() =>
        root.findByProps({ 'data-model-center-create-custom-provider': true }).props.onClick()
      );
      act(() =>
        root
          .findByProps({ 'aria-label': 'Provider name' })
          .props.onChange({ target: { value: 'Writer unsaved provider' } })
      );
      expect(onDirtyChange).toHaveBeenLastCalledWith(true);
      await act(async () => {
        if (outcome === 'resolve') resolve(provider('custom-edge'));
        else reject(new Error('old qa provider save failed'));
        await pendingSave.catch(() => undefined);
      });
      expect(
        root.findAll((node) => node.type === 'div' && node.props['data-model-center-custom-form'])
      ).toHaveLength(1);
      expect(root.findByProps({ 'aria-label': 'Provider name' }).props.value).toBe(
        'Writer unsaved provider'
      );
      expect(onDirtyChange).toHaveBeenLastCalledWith(true);
      expect(value.testModelProvider).not.toHaveBeenCalled();
      expect(renderedText(root.findByProps({ 'data-model-center-live-status': true }))).toBe('');
      expect(
        renderedText(root.findByProps({ 'data-model-center-live-error': true }))
      ).not.toContain('old qa provider save failed');
    }
  );

  it('closes the current custom-provider editor and tests that provider after an owned save', async () => {
    const { root, controller: value } = renderSection();
    act(() =>
      root
        .findByProps({ 'data-model-center-edit-provider': 'custom-edge' })
        .props.onClick(clickEvent())
    );
    await act(async () =>
      root.findByProps({ 'data-model-center-save-provider': true }).props.onClick()
    );
    expect(value.upsertCustomModelProvider).toHaveBeenCalledOnce();
    expect(root.findAllByProps({ 'data-model-center-custom-form': true })).toHaveLength(0);
    expect(value.testModelProvider).toHaveBeenCalledWith({ provider: 'custom-edge' });
  });

  it('prefills MiMo Token Plan and saves an edited subscription region through Hermes', async () => {
    const value = controller();
    const { root } = renderSection(value);

    act(() => root.findByProps({ 'data-model-center-add-provider': true }).props.onClick());
    act(() => root.findByProps({ 'data-model-center-mimo-token-plan': true }).props.onClick());
    expect(root.findByProps({ 'aria-label': 'Provider name' }).props.value).toBe('MiMo Token Plan');
    const url = root.findByProps({ 'aria-label': 'Base URL' });
    expect(url.props.value).toBe('https://token-plan-cn.xiaomimimo.com/v1');
    expect(root.findByProps({ 'aria-label': 'mimo-v2.6-pro' }).props.checked).toBe(true);
    expect(value.upsertCustomModelProvider).not.toHaveBeenCalled();

    const baseUrl = 'https://token-plan-sgp.xiaomimimo.com/v1';
    act(() => url.props.onChange({ target: { value: baseUrl } }));
    await act(async () =>
      root.findByProps({ 'data-model-center-test-provider': true }).props.onClick()
    );
    await act(async () =>
      root.findByProps({ 'data-model-center-save-provider': true }).props.onClick()
    );
    expect(value.upsertCustomModelProvider).toHaveBeenCalledExactlyOnceWith({
      name: 'MiMo Token Plan',
      baseUrl,
      apiMode: 'chat_completions',
      defaultModel: 'mimo-v2.6-pro',
      models: ['mimo-v2.6-pro'],
      discovery: false,
    });
  });

  it('removes a built-in provider through the disconnect flow', async () => {
    const value = controller();
    const { root } = renderSection(value);

    act(() => root.findByProps({ 'data-provider-option': 'local-runtime' }).props.onClick());
    const deleteButton = root.findByProps({ 'data-model-center-delete-provider': 'local-runtime' });
    expect(deleteButton.props['data-model-center-disconnect']).toBe(true);
    expect(deleteButton.props.title).toBe('Delete');
    act(() => deleteButton.props.onClick(clickEvent()));
    expect(renderedText(root.findByProps({ role: 'alertdialog' }))).toContain(
      'Remove Local Runtime (local-runtime) from the global model library?'
    );
    await act(async () =>
      root.findByProps({ 'data-model-center-confirm-action': true }).props.onClick()
    );
    expect(value.disconnectModelProvider).toHaveBeenCalledWith({ provider: 'local-runtime' });
  });

  it('deletes a custom provider after impact preflight', async () => {
    const value = controller();
    const { root } = renderSection(value);

    act(() => root.findByProps({ 'data-provider-option': 'custom-edge' }).props.onClick());
    await act(async () =>
      root
        .findByProps({ 'data-model-center-delete-provider': 'custom-edge' })
        .props.onClick(clickEvent())
    );
    expect(value.preflightDeleteCustomModelProvider).toHaveBeenCalledWith({
      provider: 'custom-edge',
    });
    await act(async () =>
      root.findByProps({ 'data-model-center-confirm-delete': true }).props.onClick()
    );
    expect(value.deleteCustomModelProvider).toHaveBeenCalledWith({
      provider: 'custom-edge',
      revision: 'revision-1',
      confirm: true,
    });
  });

  it('focuses the confirmation action when a provider confirmation opens', async () => {
    const focused: string[] = [];
    const cancelNode = { focus: () => focused.push('cancel') };
    const confirmNode = { focus: () => focused.push('confirm') };
    const dialogNode = { querySelectorAll: () => [cancelNode, confirmNode] };
    const { root } = renderSection(controller(), {
      createRefValue: (element) => {
        if (element.props.role === 'alertdialog') return dialogNode;
        if (element.props['data-model-center-dialog-cancel']) return cancelNode;
        if (element.props['data-model-center-confirm-action']) return confirmNode;
        return { focus: vi.fn() };
      },
    });

    act(() => root.findByProps({ 'data-provider-option': 'custom-edge' }).props.onClick());
    await act(async () =>
      root
        .findByProps({ 'data-model-center-delete-provider': 'custom-edge' })
        .props.onClick(clickEvent())
    );

    expect(root.findByProps({ role: 'alertdialog' })).toBeTruthy();
    expect(focused.at(-1)).toBe('confirm');
  });

  it('tests every configured provider with at most two live health requests in flight', async () => {
    const providers = ['one', 'two', 'three', 'four'].map((slug) => provider(slug));
    const pending = new Map<string, (result: PublicOriaCoreProviderTestResult) => void>();
    let inFlight = 0;
    let maxInFlight = 0;
    const testModelProvider = vi.fn(
      ({ provider: slug }) =>
        new Promise<PublicOriaCoreProviderTestResult>((resolve) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          pending.set(slug, (result) => {
            inFlight -= 1;
            resolve(result);
          });
        })
    );
    const value = controller({
      catalog: {
        ...catalog(),
        providers,
      },
      testModelProvider,
    });
    const { root } = renderSection(value);

    act(() => root.findByProps({ 'data-model-center-test-all': true }).props.onClick());
    expect(testModelProvider).toHaveBeenCalledTimes(2);
    expect(maxInFlight).toBe(2);
    expect(
      root.findByProps({ 'data-model-center-test-configured-provider': 'one' }).props.disabled
    ).toBe(true);
    expect(
      root.findByProps({ 'data-model-center-test-configured-provider': 'three' }).props.disabled
    ).toBe(false);

    await act(async () => pending.get('one')!(providerTestResult('one')));
    expect(testModelProvider).toHaveBeenCalledTimes(3);
    await act(async () =>
      pending.get('two')!(
        providerTestResult('two', {
          ok: false,
          reachable: false,
          authenticated: false,
          message: 'Credential rejected.',
        })
      )
    );
    expect(testModelProvider).toHaveBeenCalledTimes(4);
    await act(async () => pending.get('three')!(providerTestResult('three')));
    await act(async () => pending.get('four')!(providerTestResult('four')));

    expect(maxInFlight).toBe(2);
    expect(testModelProvider.mock.calls.map(([input]) => input.provider)).toEqual(
      providers.map((p) => p.slug)
    );
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'one' }))).toBe(
      'Reachable'
    );
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'two' }))).toBe(
      'Unreachable'
    );
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'four' }))).toBe(
      'Reachable'
    );
    expect(renderedText(root.findByProps({ 'data-model-center-live-status': true }))).toContain(
      '3 of 4 providers reachable.'
    );
  });

  it('does not dispatch queued Test all work after the same Agent catalog authority changes', async () => {
    const providers = ['one', 'two', 'three', 'four'].map((slug) => provider(slug));
    const pending = new Map<string, (result: PublicOriaCoreProviderTestResult) => void>();
    const testModelProvider = vi.fn(({ provider: slug }) => {
      if (slug === 'one' || slug === 'two') {
        return new Promise<PublicOriaCoreProviderTestResult>((resolve) => {
          pending.set(slug, resolve);
        });
      }
      return Promise.resolve(providerTestResult(slug));
    });
    const value = controller({
      catalog: {
        ...catalog(),
        providers,
      },
      testModelProvider,
    });
    const { root } = renderSection(value);

    act(() => root.findByProps({ 'data-model-center-test-all': true }).props.onClick());
    expect(testModelProvider.mock.calls.map(([input]) => input.provider)).toEqual(['one', 'two']);

    value.catalog = {
      ...value.catalog!,
      providers: value.catalog!.providers.map((item) => ({ ...item })),
    };
    act(() => {
      renderer!.update(
        <OriaCoreModelManagementSection
          controller={value}
          language="en"
          labels={i18n.en}
          selectedProfile="qa"
        />
      );
    });
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'one' }))).toBe(
      'Not tested'
    );

    await act(async () => pending.get('one')!(providerTestResult('one')));
    await act(async () => pending.get('two')!(providerTestResult('two')));

    expect(testModelProvider.mock.calls.map(([input]) => input.provider)).toEqual(['one', 'two']);
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'one' }))).toBe(
      'Not tested'
    );
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'three' }))).toBe(
      'Not tested'
    );
  });

  it('sets the Agent default model and runs a provider connection check', async () => {
    const value = controller();
    const { root } = renderSection(value);
    act(() => root.findByProps({ 'data-provider-option': 'anthropic' }).props.onClick());

    act(() => root.findByProps({ 'data-model-center-change-model': true }).props.onClick());
    await act(async () =>
      root
        .findByProps({ 'data-oria-core-model-option': 'anthropic\u0000claude-session' })
        .props.onClick()
    );
    expect(value.setModel).toHaveBeenCalledWith({
      provider: 'anthropic',
      model: 'claude-session',
      scope: 'profile',
    });

    await act(async () =>
      root
        .findByProps({ 'data-model-center-test-configured-provider': 'anthropic' })
        .props.onClick(clickEvent())
    );
    expect(value.testModelProvider).toHaveBeenCalledWith({ provider: 'anthropic' });
    expect(value.refresh).not.toHaveBeenCalled();
    expect(renderedText(root.findByProps({ 'data-model-provider-health': 'anthropic' }))).toBe(
      'Reachable'
    );
  });
});
