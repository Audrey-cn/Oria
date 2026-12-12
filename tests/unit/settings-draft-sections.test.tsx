import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OriaCoreModelManagementSection } from '../../src/features/model-management/ui/OriaCoreModelManagementSection';
import type { OriaCoreModelCatalogController } from '../../src/modules/oria-shell';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';
import { ChatSettingsSection } from '../../src/widgets/settings-shell/ui/ChatSettingsSection';
import { EnvCredentialsSection } from '../../src/widgets/settings-shell/ui/EnvCredentialsSection';

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function expectCleanThenDirty(onDirtyChange: ReturnType<typeof vi.fn>) {
  expect(onDirtyChange).toHaveBeenCalledWith(false);
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);
}

function findSaveButton(renderer: RenderedTree, label: string) {
  const button = renderer.root.findAll(
    (node) => node.type === 'button' && node.props.children === label
  )[0];
  if (!button) throw new Error(`save button not found: ${label}`);
  return button;
}

function findButton(renderer: RenderedTree, label: string) {
  return findSaveButton(renderer, label);
}

const chatValues = {
  personality: '',
  timezone: '',
  imageInputMode: 'auto',
  showReasoning: true,
};

function modelController(): OriaCoreModelCatalogController {
  return {
    catalog: {
      profile: 'qa',
      current: { provider: 'anthropic', model: 'claude' },
      sessionCurrent: null,
      deferred: null,
      refreshedAt: '2026-08-20T00:00:00.000Z',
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
          authKind: 'api_key',
          warning: null,
          models: [
            {
              provider: 'anthropic',
              model: 'claude',
              name: 'Claude',
              featured: true,
              supportsFast: true,
              supportsReasoning: true,
              contextWindow: 200_000,
              inputPrice: 3,
              outputPrice: 15,
              warning: null,
            },
          ],
        },
      ],
    },
    availableProviders: [],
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
    loadAdvancedModelSettings: vi.fn(async () => ({
      profile: 'qa',
      auxiliary: { main: null, tasks: [] },
      moa: {
        defaultPreset: 'default',
        activePreset: '',
        presetCount: 0,
        enabledPresetCount: 0,
        defaultPresetComplete: false,
        enabled: false,
        aggregator: null,
        referenceModelCount: 0,
      },
    })),
    setModel: vi.fn(),
    saveModelProviderKey: vi.fn(),
    disconnectModelProvider: vi.fn(),
    startModelProviderAuth: vi.fn(),
    getModelProviderAuthStatus: vi.fn(),
    completeModelProviderAuth: vi.fn(),
    cancelModelProviderAuth: vi.fn(),
    testCustomModelProvider: vi.fn(),
    upsertCustomModelProvider: vi.fn(),
    preflightDeleteCustomModelProvider: vi.fn(),
    deleteCustomModelProvider: vi.fn(),
    preflightCopyProfileModels: vi.fn(),
    copyProfileModels: vi.fn(),
    repairSessionModelIdentity: vi.fn(),
    cancelMutation: vi.fn(),
  } as unknown as OriaCoreModelCatalogController;
}

