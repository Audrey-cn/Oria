import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createElement, Fragment, useState } from 'react';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const legacyLoadProviderCards = vi.hoisted(() => vi.fn(async () => []));

vi.mock('../../src/shared/ui/modelSelectorData', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/shared/ui/modelSelectorData')>()),
  loadProviderCards: legacyLoadProviderCards,
}));

vi.mock('../../src/features/plugin-management', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/features/plugin-management')>()),
  usePluginManagement: () => ({
    builtinPlugins: [],
    plugins: [],
    marketplacePlugins: [],
    marketplaceSources: [],
    pluginErrors: {},
    refreshBuiltin: vi.fn(async () => undefined),
    refreshMarketplace: vi.fn(async () => undefined),
    refreshPlugins: vi.fn(async () => undefined),
    addMarketplaceSource: vi.fn(),
    installFromMarketplace: vi.fn(),
    installLocalPackage: vi.fn(),
    installOrUpdateBuiltin: vi.fn(),
    refreshMarketplaceSource: vi.fn(),
    removeMarketplaceSource: vi.fn(),
    removePlugin: vi.fn(),
    repairBuiltin: vi.fn(),
    repairBuiltinIntegration: vi.fn(),
    requestBuiltinPermissions: vi.fn(),
    selectAndInstallLocalPackage: vi.fn(),
    setBuiltinEnabled: vi.fn(),
    setPluginEnabled: vi.fn(),
    uninstallBuiltin: vi.fn(),
    updateFromMarketplace: vi.fn(),
  }),
  useConnectorSnapshots: () => null,
  projectConnectorSnapshotRows: () => [],
}));

vi.mock('../../src/features/mcp-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/features/mcp-config')>()),
  useMcpConnections: () => ({ connections: [] }),
  McpServerManager: () => null,
}));

import { useAutomationManagement } from '../../src/features/automation-management/model/useAutomationManagement';
import { useAutomationUiState } from '../../src/features/automation-management/model/useAutomationUiState';
import {
  createOriaCoreAutomationModelSource,
  readOriaCoreAuxiliaryModelOptions,
} from '../../src/features/automation-management/model/types';
import { AutomationListRows } from '../../src/features/automation-management/ui/AutomationListRows';
import { CompactModelControl } from '../../src/features/automation-management/ui/CompactToolbarControls';
import { SkillsAndPluginsHub } from '../../src/widgets/codex-shell/ui/SkillsAndPluginsHub';
import type { AutomationFormState } from '../../src/features/automation-management/model/types';
import type { AppSettings } from '../../src/types';

const repoRoot = resolve(__dirname, '../..');

function source(relativePath: string): string {
  return readFileSync(join(repoRoot, relativePath), 'utf8');
}

interface TestModelOption {
  provider: string;
  model: string;
  name: string;
  providerName: string;
}

interface TestModelSource {
  profile: string | null;
  current: { provider: string; model: string };
  options: readonly TestModelOption[];
  contains(identity: { provider: string; model: string }): boolean;
}

function modelSource(
  profile: string | null,
  current: { provider: string; model: string },
  options: readonly TestModelOption[]
): TestModelSource {
  return {
    profile,
    current,
    options,
    contains: (identity) =>
      options.some(
        (option) => option.provider === identity.provider && option.model === identity.model
      ),
  };
}

const qaSource = modelSource('qa', { provider: 'qa-provider', model: 'qa-default' }, [
  {
    provider: 'qa-provider',
    model: 'qa-default',
    name: 'QA Default',
    providerName: 'QA Provider',
  },
  {
    provider: 'qa-provider',
    model: 'qa-fast',
    name: 'QA Fast',
    providerName: 'QA Provider',
  },
]);

const sharedIdentitySource = modelSource(
  'shared',
  { provider: 'shared-provider', model: 'shared-default' },
  [
    {
      provider: 'qa-provider',
      model: 'qa-default',
      name: 'QA Default',
      providerName: 'QA Provider',
    },
    {
      provider: 'shared-provider',
      model: 'shared-default',
      name: 'Shared Default',
      providerName: 'Shared Provider',
    },
  ]
);

