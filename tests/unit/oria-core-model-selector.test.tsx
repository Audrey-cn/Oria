import { act, create, type HostNode, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ModelSelector } from '../../src/modules/oria-shell/components/ModelSelector';
import type { OriaCoreModelCatalogController } from '../../src/modules/oria-shell/hooks/useOriaCoreModelCatalog';
import { projectOriaCoreModelCatalog } from '../../src/modules/oria-shell/model/oriaCoreModelCatalog';
import {
  clearRejectedReasoningEfforts,
  markReasoningEffortRejected,
} from '../../src/modules/oria-shell/model/reasoningCapability';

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

function catalog(): PublicOriaCoreModelCatalog {
  return {
    profile: 'qa',
    current: { provider: 'anthropic', model: 'claude-current' },
    sessionCurrent: { provider: 'anthropic', model: 'claude-session' },
    deferred: null,
    refreshedAt: '2026-08-16T04:05:06.000Z',
    providers: [
      provider('anthropic', {
        name: 'Anthropic',
        current: true,
        models: [
          model('anthropic', 'claude-current', { name: 'Claude Current' }),
          model('anthropic', 'claude-session', {
            name: 'Claude Session',
            supportsFast: true,
            supportsReasoning: true,
            reasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
          }),
          model('anthropic', 'claude-basic', { name: 'Claude Basic' }),
          model('anthropic', 'claude-expensive', {
            name: 'Claude Expensive',
            warning: 'Higher cost',
          }),
        ],
      }),
      provider('local-runtime', {
        name: 'Local Runtime',
        source: 'local',
        authKind: 'local',
      }),
    ],
  };
}

/** 与产品同一投影路径：缺失 sessionCurrent 身份在 anthropic 下合成 stand-in（D-4）。 */
function missingSessionCurrentCatalog(): PublicOriaCoreModelCatalog {
  const raw = catalog();
  raw.sessionCurrent = { provider: 'anthropic', model: 'claude-gone' };
  return projectOriaCoreModelCatalog(raw);
}

/** 缺失 current 且无 session/deferred 身份：选中项即 stand-in（D-4）。 */
function missingCurrentCatalog(): PublicOriaCoreModelCatalog {
  const raw = catalog();
  raw.current = { provider: 'anthropic', model: 'claude-gone' };
  raw.sessionCurrent = null;
  return projectOriaCoreModelCatalog(raw);
}

/** 缺失 current 身份属于缺失提供方：合成 unconfigured stand-in 提供方（D-4）。 */
function missingProviderCatalog(): PublicOriaCoreModelCatalog {
  const raw = catalog();
  raw.current = { provider: 'ghost-lab', model: 'custom-mid' };
  raw.sessionCurrent = null;
  return projectOriaCoreModelCatalog(raw);
}