describe('Settings draft lifecycle', () => {
  let renderer: RenderedTree | undefined;

  beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('reports Models custom-provider drafts', async () => {
    const onDirtyChange = vi.fn();
    act(() => {
      renderer = create(
        <OriaCoreModelManagementSection
          controller={modelController()}
          language="en"
          labels={i18n.en}
          profiles={['qa']}
          selectedProfile="qa"
          onDirtyChange={onDirtyChange}
        />
      );
    });
    act(() =>
      renderer!.root.findByProps({ 'data-model-center-add-provider': true }).props.onClick()
    );
    act(() =>
      renderer!.root
        .findByProps({ 'data-model-center-create-custom-provider': true })
        .props.onClick()
    );

    expectCleanThenDirty(onDirtyChange);
  });

  it('reports General/chat patch drafts', async () => {
    vi.useFakeTimers();
    const onDirtyChange = vi.fn();
    const getChatConfig = vi.fn(async () => ({ profile: null, values: chatValues }));
    const saveChatConfig = vi.fn(async ({ patch }) => ({
      profile: null,
      values: { ...chatValues, ...patch },
    }));
    getChatConfig.mockRejectedValueOnce(new Error('chat load failed'));
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      electronAPI: {
        oriaCore: {
          getChatConfig,
          saveChatConfig,
        },
        dataUrlLimits: { get: vi.fn(async () => ({ ok: true, maxFileSizeMb: 16 })) },
      },
    });
    await act(async () => {
      renderer = create(<ChatSettingsSection language="en" onDirtyChange={onDirtyChange} />);
    });
    await settle();
    expect(renderer!.root.findByProps({ role: 'alert' })).toBeTruthy();
    expect(JSON.stringify(renderer!.toJSON())).toContain('chat load failed');
    getChatConfig.mockRejectedValueOnce(new Error('chat refresh failed'));
    await act(async () => findButton(renderer!, 'Refresh').props.onClick());
    expect(renderer!.root.findByProps({ role: 'alert' })).toBeTruthy();
    expect(JSON.stringify(renderer!.toJSON())).toContain('chat refresh failed');
    getChatConfig.mockResolvedValueOnce({
      profile: null,
      values: { ...chatValues, personality: 'Reloaded' },
    });
    await act(async () => findButton(renderer!, 'Refresh').props.onClick());
    await settle();
    expect(renderer!.root.findByProps({ 'data-chat-field': 'personality' }).props.value).toBe(
      'Reloaded'
    );
    expect(renderer!.root.findAll((node) => node.props.role === 'alert')).toHaveLength(0);
    expect(getChatConfig).toHaveBeenCalledTimes(3);
    expect(saveChatConfig).not.toHaveBeenCalled();
    act(() =>
      renderer!.root.findByProps({ 'data-chat-field': 'personality' }).props.onChange({
        target: { value: 'Direct' },
      })
    );
    expectCleanThenDirty(onDirtyChange);
    await act(async () => vi.advanceTimersByTimeAsync(499));
    expect(saveChatConfig).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    await settle();
    expect(saveChatConfig).toHaveBeenCalledTimes(1);
    expect(saveChatConfig).toHaveBeenCalledWith({
      profile: null,
      patch: { personality: 'Direct' },
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    saveChatConfig.mockRejectedValueOnce(new Error('chat write failed'));
    act(() =>
      renderer!.root.findByProps({ 'data-chat-field': 'personality' }).props.onChange({
        target: { value: 'Correctable' },
      })
    );
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(saveChatConfig).toHaveBeenLastCalledWith({
      profile: null,
      patch: { personality: 'Correctable' },
    });
    expect(JSON.stringify(renderer!.toJSON())).toContain('chat write failed');
    await settle();
    expect(renderer!.root.findByProps({ 'data-chat-field': 'personality' }).props.value).toBe(
      'Correctable'
    );
  });

  it('reports Environment per-key drafts', async () => {
    const onDirtyChange = vi.fn();
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        callback(0);
        return 1;
      },
      cancelAnimationFrame: vi.fn(),
      electronAPI: {
        oriaCore: {
          listEnvVars: vi.fn(async () => ({
            FIXTURE_TOKEN: {
              isSet: false,
              provider: 'fixture',
              providerLabel: 'Fixture',
              category: 'api-key',
              description: 'Fixture token',
              redactedValue: null,
            },
          })),
        },
      },
    });
    await act(async () => {
      renderer = create(<EnvCredentialsSection language="en" onDirtyChange={onDirtyChange} />);
    });
    await settle();
    // b2b961519 replaced the text action with a key-specific accessible icon button.
    const edit = renderer!.root.findByProps({ 'aria-label': 'Edit FIXTURE_TOKEN' });
    act(() => edit.props.onClick());
    const input = renderer!.root
      .findAllByType('input')
      .find((node) => node.props.type === 'password')!;
    act(() => input.props.onChange({ target: { value: 'secret' } }));
    expectCleanThenDirty(onDirtyChange);
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('secret');
    expect(renderer!.root.findAllByProps({ 'data-credential-category': 'models' })).toHaveLength(1);
    expect(renderer!.root.findAllByProps({ 'data-credential-editor-input': true })).toHaveLength(1);
  });
});