const prodSource = modelSource('prod', { provider: 'prod-provider', model: 'prod-default' }, [
  {
    provider: 'prod-provider',
    model: 'prod-default',
    name: 'Prod Default',
    providerName: 'Prod Provider',
  },
]);

const settings: AppSettings = {
  theme: 'auto',
  language: 'en',
  modelProvider: 'openai-compatible-1784802071250',
  modelName: 'legacy-private-model',
  temperature: 0.7,
  maxTokens: 4096,
  modelIntelligence: 'standard',
  modelSpeed: 'standard',
  modelThinkingMode: 'auto',
  userName: 'User',
  userAvatar: 'default',
  reduceMotion: false,
  showProjectsInSidebar: true,
  showChatGroupTitleInSidebar: true,
  inAppNotifications: true,
  systemNotifications: true,
  permissionMode: 'cautious',
  guardianMode: 'standard',
  urlApprovalMode: 'ask-for-new',
  allowedOrigins: [],
  downloadApprovalMode: 'ask-for-new-host',
  shellConfirmation: true,
  fileWriteConfirmation: true,
  telemetryEnabled: false,
  memoryEnabled: true,
  contextSyncEnabled: true,
  autoApproveReadOnly: true,
  worktreeIsolation: false,
  showLineNumbers: true,
  threadDetailLevel: 'normal',
  projectInstructions: '',
  commandExecutorConfig: { maxConcurrent: 3, defaultTimeout: 300_000, sandboxMode: true },
  appServerEnabled: false,
  appServerPort: 4193,
  wslPathAutoConvert: false,
};

function emptyForm(): AutomationFormState {
  return {
    id: '',
    name: '',
    description: '',
    command: '',
    agentPrompt: '',
    modelProvider: '',
    modelName: '',
    modelIntelligence: 'standard',
    modelSpeed: 'standard',
    modelThinkingMode: 'auto',
    enabled: true,
    schedule: 'manual',
    intervalMinutes: '60',
    cronExpression: '',
    rrule: '',
    heartbeat: '',
    triggers: [],
  };
}

function ModelControlHarness({ model }: { model: TestModelSource }) {
  const [form, setForm] = useState(emptyForm);
  const [openMenuId, setOpenMenuId] = useState<null | 'model'>(null);
  return createElement(
    Fragment,
    null,
    createElement(CompactModelControl, {
      ...({ modelSource: model } as object),
      t: { automationModel: 'Model' },
      appSettings: settings,
      automationForm: form,
      setAutomationForm: setForm,
      openMenuId,
      setOpenMenuId,
      closeScheduleMenu: () => undefined,
    }),
    createElement('output', {
      'data-selected-model': `${form.modelProvider}\u0000${form.modelName}`,
    })
  );
}

type Management = ReturnType<typeof useAutomationManagement>;
let management: Management | null = null;

function ManagementHarness({
  model,
  enabled = false,
  serviceEnabled,
  sessionId,
}: {
  model: TestModelSource | null;
  enabled?: boolean;
  serviceEnabled?: boolean;
  sessionId?: string;
}) {
  management = useAutomationManagement({
    enabled,
    serviceEnabled,
    labels: {
      pluginNoDesktop: 'Desktop unavailable',
      automationFetchError: 'Automation failed',
    },
    sessionId,
    modelSource: model,
  } as never);
  return null;
}

type AutomationUiState = ReturnType<typeof useAutomationUiState>;
let automationUiState: AutomationUiState | null = null;
let initializedForm: AutomationFormState | null = null;