function controller(
  overrides: Partial<OriaCoreModelCatalogController> = {}
): OriaCoreModelCatalogController {
  return {
    catalog: catalog(),
    availableProviders: [
      provider('needs-connection', {
        name: 'Needs Connection',
        configured: false,
        authenticated: false,
        available: false,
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
    loadProfileProviders: vi.fn(async () => []),
    setAuxiliaryModel: vi.fn(async () => undefined),
    setModel: vi.fn(async (input) => ({
      ...input,
      deferred: false,
      confirmationRequired: false,
      confirmationMessage: null,
    })),
    setSessionModelCapability: vi.fn(async (input) => ({ profile: 'qa', ...input })),
    saveModelProviderKey: vi.fn(async () => undefined),
    disconnectModelProvider: vi.fn(async () => undefined),
    startModelProviderAuth: vi.fn(),
    isModelProviderAuthAttemptCurrent: vi.fn(() => false),
    getModelProviderAuthStatus: vi.fn(),
    completeModelProviderAuth: vi.fn(),
    cancelModelProviderAuth: vi.fn(async () => undefined),
    testCustomModelProvider: vi.fn(),
    upsertCustomModelProvider: vi.fn(),
    preflightDeleteCustomModelProvider: vi.fn(),
    deleteCustomModelProvider: vi.fn(async () => undefined),
    preflightCopyProfileModels: vi.fn(),
    copyProfileModels: vi.fn(),
    repairSessionModelIdentity: vi.fn(),
    cancelMutation: vi.fn(),
    ...overrides,
  };
}

function text(node: HostNode | RenderedTree): string {
  if ('toJSON' in node) return JSON.stringify(node.toJSON());
  const visit = (value: HostNode | string | number): string => {
    if (typeof value === 'string' || typeof value === 'number') return String(value);
    return value.children.map((child) => visit(child)).join(' ');
  };
  return visit(node);
}

describe('ModelSelector', () => {
  let renderer: RenderedTree | undefined;

  beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    clearRejectedReasoningEfforts();
    vi.unstubAllGlobals();
  });

  let initialProps: Parameters<typeof ModelSelector>[0];
  function renderSelector(
    current: OriaCoreModelCatalogController,
    overrides: Partial<Parameters<typeof ModelSelector>[0]> = {}
  ) {
    const onManageModels = vi.fn();
    const onDraftModelChange = vi.fn();
    const onCapabilitySelectionChange = vi.fn();
    const onRunDiagnostics = vi.fn();
    act(() => {
      const element = (
        <ModelSelector
          controller={current}
          profile="qa"
          sessionId="public-session"
          language="en"
          busy={false}
          capabilitySelection={{ fast: false, reasoningEffort: 'medium' }}
          onManageModels={onManageModels}
          onDraftModelChange={onDraftModelChange}
          onCapabilitySelectionChange={onCapabilitySelectionChange}
          onRunDiagnostics={onRunDiagnostics}
          {...overrides}
        />
      );
      initialProps = element.props;
      renderer = create(element);
    });
    return {
      onManageModels,
      onDraftModelChange,
      onCapabilitySelectionChange,
      onRunDiagnostics,
    };
  }

  function openMenu() {
    act(() => renderer!.root.findByProps({ 'data-oria-core-model-trigger': true }).props.onClick());
  }

  function option(providerSlug: string, modelId: string) {
    return renderer!.root.findByProps({
      'data-oria-core-model-option': `${providerSlug}\u0000${modelId}`,
    });
  }

  it('labels the committed Agent, provider name, and session model', () => {
    renderSelector(controller());

    expect(
      renderer!.root.findByProps({ 'data-oria-core-model-trigger': true }).props['aria-label']
    ).toBe('Anthropic / claude-session');
  });

  it('shows the glyph and raw ID with a full accessible tooltip and one 340px panel', () => {
    renderSelector(controller());
    const trigger = renderer!.root.findByProps({ 'data-oria-core-model-trigger': true });
    expect(trigger.props.title).toBe('Anthropic / claude-session');
    expect(text(trigger).trim()).toBe('claude-session');
    expect(trigger.findByProps({ 'data-provider-brand-glyph': 'anthropic' }).props.width).toBe(
      '16'
    );
    openMenu();
    const menu = renderer!.root.findByProps({ role: 'menu' });
    expect(menu.props.className).toContain('w-[340px]');
    expect(menu.findByProps({ 'data-model-choice-pinned': true })).toBeTruthy();
    expect(menu.findAllByProps({ 'aria-label': 'Search models' })).toHaveLength(0);
    expect(trigger.props['aria-expanded']).toBe(true);
    expect(trigger.props.title).toBe('Anthropic / claude-session');
  });

  it('uses the public Default Agent name without fabricated Profile copy', () => {
    renderSelector(controller({ catalog: { ...catalog(), profile: null } }), { profile: null });

    const label = renderer!.root.findByProps({
      'data-oria-core-model-trigger': true,
    }).props['aria-label'];
    expect(label).toBe('Anthropic / claude-session');
    expect(label).not.toContain('Profile');
  });

  it('only exposes checked custom models and allows a deliberate ASR opt-in', () => {
    const inventory = catalog();
    inventory.providers.push(
      provider('mimo-token-plan', {
        source: 'custom',
        userDefined: true,
        models: ['mimo-v2.6-pro', 'mimo-v2.6-flash', 'mimo-v2.5-asr', 'mimo-v2.5-tts'].map((id) =>
          model('mimo-token-plan', id)
        ),
        customConfig: {
          baseUrl: 'https://example.test/v1',
          apiMode: 'chat_completions',
          defaultModel: 'mimo-v2.6-pro',
          models: ['mimo-v2.6-pro', 'mimo-v2.5-asr'],
          discovery: false,
        },
      })
    );
    renderSelector(controller({ catalog: inventory }));
    openMenu();

    expect(option('mimo-token-plan', 'mimo-v2.6-pro')).toBeTruthy();
    expect(option('mimo-token-plan', 'mimo-v2.5-asr')).toBeTruthy();
    for (const hidden of ['mimo-v2.6-flash', 'mimo-v2.5-tts']) {
      expect(
        renderer!.root.findAllByProps({
          'data-oria-core-model-option': `mimo-token-plan\u0000${hidden}`,
        })
      ).toHaveLength(0);
    }
  });

  it('sends a normal selection to the exact public session authority', async () => {
    const current = controller();
    renderSelector(current);
    openMenu();

    await act(async () => option('anthropic', 'claude-basic').props.onClick());

    expect(current.setModel).toHaveBeenCalledWith({
      provider: 'anthropic',
      model: 'claude-basic',
      scope: 'session',
      sessionId: 'public-session',
    });
  });

  it('renders Codex advanced power/reasoning radios and shows actionable connection matches only during search', async () => {
    const inventory = catalog();
    const provider = inventory.providers[0]!;
    provider.models[1]!.reasoningEfforts = [
      'none',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
      'ultra',
    ];
    for (let index = 0; index < 8; index++) {
      provider.models.push({ ...provider.models[0]!, model: `claude-extra-${index}` });
    }
    const current = controller({ catalog: inventory });
    const { onCapabilitySelectionChange, onManageModels } = renderSelector(current);
    openMenu();

    // New CC 现网设计：高级档位直接可见，没有折叠开关。
    expect(renderer!.root.findAllByProps({ 'data-oria-core-advanced-toggle': true })).toHaveLength(
      0
    );
    const faster = renderer!.root.findByProps({ 'data-oria-core-power': 'faster' });
    const smarter = renderer!.root.findByProps({ 'data-oria-core-power': 'smarter' });
    const standard = renderer!.root.findByProps({ 'data-oria-core-reasoning': 'none' });
    const extended = renderer!.root.findByProps({ 'data-oria-core-reasoning': 'medium' });
    for (const effort of ['none', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']) {
      expect(
        renderer!.root.findAllByProps({ 'data-oria-core-reasoning': effort }).length
      ).toBeGreaterThan(0);
    }
    // OptionPill 为组合组件：aria-checked 位于其渲染的按钮上
    expect(faster.findByType('button').props['aria-checked']).toBe(false);
    expect(smarter.findByType('button').props['aria-checked']).toBe(true);
    expect(standard.findByType('button').props['aria-checked']).toBe(false);
    expect(extended.findByType('button').props['aria-checked']).toBe(true); // New CC 默认推理 medium → 深度
    expect(
      renderer!.root.findByProps({ 'data-oria-core-power-group': true }).props['aria-label']
    ).toBe('Power');
    expect(
      renderer!.root.findByProps({ 'data-oria-core-reasoning-group': true }).props['aria-label']
    ).toBe('Effort'); // C2-12：intelligenceDropdown.effort.rowLabel/title 值采用

    await act(async () => faster.props.onClick());
    expect(onCapabilitySelectionChange).toHaveBeenLastCalledWith({
      fast: true,
      reasoningEffort: 'medium',
    });
    await act(async () => standard.props.onClick());
    expect(onCapabilitySelectionChange).toHaveBeenLastCalledWith({
      fast: false,
      reasoningEffort: 'none',
      reasoningIntent: 'off',
    });

    await act(async () =>
      renderer!.root.findByProps({ 'aria-label': 'Search models' }).props.onChange({
        target: { value: 'Needs Connection' },
      })
    );
    expect(current.loadAvailableProviders).toHaveBeenCalledOnce();
    const unavailable = renderer!.root.findByProps({
      'data-oria-core-provider-unconfigured': 'needs-connection',
    });
    expect(unavailable.props.disabled).toBe(false);
    expect(text(unavailable)).toContain('Not connected');
    act(() => unavailable.props.onClick());
    expect(onManageModels).toHaveBeenCalledWith({ profile: 'qa', provider: 'needs-connection' });
  });

  it('commits power and reasoning choices through the exact public session', async () => {
    const setSessionModelCapability = vi.fn(async (input) => ({ profile: 'qa', ...input }));
    const current = controller({ setSessionModelCapability } as never);
    const { onCapabilitySelectionChange } = renderSelector(current);
    openMenu();

    await act(async () =>
      renderer!.root.findByProps({ 'data-oria-core-power': 'faster' }).props.onClick()
    );
    await act(async () =>
      renderer!.root.findByProps({ 'data-oria-core-reasoning': 'none' }).props.onClick()
    );

    expect(setSessionModelCapability).toHaveBeenNthCalledWith(1, {
      sessionId: 'public-session',
      capability: 'fast',
      value: true,
    });
    expect(setSessionModelCapability).toHaveBeenNthCalledWith(2, {
      sessionId: 'public-session',
      capability: 'reasoning',
      value: 'none',
    });
    expect(onCapabilitySelectionChange).toHaveBeenCalledWith({
      fast: true,
      reasoningEffort: 'medium',
    });
    expect(onCapabilitySelectionChange).toHaveBeenCalledWith({
      fast: false,
      reasoningEffort: 'none',
      reasoningIntent: 'off',
    });
  });

  it('rolls back only a failed live capability while retaining its exact authority owner', async () => {
    let rejectFast!: (cause: Error) => void;
    const setSessionModelCapability = vi.fn(
      () =>
        new Promise((_, reject) => {
          rejectFast = reject;
        })
    );
    const current = controller({ setSessionModelCapability } as never);
    const callbacks = renderSelector(current);
    openMenu();

    let request!: Promise<void>;
    act(() => {
      request = renderer!.root.findByProps({ 'data-oria-core-power': 'faster' }).props.onClick();
    });
    expect(callbacks.onCapabilitySelectionChange).toHaveBeenLastCalledWith({
      fast: true,
      reasoningEffort: 'medium',
    });
    act(() => {
      renderer!.update(
        <ModelSelector
          controller={current}
          profile="qa"
          sessionId="public-session"
          language="en"
          busy={false}
          capabilitySelection={{ fast: true, reasoningEffort: 'medium' }}
          {...callbacks}
        />
      );
    });
    rejectFast(new Error('fast config failed'));
    await act(async () => request);

    expect(callbacks.onCapabilitySelectionChange).toHaveBeenLastCalledWith({
      fast: false,
      reasoningEffort: 'medium',
    });
    expect(text(renderer!)).toContain('fast config failed');
  });

  it('does not let a stale capability failure roll back a newer session authority', async () => {
    let rejectFast!: (cause: Error) => void;
    const firstController = controller({
      setSessionModelCapability: vi.fn(
        () =>
          new Promise((_, reject) => {
            rejectFast = reject;
          })
      ),
    } as never);
    const callbacks = renderSelector(firstController);
    openMenu();
    let request!: Promise<void>;
    act(() => {
      request = renderer!.root.findByProps({ 'data-oria-core-power': 'faster' }).props.onClick();
    });

    act(() => {
      renderer!.update(
        <ModelSelector
          controller={controller()}
          profile="qa"
          sessionId="new-public-session"
          language="en"
          busy={false}
          capabilitySelection={{ fast: true, reasoningEffort: 'medium' }}
          {...callbacks}
        />
      );
    });
    rejectFast(new Error('old session failed'));
    await act(async () => request);

    expect(callbacks.onCapabilitySelectionChange).toHaveBeenCalledTimes(1);
    expect(text(renderer!)).not.toContain('old session failed');
  });

  it('keeps draft power choices local and disables advanced controls when the inventory is stale', async () => {
    const setSessionModelCapability = vi.fn();
    const draftController = controller({ setSessionModelCapability } as never);
    const draft = renderSelector(draftController, { sessionId: null });
    openMenu();
    await act(async () =>
      renderer!.root.findByProps({ 'data-oria-core-power': 'faster' }).props.onClick()
    );
    expect(draft.onCapabilitySelectionChange).toHaveBeenLastCalledWith({
      fast: true,
      reasoningEffort: 'medium',
    });
    expect(setSessionModelCapability).not.toHaveBeenCalled();

    act(() => renderer!.unmount());
    renderer = undefined;
    renderSelector(controller({ stale: true, setSessionModelCapability } as never));
    openMenu();
    expect(renderer!.root.findByProps({ 'data-oria-core-power': 'faster' }).props.disabled).toBe(
      true
    );
  });

  it('shows localized native effort levels and independent power choices', async () => {
    renderSelector(controller(), { language: 'zh' });
    openMenu();
    expect(text(renderer!)).toContain('强度');
    expect(text(renderer!)).toContain('更高效');
    expect(text(renderer!)).toContain('更智能');
    expect(text(renderer!)).toContain('关闭');
    expect(text(renderer!)).toContain('极高');
    // R3：Ultra 档与强度拨盘不做假绑定
    expect(text(renderer!)).not.toContain('更快消耗使用额度');
    expect(text(renderer!)).not.toContain('使用左右方向键调整强度');

    act(() => renderer!.unmount());
    renderer = undefined;
    renderSelector(controller(), { language: 'en' });
    openMenu();
    expect(text(renderer!)).toContain('Power');
    expect(text(renderer!)).toContain('Faster');
    expect(text(renderer!)).toContain('Smarter');
    expect(text(renderer!)).toContain('Off');
    expect(text(renderer!)).toContain('Extra high');
  });

  it('keeps the provider and exact model ID in the tooltip in either locale', () => {
    renderSelector(controller(), { language: 'zh' });
    expect(
      renderer!.root.findByProps({ 'data-oria-core-model-trigger': true }).props['title']
    ).toBe('Anthropic / claude-session');
    // aria-label 仍为会话标识（C1-4 可见 label 设计不变）
    expect(
      renderer!.root.findByProps({ 'data-oria-core-model-trigger': true }).props['aria-label']
    ).toBe('Anthropic / claude-session');

    act(() => renderer!.unmount());
    renderer = undefined;
    renderSelector(controller(), { language: 'en' });
    expect(
      renderer!.root.findByProps({ 'data-oria-core-model-trigger': true }).props['title']
    ).toBe('Anthropic / claude-session');
  });

  it('adopts the intelligenceDropdown model/effort row aria-labels and effort group label (C2-12)', () => {
    renderSelector(controller(), { language: 'en' });
    openMenu();
    // model.rowAriaLabel = Model {model}；行可见文本不变
    expect(option('anthropic', 'claude-session').props['aria-label']).toBe('Model claude-session');
    expect(
      renderer!.root.findByProps({ 'data-oria-core-reasoning-group': true }).props['aria-label']
    ).toBe('Effort');
    expect(
      renderer!.root.findByProps({ 'data-oria-core-reasoning': 'none' }).props['aria-label']
    ).toBe('Effort Off');
    expect(
      renderer!.root.findByProps({ 'data-oria-core-reasoning': 'medium' }).props['aria-label']
    ).toBe('Effort Medium');

    act(() => renderer!.unmount());
    renderer = undefined;
    renderSelector(controller(), { language: 'zh' });
    openMenu();
    expect(
      renderer!.root.findByProps({ 'data-oria-core-reasoning-group': true }).props['aria-label']
    ).toBe('推理强度');
    expect(
      renderer!.root.findByProps({ 'data-oria-core-reasoning': 'none' }).props['aria-label']
    ).toBe('推理强度 关闭');
  });

  it('offers binary toggles and hides unknown unsupported models without a dead-end message', () => {
    const base = catalog();
    const selected = base.providers[0].models[1];
    selected.reasoningEfforts = ['none', 'medium'];
    renderSelector(controller({ catalog: base }));
    openMenu();
    expect(text(renderer!)).toContain('Thinking: On');
    expect(text(renderer!)).not.toContain('Extra high');
    act(() => renderer!.unmount());
    renderer = undefined;
    delete selected.reasoningEfforts;
    renderSelector(controller({ catalog: base }));
    openMenu();
    expect(renderer!.root.findAllByProps({ 'data-oria-core-reasoning-group': true })).toHaveLength(
      0
    );
    expect(text(renderer!)).not.toContain('no confirmed effort levels');
    expect(
      renderer!.root.findAllByProps({ 'data-oria-core-reasoning-unavailable': true })
    ).toHaveLength(0);
  });

  it('uses a local binary fallback and hides it immediately after an exact route rejection', () => {
    const base = catalog();
    const selected = base.providers[0].models[1];
    selected.model = 'qwen3-32b';
    delete selected.reasoningEfforts;
    selected.supportsReasoning = false;
    base.sessionCurrent = { provider: selected.provider, model: selected.model };
    renderSelector(controller({ catalog: base }), { language: 'zh' });
    openMenu();
    expect(
      renderer!.root.findByProps({ 'data-oria-core-reasoning-group': true }).props['aria-label']
    ).toBe('深度思考');
    expect(
      renderer!.root.findByProps({ 'data-oria-core-reasoning': 'medium' }).props['aria-label']
    ).toBe('深度思考：开');
    act(() => markReasoningEffortRejected(selected));
    expect(renderer!.root.findAllByProps({ 'data-oria-core-reasoning-group': true })).toHaveLength(
      0
    );
  });

  it('maps draft reasoning intent across binary and tiered model choices', async () => {
    const base = catalog();
    base.providers[0].models.push(model('anthropic', 'qwen3-32b'));
    const current = controller({ catalog: base });
    const { onCapabilitySelectionChange } = renderSelector(current, {
      sessionId: null,
      capabilitySelection: { fast: false, reasoningEffort: 'high', reasoningIntent: 'deep' },
    });
    openMenu();
    await act(async () => option('anthropic', 'qwen3-32b').props.onClick());
    expect(onCapabilitySelectionChange).toHaveBeenLastCalledWith({
      fast: false,
      reasoningEffort: 'medium',
      reasoningIntent: 'deep',
    });
  });

  it('writes the mapped exact effort to a live session after switching models', async () => {
    const base = catalog();
    base.providers[0].models.push(model('anthropic', 'qwen3-32b'));
    const current = controller({ catalog: base });
    renderSelector(current, {
      capabilitySelection: { fast: false, reasoningEffort: 'high', reasoningIntent: 'deep' },
    });
    openMenu();
    await act(async () => option('anthropic', 'qwen3-32b').props.onClick());
    expect(current.setSessionModelCapability).toHaveBeenLastCalledWith({
      sessionId: 'public-session',
      capability: 'reasoning',
      value: 'medium',
    });
  });

  it('waits for a deferred model to settle before writing its mapped session effort', async () => {
    const base = catalog();
    base.providers[0].models.push(model('anthropic', 'qwen3-32b'));
    const current = controller({
      catalog: base,
      setModel: vi.fn(async (input) => ({
        ...input,
        deferred: true,
        confirmationRequired: false,
        confirmationMessage: null,
      })),
    });
    renderSelector(current, {
      busy: true,
      capabilitySelection: { fast: false, reasoningEffort: 'high', reasoningIntent: 'deep' },
    });
    openMenu();
    await act(async () => option('anthropic', 'qwen3-32b').props.onClick());
    expect(current.setSessionModelCapability).not.toHaveBeenCalled();
    const settled = {
      ...base,
      refreshedAt: 'new-version',
      sessionCurrent: { provider: 'anthropic', model: 'qwen3-32b' },
      deferred: null,
    };
    const props = initialProps;
    await act(async () =>
      renderer!.update(
        <ModelSelector {...props} controller={{ ...current, catalog: settled }} busy={false} />
      )
    );
    expect(current.setSessionModelCapability).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'public-session',
      capability: 'reasoning',
      value: 'medium',
    });
  });

  it('does not configure a fixed or unsupported model after a live switch', async () => {
    const base = catalog();
    base.providers[0].models.push(model('anthropic', 'deepseek-r1'));
    const current = controller({ catalog: base });
    renderSelector(current, {
      capabilitySelection: { fast: false, reasoningEffort: 'high', reasoningIntent: 'deep' },
    });
    openMenu();
    await act(async () => option('anthropic', 'deepseek-r1').props.onClick());
    expect(current.setSessionModelCapability).not.toHaveBeenCalled();
  });

  it('drops queued reasoning when the session authority changes before settlement', async () => {
    const base = catalog();
    base.providers[0].models.push(model('anthropic', 'qwen3-32b'));
    const current = controller({
      catalog: base,
      setModel: vi.fn(async (input) => ({
        ...input,
        deferred: true,
        confirmationRequired: false,
        confirmationMessage: null,
      })),
    });
    renderSelector(current, {
      busy: true,
      capabilitySelection: { fast: false, reasoningEffort: 'high', reasoningIntent: 'deep' },
    });
    openMenu();
    await act(async () => option('anthropic', 'qwen3-32b').props.onClick());
    const props = initialProps;
    const settled = {
      ...base,
      refreshedAt: 'new-version',
      sessionCurrent: { provider: 'anthropic', model: 'qwen3-32b' },
      deferred: null,
    };
    await act(async () =>
      renderer!.update(
        <ModelSelector
          {...props}
          sessionId="replacement-session"
          controller={{ ...current, catalog: settled }}
          busy={false}
        />
      )
    );
    expect(current.setSessionModelCapability).not.toHaveBeenCalled();
  });

  it('hides the advanced section when the committed model supports neither capability', () => {
    const base = catalog();
    base.sessionCurrent = { provider: 'anthropic', model: 'claude-basic' };
    renderSelector(controller({ catalog: base }));
    openMenu();
    expect(renderer!.root.findAllByProps({ 'data-oria-core-power': 'faster' })).toHaveLength(0);
    expect(renderer!.root.findAllByProps({ 'data-oria-core-reasoning': 'none' })).toHaveLength(0);
    expect(text(renderer!)).not.toContain('Advanced');
  });

  it('refreshes after a busy turn and clears a deferred selection after catalog reconciliation', async () => {
    const current = controller({
      setModel: vi.fn(async (input) => ({
        ...input,
        deferred: true,
        confirmationRequired: false,
        confirmationMessage: null,
      })),
    });
    const callbacks = renderSelector(current, { busy: true });
    openMenu();
    expect(text(renderer!)).not.toMatch(/Applies next turn|Next turn uses/);
    act(() => {
      renderer!.update(
        <ModelSelector
          controller={current}
          profile="qa"
          sessionId="public-session"
          language="en"
          busy={false}
          capabilitySelection={{ fast: false, reasoningEffort: 'medium' }}
          {...callbacks}
        />
      );
    });
    expect(current.refresh).toHaveBeenCalledWith({ force: true });

    await act(async () => option('anthropic', 'claude-basic').props.onClick());
    openMenu();
    expect(text(renderer!)).not.toMatch(/Applies next turn|Next turn uses/);

    const mismatched = catalog();
    mismatched.refreshedAt = '2026-08-16T04:06:06.000Z';
    mismatched.deferred = { provider: 'anthropic', model: 'claude-current' };
    const reconciledController = controller({
      catalog: mismatched,
      setModel: current.setModel,
    });
    act(() => {
      renderer!.update(
        <ModelSelector
          controller={reconciledController}
          profile="qa"
          sessionId="public-session"
          language="en"
          busy={false}
          capabilitySelection={{ fast: false, reasoningEffort: 'medium' }}
          {...callbacks}
        />
      );
    });
    expect(
      renderer!.root.findByProps({ 'data-oria-core-model-trigger': true }).props['aria-label']
    ).toBe('Anthropic / claude-current');

    await act(async () => option('anthropic', 'claude-basic').props.onClick());
    const committed = catalog();
    committed.refreshedAt = '2026-08-16T04:07:06.000Z';
    committed.sessionCurrent = { provider: 'anthropic', model: 'claude-basic' };
    committed.deferred = null;
    act(() => {
      renderer!.update(
        <ModelSelector
          controller={controller({ catalog: committed })}
          profile="qa"
          sessionId="public-session"
          language="en"
          busy={false}
          capabilitySelection={{ fast: false, reasoningEffort: 'medium' }}
          {...callbacks}
        />
      );
    });
    openMenu();

    expect(text(renderer!)).not.toContain('Applies next turn');
    expect(
      renderer!.root.findByProps({ 'data-oria-core-model-trigger': true }).props['aria-label']
    ).toBe('Anthropic / claude-basic');
  });

  it('retries expensive confirmation with the typed confirmation flag', async () => {
    const setModel = vi
      .fn()
      .mockResolvedValueOnce({
        provider: 'anthropic',
        model: 'claude-expensive',
        scope: 'session',
        deferred: false,
        confirmationRequired: true,
        confirmationMessage: 'This model costs more.',
      })
      .mockResolvedValueOnce({
        provider: 'anthropic',
        model: 'claude-expensive',
        scope: 'session',
        deferred: false,
        confirmationRequired: false,
        confirmationMessage: null,
      });
    renderSelector(controller({ setModel }));
    openMenu();

    await act(async () => option('anthropic', 'claude-expensive').props.onClick());
    expect(renderer!.root.findByProps({ role: 'alertdialog' })).toBeTruthy();
    expect(
      renderer!.root.findByProps({ 'data-confirm-expensive-model': true }).props.autoFocus
    ).toBe(true);
    await act(async () =>
      renderer!.root.findByProps({ 'data-confirm-expensive-model': true }).props.onClick()
    );

    expect(setModel).toHaveBeenNthCalledWith(2, {
      provider: 'anthropic',
      model: 'claude-expensive',
      scope: 'session',
      sessionId: 'public-session',
      confirmExpensiveModel: true,
    });
  });

  it.each([false, true])(
    'confirms a canonical deferred pick event (event before response=%s)',
    async (eventFirst) => {
      let listener: (event: PublicOriaCoreHostEvent) => void = () => {};
      vi.stubGlobal('window', {
        electronAPI: {
          oriaCore: {
            onEvent: (next: typeof listener) => {
              listener = next;
              return vi.fn();
            },
          },
        },
      });
      let resolve!: (result: PublicOriaCoreSetModelResult) => void;
      const response = new Promise<PublicOriaCoreSetModelResult>((done) => {
        resolve = done;
      });
      const setModel = vi.fn().mockReturnValueOnce(response).mockResolvedValueOnce({
        provider: 'anthropic',
        model: 'claude-expensive',
        scope: 'session',
        deferred: false,
        confirmationRequired: false,
        confirmationMessage: null,
      });
      const current = controller({
        setModel,
        catalog: { ...catalog(), deferred: { provider: 'anthropic', model: 'claude-expensive' } },
      });
      renderSelector(current, { busy: true });
      openMenu();
      let pending!: Promise<void>;
      act(() => {
        pending = option('anthropic', 'claude-expensive').props.onClick();
      });
      const deferred = {
        provider: 'anthropic',
        model: 'claude-expensive',
        scope: 'session' as const,
        deferred: true,
        confirmationRequired: false,
        confirmationMessage: null,
      };
      if (!eventFirst)
        await act(async () => {
          resolve(deferred);
          await pending;
        });
      await act(async () =>
        listener({
          ownerId: 1,
          receivedAt: 1,
          type: 'session.updated',
          session_id: 'public-session',
          payload: {
            operation: 'model',
            status: 'confirmation_required',
            target_provider: 'anthropic',
            target_model: 'claude-expensive',
            confirm: 'main-process-token',
            confirm_message: 'Confirm this deferred model.',
            payload: { provider: 'anthropic', model: 'claude-expensive' },
            committed_provider: 'anthropic',
            committed_model: 'claude-session',
          },
        })
      );
      if (eventFirst)
        await act(async () => {
          resolve(deferred);
          await pending;
        });
      expect(text(renderer!.root.findByProps({ role: 'alertdialog' }))).toContain(
        'This model costs more. Use it anyway?'
      );
      expect(
        renderer!.root.findByProps({ 'data-oria-core-model-trigger': true }).props['aria-label']
      ).toBe('Anthropic / claude-session');
      expect(current.setSessionModelCapability).not.toHaveBeenCalled();
      await act(async () =>
        renderer!.root.findByProps({ 'data-confirm-expensive-model': true }).props.onClick()
      );
      expect(setModel).toHaveBeenNthCalledWith(2, {
        provider: 'anthropic',
        model: 'claude-expensive',
        scope: 'session',
        sessionId: 'public-session',
        confirmExpensiveModel: true,
      });
    }
  );

  it('isolates deferred events from other sessions, superseded picks and retired listeners', async () => {
    const listeners: Array<(event: PublicOriaCoreHostEvent) => void> = [];
    const currentListener = () => listeners.at(-1) ?? (() => {});
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          onEvent: (next: (typeof listeners)[number]) => {
            listeners.push(next);
            return vi.fn();
          },
        },
      },
    });
    const current = controller({
      setModel: vi.fn(async (input) => ({
        ...input,
        deferred: true,
        confirmationRequired: false,
        confirmationMessage: null,
      })),
    });
    renderSelector(current, { busy: true });
    openMenu();
    await act(async () => option('anthropic', 'claude-basic').props.onClick());
    const event = (
      target = 'claude-expensive',
      session = 'public-session'
    ): PublicOriaCoreHostEvent => ({
      ownerId: 1,
      receivedAt: 1,
      type: 'session.updated',
      session_id: session,
      payload: {
        operation: 'model',
        status: 'confirmation_required',
        target_provider: 'anthropic',
        target_model: target,
        confirm_message: 'Must stay hidden.',
      },
    });
    await act(async () => {
      currentListener()(event('claude-basic', 'another-session'));
      currentListener()(event());
      currentListener()(event('not-in-catalog'));
    });
    expect(renderer!.root.findAllByProps({ role: 'alertdialog' })).toHaveLength(0);
    const old = currentListener();
    act(() =>
      renderer!.update(
        <ModelSelector
          {...initialProps}
          profile="writer"
          sessionId="writer-session"
          controller={controller({ catalog: { ...catalog(), profile: 'writer' } })}
        />
      )
    );
    await act(async () => old(event('claude-basic')));
    expect(renderer!.root.findAllByProps({ role: 'alertdialog' })).toHaveLength(0);
    const last = currentListener();
    act(() => renderer!.unmount());
    renderer = undefined;
    last(event('claude-basic', 'writer-session'));
    expect(current.refresh).not.toHaveBeenCalled();
  });

  it.each([undefined, 'committed', 'refused'])(
    'reconciles a deferred model boundary event with status=%s',
    async (status) => {
      let listener: (event: PublicOriaCoreHostEvent) => void = () => {};
      vi.stubGlobal('window', {
        electronAPI: {
          oriaCore: {
            onEvent: (next: typeof listener) => {
              listener = next;
              return vi.fn();
            },
          },
        },
      });
      const current = controller({
        setModel: vi.fn(async (input) => ({
          ...input,
          deferred: true,
          confirmationRequired: false,
          confirmationMessage: null,
        })),
      });
      renderSelector(current);
      openMenu();
      await act(async () => option('anthropic', 'claude-basic').props.onClick());
      await act(async () =>
        listener({
          ownerId: 1,
          receivedAt: 1,
          type: 'session.updated',
          session_id: 'public-session',
          payload: {
            operation: 'model',
            ...(status ? { status } : {}),
            ...(status === 'refused'
              ? {
                  target_model: 'claude-basic',
                  model: 'claude-session',
                  reason: 'target unavailable',
                }
              : { model: 'claude-basic' }),
            provider: 'anthropic',
            revision: 8,
            execution_generation: 3,
          },
        })
      );
      expect(current.refresh).toHaveBeenCalledExactlyOnceWith({ force: true });
      expect(
        renderer!.root.findByProps({ 'data-oria-core-model-trigger': true }).props['aria-label']
      ).toBe(status === 'refused' ? 'Anthropic / claude-session' : 'Anthropic / claude-basic');
      openMenu();
      expect(text(renderer!)).not.toContain('Applies next turn');
    }
  );

  it('keeps a fresh boundary confirmation when it arrives during a confirmation resend', async () => {
    let listener: (event: PublicOriaCoreHostEvent) => void = () => {};
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: {
          onEvent: (next: typeof listener) => {
            listener = next;
            return vi.fn();
          },
        },
      },
    });
    const result = {
      provider: 'anthropic',
      model: 'claude-expensive',
      scope: 'session' as const,
      deferred: true,
      confirmationRequired: false,
      confirmationMessage: null,
    };
    let resolve!: (value: PublicOriaCoreSetModelResult) => void;
    const setModel = vi
      .fn()
      .mockResolvedValueOnce(result)
      .mockReturnValueOnce(
        new Promise<PublicOriaCoreSetModelResult>((done) => {
          resolve = done;
        })
      )
      .mockResolvedValueOnce({ ...result, deferred: false });
    renderSelector(controller({ setModel }), { busy: true });
    openMenu();
    await act(async () => option('anthropic', 'claude-expensive').props.onClick());
    const event = (token: string): PublicOriaCoreHostEvent => ({
      ownerId: 1,
      receivedAt: 1,
      type: 'session.updated',
      session_id: 'public-session',
      payload: {
        operation: 'model',
        status: 'confirmation_required',
        target_provider: 'anthropic',
        target_model: 'claude-expensive',
        confirm: token,
        confirm_message: `Confirm ${token}`,
        committed_provider: 'anthropic',
        committed_model: 'claude-session',
      },
    });
    await act(async () => listener(event('first-token')));
    let pending!: Promise<void>;
    act(() => {
      pending = renderer!.root
        .findByProps({ 'data-confirm-expensive-model': true })
        .props.onClick();
    });
    await act(async () => listener(event('fresh-token')));
    await act(async () => {
      resolve(result);
      await pending;
    });
    expect(text(renderer!.root.findByProps({ role: 'alertdialog' }))).toContain(
      'This model costs more. Use it anyway?'
    );
    expect(
      renderer!.root.findByProps({ 'data-oria-core-model-trigger': true }).props['aria-label']
    ).toBe('Anthropic / claude-session');
    await act(async () =>
      renderer!.root.findByProps({ 'data-confirm-expensive-model': true }).props.onClick()
    );
    expect(setModel).toHaveBeenCalledTimes(3);
    expect(setModel).toHaveBeenLastCalledWith({
      provider: 'anthropic',
      model: 'claude-expensive',
      scope: 'session',
      sessionId: 'public-session',
      confirmExpensiveModel: true,
    });
  });

  it.each([false, true])(
    'preserves mapped reasoning when commit precedes the RPC (deferred=%s)',
    async (deferred) => {
      let listener: (event: PublicOriaCoreHostEvent) => void = () => {};
      vi.stubGlobal('window', {
        electronAPI: {
          oriaCore: {
            onEvent: (next: typeof listener) => {
              listener = next;
              return vi.fn();
            },
          },
        },
      });
      const base = catalog();
      base.providers[0].models.push(model('anthropic', 'qwen3-32b'));
      let resolve!: (value: PublicOriaCoreSetModelResult) => void;
      const current = controller({
        catalog: base,
        setModel: vi.fn(
          () =>
            new Promise<PublicOriaCoreSetModelResult>((done) => {
              resolve = done;
            })
        ),
      });
      const { onCapabilitySelectionChange } = renderSelector(current, {
        capabilitySelection: {
          fast: false,
          reasoningEffort: 'high',
          reasoningIntent: 'deep',
        },
      });
      openMenu();
      let pending!: Promise<void>;
      act(() => {
        pending = option('anthropic', 'qwen3-32b').props.onClick();
      });
      await act(async () =>
        listener({
          ownerId: 1,
          receivedAt: 1,
          type: 'session.updated',
          session_id: 'public-session',
          payload: {
            operation: 'model',
            provider: 'anthropic',
            model: 'qwen3-32b',
            revision: 8,
            execution_generation: 3,
          },
        })
      );
      await act(async () => {
        resolve({
          provider: 'anthropic',
          model: 'qwen3-32b',
          scope: 'session',
          deferred,
          confirmationRequired: false,
          confirmationMessage: null,
        });
        await pending;
      });
      expect(onCapabilitySelectionChange).toHaveBeenCalledWith({
        fast: false,
        reasoningEffort: 'medium',
        reasoningIntent: 'deep',
      });
      expect(current.setSessionModelCapability).toHaveBeenCalledExactlyOnceWith({
        sessionId: 'public-session',
        capability: 'reasoning',
        value: 'medium',
      });
      openMenu();
      expect(text(renderer!)).not.toContain('Applies next turn');
    }
  );

  it.each([
    { failure: 'switch failed', message: 'switch failed' },
    {
      failure: 'session not found',
      message: 'This conversation is no longer available. Open it again.',
    },
    { failure: 'Hermes model switch failed', message: 'Oria Core model switch failed' },
  ])(
    'keeps the committed session model and scope after a failed switch: $failure',
    async ({ failure, message }) => {
      const current = controller({
        setModel: vi.fn(async () => {
          throw new Error(failure);
        }),
      });
      const { onCapabilitySelectionChange } = renderSelector(current);
      openMenu();
      const priorLabel = renderer!.root.findByProps({ 'data-oria-core-model-trigger': true }).props[
        'aria-label'
      ];
      await act(async () => option('anthropic', 'claude-basic').props.onClick());

      expect(
        renderer!.root.findByProps({ 'data-oria-core-model-trigger': true }).props['aria-label']
      ).toBe(priorLabel);
      expect(current.setModel).toHaveBeenCalledExactlyOnceWith({
        provider: 'anthropic',
        model: 'claude-basic',
        scope: 'session',
        sessionId: 'public-session',
      });
      expect(onCapabilitySelectionChange).not.toHaveBeenCalled();
      expect(option('anthropic', 'claude-basic')).toBeTruthy();
      const alert = renderer!.root.findByProps({ 'data-oria-core-model-error': true });
      expect(alert.children[0]).toBe(message);
      expect(alert.props.title).toBe(message);
    }
  );

  it('opens model management with the same Profile and exact provider slug', () => {
    const { onManageModels } = renderSelector(controller());
    openMenu();

    act(() => renderer!.root.findByProps({ 'data-manage-oria-core-models': true }).props.onClick());

    expect(onManageModels).toHaveBeenCalledWith({ profile: 'qa', provider: 'anthropic' });
  });

  it('fails closed with retry when committed inventory is unavailable', async () => {
    const current = controller({ catalog: null, error: 'inventory unavailable' });
    const { onRunDiagnostics } = renderSelector(current);

    expect(text(renderer!)).toContain('inventory unavailable');
    expect(text(renderer!)).toContain('Retry');
    expect(text(renderer!)).not.toContain('claude-sonnet-4-20250514');
    await act(async () =>
      renderer!.root.findByProps({ 'data-retry-oria-core-models': true }).props.onClick()
    );
    expect(current.refresh).toHaveBeenCalledWith({ force: true });
    expect(onRunDiagnostics).not.toHaveBeenCalled();
  });

  it('shows friendly catalog copy instead of raw internals and does not truncate it', () => {
    const current = controller({
      catalog: null,
      error: 'Oria Core model catalog current identity is missing from the catalog',
    });
    renderSelector(current, { language: 'zh' });

    const status = renderer!.root.findByProps({ 'data-oria-core-model-error': true });
    expect(status.props.children).toBe('当前模型不在列表中，请另选一个模型或运行诊断。');
    expect(status.props.title).toBe('当前模型不在列表中，请另选一个模型或运行诊断。');
    expect(status.props.className).toContain('break-words');
    expect(status.props.className).not.toContain('truncate');
    expect(text(renderer!)).not.toContain('Oria Core model catalog current identity');
    expect(text(renderer!)).not.toContain('missing from the catalog');
    expect(text(renderer!)).toContain('重试');
  });

  it('maps invalid catalog authority to friendly English copy', () => {
    const current = controller({
      catalog: null,
      error:
        "Error invoking remote method 'oria-engine:list-model-options': Error: Hermes returned an invalid model catalog authority",
    });
    renderSelector(current, { language: 'en' });

    const status = renderer!.root.findByProps({ 'data-oria-core-model-error': true });
    expect(status.props.children).toBe(
      'The current model is not in the catalog. Choose another model or run diagnostics.'
    );
    expect(text(renderer!)).not.toContain('invalid model catalog authority');
    expect(text(renderer!)).not.toContain('Error invoking remote method');
  });

  it('marks a missing session-current stand-in unavailable on the trigger label (en)', () => {
    renderSelector(controller({ catalog: missingSessionCurrentCatalog() }));

    const label = renderer!.root.findByProps({ 'data-oria-core-model-trigger': true }).props[
      'aria-label'
    ];
    expect(label).toContain('claude-gone');
    expect(label).toContain('Unavailable in the current catalog');
  });

  it('marks a missing current stand-in unavailable on the trigger label (zh)', () => {
    renderSelector(controller({ catalog: missingCurrentCatalog() }), { language: 'zh' });

    const label = renderer!.root.findByProps({ 'data-oria-core-model-trigger': true }).props[
      'aria-label'
    ];
    expect(label).toContain('claude-gone');
    expect(label).toContain('当前目录中不可用');
  });

  it('labels a synthesized missing-provider stand-in with the unavailable status instead of inventory copy', () => {
    renderSelector(controller({ catalog: missingProviderCatalog() }));

    const label = renderer!.root.findByProps({ 'data-oria-core-model-trigger': true }).props[
      'aria-label'
    ];
    expect(label).toContain('custom-mid');
    expect(label).toContain('Unavailable in the current catalog');
    expect(label).not.toContain('Model inventory unavailable');
  });

  it('disables the stand-in model row, shows its unavailable status, and never submits it', async () => {
    const current = controller({ catalog: missingSessionCurrentCatalog() });
    renderSelector(current);
    openMenu();

    const standInRow = option('anthropic', 'claude-gone');
    expect(standInRow.props.disabled).toBe(true);
    expect(text(standInRow)).toContain('Unavailable in the current catalog');

    await act(async () => standInRow.props.onClick());
    expect(current.setModel).not.toHaveBeenCalled();

    // A real model in the same list keeps its normal selection flow.
    await act(async () => option('anthropic', 'claude-basic').props.onClick());
    expect(current.setModel).toHaveBeenCalledWith({
      provider: 'anthropic',
      model: 'claude-basic',
      scope: 'session',
      sessionId: 'public-session',
    });
  });

  it('does not adopt a stand-in as the draft model without a session', async () => {
    const current = controller({ catalog: missingSessionCurrentCatalog() });
    const { onDraftModelChange } = renderSelector(current, { sessionId: null });
    openMenu();

    await act(async () => option('anthropic', 'claude-gone').props.onClick());
    expect(onDraftModelChange).not.toHaveBeenCalled();

    await act(async () => option('anthropic', 'claude-basic').props.onClick());
    expect(onDraftModelChange).toHaveBeenCalledWith({
      provider: 'anthropic',
      model: 'claude-basic',
    });
  });
});