function UiStateHarness({ model }: { model: TestModelSource | null }) {
  automationUiState = useAutomationUiState({
    t: {},
    appSettings: settings,
    automations: [],
    setIsAutomationFormOpen: vi.fn(),
    automationForm: emptyForm(),
    setAutomationForm: (next) => {
      initializedForm = typeof next === 'function' ? next(initializedForm ?? emptyForm()) : next;
    },
    setAutomationError: vi.fn(),
    openAutomationForm: vi.fn(),
    saveAutomation: vi.fn(async () => false),
    modelSource: model,
  } as never);
  return null;
}

describe('Hermes automation model consumer authority', () => {
  let renderer: RenderedTree | null = null;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', {
      innerWidth: 1280,
      innerHeight: 800,
      electronAPI: {
        automations: {
          add: vi.fn(async (input) => ({ id: 'automation-1', ...input })),
          update: vi.fn(async (input) => input),
        },
      },
    });
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = null;
    management = null;
    automationUiState = null;
    initializedForm = null;
    legacyLoadProviderCards.mockClear();
    vi.unstubAllGlobals();
  });

  it('renders only the Profile-qualified source options and saves their exact identities', () => {
    act(() => {
      renderer = create(createElement(ModelControlHarness, { model: qaSource }));
    });

    const trigger = renderer!.root.findByProps({ 'aria-label': 'Model' });
    act(() =>
      trigger.props.onClick({
        stopPropagation: () => undefined,
        currentTarget: {
          getBoundingClientRect: () => ({ left: 20, right: 120, top: 700 }),
        },
      })
    );

    expect(renderer!.root.findAllByProps({ 'data-automation-model-option': true })).toHaveLength(2);
    expect(JSON.stringify(renderer!.toJSON())).toContain('QA Fast');
    expect(JSON.stringify(renderer!.toJSON())).not.toContain('legacy-private-model');

    act(() =>
      renderer!.root
        .findByProps({ 'data-automation-model-identity': 'qa-provider\u0000qa-fast' })
        .props.onClick()
    );
    expect(renderer!.root.findByType('output').props['data-selected-model']).toBe(
      'qa-provider\u0000qa-fast'
    );
  });

  it('keeps an exact selection across Profile changes and otherwise resets to the new current', () => {
    act(() => {
      renderer = create(createElement(ModelControlHarness, { model: qaSource }));
    });
    act(() => {
      renderer!.update(createElement(ModelControlHarness, { model: sharedIdentitySource }));
    });
    expect(renderer!.root.findByType('output').props['data-selected-model']).toBe(
      'qa-provider\u0000qa-default'
    );

    act(() => {
      renderer!.update(createElement(ModelControlHarness, { model: prodSource }));
    });
    expect(renderer!.root.findByType('output').props['data-selected-model']).toBe(
      'prod-provider\u0000prod-default'
    );
  });

  it('rejects a forged model identity before automation persistence', async () => {
    act(() => {
      renderer = create(createElement(ManagementHarness, { model: qaSource }));
    });
    act(() => {
      management!.setAutomationForm({
        ...emptyForm(),
        name: 'Daily QA',
        agentPrompt: 'Review QA.',
        modelProvider: 'openai-compatible-1784802071250',
        modelName: 'forged-model',
      });
    });

    let saved = true;
    await act(async () => {
      saved = await management!.saveAutomation();
    });

    expect(saved).toBe(false);
    expect(window.electronAPI.automations?.add).not.toHaveBeenCalled();
  });

  it('persists the exact canonical provider/model identity selected from the source', async () => {
    act(() => {
      renderer = create(createElement(ManagementHarness, { model: qaSource }));
    });
    act(() => {
      management!.setAutomationForm({
        ...emptyForm(),
        name: 'Daily QA',
        agentPrompt: 'Review QA.',
        modelProvider: 'qa-provider',
        modelName: 'qa-fast',
      });
    });

    let saved = false;
    await act(async () => {
      saved = await management!.saveAutomation();
    });

    expect(saved).toBe(true);
    expect(window.electronAPI.automations?.add).toHaveBeenCalledWith(
      expect.objectContaining({ modelProvider: 'qa-provider', modelName: 'qa-fast' })
    );
  });

  it('rejects a catalog row whose model identity belongs to a different provider', () => {
    expect(() =>
      createOriaCoreAutomationModelSource({
        profile: 'qa',
        current: { provider: 'provider-b', model: 'b-default' },
        providers: [
          {
            slug: 'provider-a',
            name: 'Provider A',
            configured: true,
            models: [{ provider: 'provider-b', model: 'cross-wired', name: 'Cross-wired' }],
          },
          {
            slug: 'provider-b',
            name: 'Provider B',
            configured: true,
            models: [{ provider: 'provider-b', model: 'b-default', name: 'B Default' }],
          },
        ],
      })
    ).toThrow('mismatched provider identity');
  });

  it('projects only configured provider rows from the Profile catalog', () => {
    const source = createOriaCoreAutomationModelSource({
      profile: 'qa',
      current: { provider: 'provider-a', model: 'a-default' },
      providers: [
        {
          slug: 'provider-a',
          name: 'Provider A',
          configured: true,
          models: [{ provider: 'provider-a', model: 'a-default', name: 'A Default' }],
        },
        {
          slug: 'provider-b',
          name: 'Provider B',
          configured: false,
          models: [{ provider: 'provider-b', model: 'b-hidden', name: 'B Hidden' }],
        },
      ],
    });

    expect(source.options.map(({ provider, model }) => ({ provider, model }))).toEqual([
      { provider: 'provider-a', model: 'a-default' },
    ]);
    expect(source.contains({ provider: 'provider-b', model: 'b-hidden' })).toBe(false);
  });

  it('reads auxiliary rows only from the explicitly supplied slot source', () => {
    expect(readOriaCoreAuxiliaryModelOptions(null, 'vision')).toEqual([]);

    const visionOptions = [
      {
        provider: 'vision-provider',
        model: 'vision-default',
        name: 'Vision Default',
        providerName: 'Vision Provider',
      },
    ];
    const auxiliarySource = {
      profile: 'qa',
      optionsFor: (slot: 'compression' | 'vision' | 'other') =>
        slot === 'vision' ? visionOptions : [],
      contains: () => false,
    };

    expect(readOriaCoreAuxiliaryModelOptions(auxiliarySource, 'compression')).toEqual([]);
    expect(readOriaCoreAuxiliaryModelOptions(auxiliarySource, 'vision')).toBe(visionOptions);
  });

  it.each([
    ['unavailable', null, { provider: '', model: '' }],
    ['Profile source', qaSource, qaSource.current],
  ] as const)(
    'initializes a shared automation draft from the resolved %s without Legacy settings',
    (_label, model, expected) => {
      act(() => {
        renderer = create(createElement(UiStateHarness, { model }));
      });

      act(() => automationUiState!.openManualComposer());

      expect(initializedForm).toMatchObject({
        modelProvider: expected.provider,
        modelName: expected.model,
      });
      expect(JSON.stringify(initializedForm)).not.toContain('openai-compatible-1784802071250');
      expect(JSON.stringify(initializedForm)).not.toContain('legacy-private-model');
    }
  );

  it('keeps a null-source shared Hub free of Legacy model sentinels and loader calls', async () => {
    const listLegacyAutomations = vi.fn(async () => ({
      automations: [
        {
          id: 'legacy-automation',
          name: 'Legacy automation',
          description: 'Legacy definition without an explicit model.',
          command: 'echo legacy',
          enabled: true,
          schedule: 'manual',
          createdAt: '2026-08-16T00:00:00.000Z',
          updatedAt: '2026-08-16T00:00:00.000Z',
          status: 'pending',
        },
      ],
    }));
    window.electronAPI.automations!.list = listLegacyAutomations;

    await act(async () => {
      renderer = create(
        createElement(SkillsAndPluginsHub, {
          settings,
          initialPage: 'automations',
          automationModelSource: null,
          onClose: vi.fn(),
        })
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const rendered = JSON.stringify(renderer!.toJSON());
    expect(rendered).not.toContain('openai-compatible-1784802071250');
    expect(rendered).not.toContain('legacy-private-model');
    expect(legacyLoadProviderCards).not.toHaveBeenCalled();
    expect(listLegacyAutomations).not.toHaveBeenCalled();
  });

  it('renders unavailable for a null-source automation row without exposing Legacy settings', () => {
    const item = {
      id: 'legacy-automation',
      name: 'Legacy automation',
      description: 'Legacy definition.',
      command: 'echo legacy',
      modelProvider: 'openai-compatible-1784802071250',
      modelName: 'legacy-private-model',
      enabled: true,
      schedule: 'manual',
      createdAt: '2026-08-16T00:00:00.000Z',
      updatedAt: '2026-08-16T00:00:00.000Z',
      status: 'pending',
    } as const;

    act(() => {
      renderer = create(
        createElement(AutomationListRows, {
          t: { automationModel: 'Model' },
          appSettings: settings,
          modelSource: null,
          items: [item],
          selectedAutomation: item,
          healthStatuses: {},
          rowMenuId: null,
          setRowMenuId: vi.fn(),
          selectAutomation: vi.fn(),
          editAutomation: vi.fn(),
          runAutomation: vi.fn(async () => undefined),
          removeAutomation: vi.fn(async () => undefined),
          setAutomationEnabled: vi.fn(async () => undefined),
        } as never)
      );
    });

    const rendered = JSON.stringify(renderer!.toJSON());
    expect(rendered).toContain('Model unavailable');
    expect(rendered).not.toContain('openai-compatible-1784802071250');
    expect(rendered).not.toContain('legacy-private-model');
  });

  it('does not subscribe to or execute the Legacy automation service when disabled', async () => {
    const unsubscribe = vi.fn();
    const list = vi.fn(async () => ({ automations: [] }));
    const onUpdated = vi.fn(() => unsubscribe);
    const runNow = vi.fn(async () => ({ id: 'automation-1' }));
    Object.assign(window.electronAPI.automations!, { list, onUpdated, runNow });

    await act(async () => {
      renderer = create(
        createElement(ManagementHarness, {
          model: null,
          enabled: true,
          serviceEnabled: false,
          sessionId: 'session-1',
        })
      );
      await Promise.resolve();
    });
    await act(async () => management!.runAutomation('automation-1'));

    expect(list).not.toHaveBeenCalled();
    expect(onUpdated).not.toHaveBeenCalled();
    expect(runNow).not.toHaveBeenCalled();
  });

  it('keeps Hermes consumers free of legacy model authorities', () => {
    const forbidden = /providerConfig|useModelManagement|modelSelectorData|loadProviderCards/u;
    for (const consumer of [
      'src/features/automation-management/ui/CompactToolbarControls.tsx',
      'src/features/automation-management/model/useAutomationManagement.ts',
      'src/widgets/codex-shell/ui/SkillsAndPluginsHub.tsx',
      'src/modules/oria-shell/components/OriaCoreChatShell.tsx',
    ]) {
      expect(source(consumer), consumer).not.toMatch(forbidden);
    }
    expect(source('src/widgets/codex-shell/ui/SkillsAndPluginsHub.tsx')).not.toContain(
      'useLegacyAutomationModelSource'
    );
  });

  it('declares a dedicated slot-keyed auxiliary source instead of reusing the main catalog', () => {
    const modelContract = source('src/features/automation-management/model/types.ts');
    expect(modelContract).toContain('interface OriaCoreAuxiliaryModelSource');
    expect(modelContract).toContain('optionsFor(slot: OriaCoreAuxiliaryModelSlot)');
    expect(modelContract).not.toMatch(/OriaCoreAuxiliaryModelSource[^}]+AutomationModelSource/u);
  });
});
