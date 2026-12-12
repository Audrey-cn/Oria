import { renderToStaticMarkup } from 'react-dom/server';
import { act, create } from '../helpers/render-tree';
import { describe, expect, it, vi } from 'vitest';
import { resolveComposerControlVisibility } from '../../src/widgets/composer/ui/InputToolbar';
import { InputArea, resolveRunningSubmit } from '../../src/widgets/composer/ui/InputArea';
import { SettingsPanel } from '../../src/widgets/settings-shell/ui/SettingsPanel';
import { ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES } from '../../src/modules/oria-shell/model/oriaCoreProductShellCapabilities';
import { FULL_PRODUCT_SHELL_CAPABILITIES } from '../../src/shared/types/product-shell-capabilities';
import { resolveComposerTurnIntent } from '../../src/shared/utils/textareaSubmit';
import type { AppSettings } from '../../src/types';
import type { SettingsSection } from '../../src/widgets/settings-shell';
import { SidebarContent } from '../../src/widgets/codex-shell/ui/SidebarContent';
import { useSidebarStore } from '../../src/widgets/codex-shell/model/useSidebarStore';

const { chatsSectionProps, queuePanelProps, statusNoticeProps } = vi.hoisted(() => ({
  chatsSectionProps: [] as Array<Record<string, unknown>>,
  queuePanelProps: [] as Array<Record<string, unknown>>,
  statusNoticeProps: [] as Array<Record<string, unknown>>,
}));

vi.stubGlobal('window', {
  setTimeout: vi.fn(() => 1),
  clearTimeout: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  electronAPI: {},
});

const settings = {
  theme: 'auto',
  language: 'zh',
  modelProvider: 'anthropic',
  modelName: 'claude-sonnet-4-20250514',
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
  commandExecutorConfig: { maxConcurrent: 3, defaultTimeout: 300000, sandboxMode: true },
  appServerEnabled: false,
  appServerPort: 4193,
  wslPathAutoConvert: false,
  gitBranchPrefix: 'newcc/',
  gitCommitInstructions: '',
  gitPrInstructions: '',
} satisfies AppSettings;

function renderSettings(
  capabilities: typeof FULL_PRODUCT_SHELL_CAPABILITIES.settings,
  initialSection?: SettingsSection,
  onOpenCapabilityHub?: () => void,
  showArchivedSessions = false
) {
  return renderToStaticMarkup(
    <SettingsPanel
      isOpen
      inline
      capabilities={capabilities}
      settings={settings}
      initialSection={initialSection}
      onClose={vi.fn()}
      onUpdate={vi.fn()}
      onOpenCapabilityHub={onOpenCapabilityHub}
      showArchivedSessions={showArchivedSessions}
    />
  );
}

vi.mock('../../src/widgets/composer/ui/StatusNotice', () => ({
  StatusNotice: (props: Record<string, unknown>) => {
    statusNoticeProps.push(props);
    return null;
  },
}));

vi.mock('../../src/widgets/codex-shell/ui/ChatsSection', () => ({
  ChatsSection: (props: Record<string, unknown>) => {
    chatsSectionProps.push(props);
    return null;
  },
}));

function renderComposerWithRunningAction(
  runningSubmit: 'queue' | 'steer' | 'hidden',
  queuedTurns: Array<{ id: string; content: string; attachmentPaths: string[] }>,
  callbacks: {
    onRemoveQueuedTurn: (id: string) => void;
    onMoveQueuedTurn: (id: string, direction: 'up' | 'down') => void;
    onEditQueuedTurn: (id: string, text: string) => void;
    onSendQueuedTurnNow: (id: string) => void;
    onResumeQueue: () => void;
  }
) {
  renderToStaticMarkup(
    <InputArea
      sessionId={`composer-${runningSubmit}`}
      input="Keep the draft"
      isResponding
      modelProvider="ollama"
      modelName="qwen2.5"
      modelPreferences={{ intelligence: 'standard', speed: 'standard', thinking: 'auto' }}
      mode="agent"
      runMode="standard"
      language="en"
      hasMessages
      agentStatus="configured"
      capabilities={{ runningSubmit, attachments: false, goal: false }}
      queuedTurns={queuedTurns}
      onInputChange={vi.fn()}
      onSend={vi.fn()}
      onQueue={vi.fn()}
      {...callbacks}
      renderQueuePanel={(props) => {
        queuePanelProps.push(props);
        return null;
      }}
      onProviderChange={vi.fn()}
      onModelChange={vi.fn()}
      onModelPreferencesChange={vi.fn()}
      onOpenSettings={vi.fn()}
      onStop={vi.fn()}
      onSteer={vi.fn()}
    />
  );
  return statusNoticeProps.at(-1);
}

describe('product shell composer and settings visibility', () => {
  it('places the product identity row before true Context chips and the textarea', () => {
    const html = renderToStaticMarkup(
      <InputArea
        sessionId="identity-placement"
        input=""
        isResponding={false}
        modelProvider="ollama"
        modelName="qwen2.5"
        mode="agent"
        runMode="standard"
        language="en"
        hasMessages={false}
        agentStatus="configured"
        identityControls={<span data-test-product-identity>Workspace and Agent</span>}
        contextChips={[
          { id: 'attachment-context', kind: 'context', label: 'Context', title: 'brief.md' },
        ]}
        onInputChange={vi.fn()}
        onSend={vi.fn()}
        onOpenSettings={vi.fn()}
        onStop={vi.fn()}
        onSteer={vi.fn()}
      />
    );

    const identity = html.indexOf('data-composer-identity-controls');
    const context = html.indexOf('data-composer-context-chip');
    const textarea = html.indexOf('data-composer-input');
    expect(identity).toBeGreaterThanOrEqual(0);
    expect(identity).toBeLessThan(context);
    expect(context).toBeLessThan(textarea);
  });

  it('renders a localized accessible draft cancel control and invokes only its callback', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const onCancelDraft = vi.fn();
    let renderer!: ReturnType<typeof create>;
    act(() => {
      renderer = create(
        <InputArea
          sessionId="draft-cancel"
          input="Keep the draft"
          isResponding={false}
          modelProvider="ollama"
          modelName="qwen2.5"
          mode="agent"
          runMode="standard"
          language="en"
          hasMessages={false}
          agentStatus="configured"
          identityControls={<span>Workspace and Agent</span>}
          onCancelDraft={onCancelDraft}
          onInputChange={vi.fn()}
          onSend={vi.fn()}
          onOpenSettings={vi.fn()}
          onStop={vi.fn()}
          onSteer={vi.fn()}
        />
      );
    });

    try {
      const cancel = renderer.root.findByProps({ 'data-composer-cancel-draft': true });
      expect(cancel.props['aria-label']).toBe('Cancel new conversation');
      act(() => cancel.props.onClick());
      expect(onCancelDraft).toHaveBeenCalledOnce();
    } finally {
      act(() => renderer.unmount());
      vi.unstubAllGlobals();
    }
    expect(
      renderToStaticMarkup(
        <InputArea
          sessionId="draft-cancel-zh"
          input=""
          isResponding={false}
          modelProvider="ollama"
          modelName="qwen2.5"
          mode="agent"
          runMode="standard"
          language="zh"
          hasMessages={false}
          agentStatus="configured"
          identityControls={<span>工作区与代理</span>}
          onCancelDraft={vi.fn()}
          onInputChange={vi.fn()}
          onSend={vi.fn()}
          onOpenSettings={vi.fn()}
          onStop={vi.fn()}
          onSteer={vi.fn()}
        />
      )
    ).toContain('aria-label="取消新对话"');
  });

  it('keeps New chat out of the Recent section header', () => {
    useSidebarStore.setState({ organizeMode: 'all-chats', collapsedSections: {} });
    const onNew = vi.fn();
    const onNewRecent = vi.fn();
    const renderSidebar = (recent?: () => void) => {
      chatsSectionProps.length = 0;
      renderToStaticMarkup(
        <SidebarContent
          sessions={[]}
          projects={[]}
          currentSessionId=""
          settings={settings}
          onSelect={vi.fn()}
          onNew={onNew}
          onNewRecent={recent}
          onContextMenu={vi.fn()}
          onProjectContextMenu={vi.fn()}
          onSelectProject={vi.fn()}
          onCreateProject={vi.fn()}
        />
      );
      return chatsSectionProps.at(-1)?.onNew as (() => void) | undefined;
    };

    expect(renderSidebar(onNewRecent)).toBeUndefined();
    expect(onNewRecent).not.toHaveBeenCalled();
    expect(onNew).not.toHaveBeenCalled();

    expect(renderSidebar()).toBeUndefined();
    expect(onNew).not.toHaveBeenCalled();
  });

  it('shows only the Hermes queue action while a turn is running', () => {
    expect(
      resolveComposerControlVisibility({
        capabilities: ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES.composer,
        isResponding: true,
        isLocalComposerCommand: false,
      })
    ).toEqual({ attachments: true, goal: true, queue: true, steer: false });
  });

  it('routes running Enter to Hermes Queue instead of Steer', async () => {
    const onQueue = vi.fn().mockResolvedValue(true);
    const onSteer = vi.fn().mockResolvedValue(true);
    const result = await resolveRunningSubmit({
      action: ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES.composer.runningSubmit,
      content: 'adjust course',
      attachmentPaths: [],
      onQueue,
      onSteer,
    });
    expect(result).toBe(true);
    expect(onQueue).toHaveBeenCalledTimes(1);
    expect(onSteer).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'Meta+Enter', event: { key: 'Enter', shiftKey: false, metaKey: true } },
    { name: 'Control+Enter', event: { key: 'Enter', shiftKey: false, ctrlKey: true } },
  ])('routes running $name to Hermes Steer instead of Queue', async ({ event }) => {
    const onQueue = vi.fn().mockResolvedValue(true);
    const onSteer = vi.fn().mockResolvedValue(true);
    const intent = resolveComposerTurnIntent(event, {
      isResponding: true,
      isLocalComposerCommand: false,
    });

    const result = await resolveRunningSubmit({
      action: intent === 'steer' ? 'steer' : 'queue',
      content: 'adjust course',
      attachmentPaths: [],
      onQueue,
      onSteer,
    });

    expect(result).toBe(true);
    expect(onSteer).toHaveBeenCalledTimes(1);
    expect(onQueue).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'rejected Steer', action: 'steer' as const },
    { name: 'failed Queue', action: 'queue' as const },
  ])('preserves the input value after a $name', async ({ action }) => {
    const onQueue = vi.fn().mockResolvedValue(false);
    const onSteer = vi.fn().mockResolvedValue(false);
    let inputValue = 'Keep the truthful draft';

    const accepted = await resolveRunningSubmit({
      action,
      content: inputValue,
      attachmentPaths: [],
      onQueue,
      onSteer,
    });
    if (accepted) inputValue = '';

    expect(inputValue).toBe('Keep the truthful draft');
  });

  it('does not invoke a missing running-turn action', async () => {
    await expect(
      resolveRunningSubmit({
        action: 'hidden',
        content: 'keep draft',
        attachmentPaths: [],
        onSteer: vi.fn(),
      })
    ).resolves.toBe(false);
  });

  it('wires authoritative queue data and actions only for queue mode', () => {
    queuePanelProps.length = 0;
    const queuedTurns = [{ id: 'queued-1', content: 'Run after this turn', attachmentPaths: [] }];
    const callbacks = {
      onRemoveQueuedTurn: vi.fn(),
      onMoveQueuedTurn: vi.fn(),
      onEditQueuedTurn: vi.fn(),
      onSendQueuedTurnNow: vi.fn(),
      onResumeQueue: vi.fn(),
    };

    for (const action of ['steer', 'hidden'] as const) {
      const props = renderComposerWithRunningAction(action, queuedTurns, callbacks);
      expect(props).not.toHaveProperty('queuedTurns');
      expect(props).not.toHaveProperty('onRemoveQueuedTurn');
    }
    expect(queuePanelProps).toEqual([]);

    renderComposerWithRunningAction('queue', queuedTurns, callbacks);
    expect(queuePanelProps).toHaveLength(1);
    expect(queuePanelProps[0]?.queuedTurns).toBe(queuedTurns);
    expect(queuePanelProps[0]).toMatchObject(callbacks);
  });

  it('guards the standalone archived-session page behind the capability flag', () => {
    const hiddenHtml = renderSettings(FULL_PRODUCT_SHELL_CAPABILITIES.settings, 'data-privacy');
    const visibleHtml = renderSettings(
      FULL_PRODUCT_SHELL_CAPABILITIES.settings,
      'archived-chats',
      undefined,
      true
    );

    expect(hiddenHtml).not.toContain('data-settings-nav-item="archived-chats"');
    expect(visibleHtml).toMatch(/data-settings-nav-item="archived-chats"[^>]*aria-current="page"/);
    expect(visibleHtml).not.toMatch(
      /data-settings-nav-item="memory-context"[^>]*aria-current="page"/
    );
    expect(visibleHtml).not.toContain('data-settings-tab="data-privacy"');
    expect(hiddenHtml).not.toContain('data-archived-conversation-manager');
    expect(visibleHtml).toContain('data-archived-conversation-manager');
  });

  it('keeps the default Settings navigation grouped and bound only to real renderers', () => {
    const html = renderSettings(FULL_PRODUCT_SHELL_CAPABILITIES.settings);
    expect(
      Array.from(html.matchAll(/data-settings-nav-item="([^"]+)"/g), (match) => match[1])
    ).toEqual(['general', 'models', 'agent-channels', 'projects-workspaces', 'voice']);
    expect(
      Array.from(html.matchAll(/data-settings-nav-group="([^"]+)"/g), (match) => match[1])
    ).toEqual(['personal', 'integrations', 'archived']);
  });

  it('opens the first available tab when the host hides both personal pages and Models', () => {
    const capabilities = FULL_PRODUCT_SHELL_CAPABILITIES.settings;
    const html = renderSettings({
      ...capabilities,
      sections: { ...capabilities.sections, general: false, models: false },
    });
    expect(html).toMatch(/data-settings-nav-item="agent-channels"[^>]*aria-current="page"/);
    expect(html).toContain('data-settings-view="pocket-server"');
  });

  it('shows only Hermes-safe Settings rows and needs no capability handler', () => {
    const capabilities = ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES.settings;
    const generalHtml = renderSettings(capabilities, 'general');
    const advancedHtml = renderSettings(capabilities, 'advanced');

    expect(
      Array.from(generalHtml.matchAll(/data-settings-nav-item="([^"]+)"/g), (match) => match[1])
    ).toEqual(['general', 'models', 'agent-channels', 'projects-workspaces', 'voice']);
    expect(generalHtml).not.toContain('data-settings-nav-item="skills-plugins"');
    expect(advancedHtml).toMatch(/data-settings-utility-item="about"[^>]*aria-current="page"/);
    expect(advancedHtml).toMatch(/data-settings-tab="diagnostics"[^>]*aria-selected="true"/);
  });

  it.each(['permissions', 'capabilities', 'automations', 'plugins'] as const)(
    'fails closed when a Hermes Settings target requests %s',
    (initialSection) => {
      const html = renderSettings(
        ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES.settings,
        initialSection
      );
      expect(html).toMatch(/data-settings-nav-item="general"[^>]*aria-current="page"/);
      expect(html).toContain('data-settings-view="appearance"');
      expect(html).toContain('data-settings-row-id="appearance.theme"');
      expect(html).not.toContain('data-model-management-layout');
      expect(html).not.toContain('data-permission-settings');
      expect(html).not.toContain('data-settings-nav-item="skills-plugins"');
      expect(html).not.toContain('data-self-check');
    }
  );

  it.each(['sub-agents', 'connections', 'integrations'] as const)(
    'retains the available Models destination for the legacy %s link',
    (initialSection) => {
      const html = renderSettings(
        ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES.settings,
        initialSection
      );
      expect(html).toMatch(/data-settings-nav-item="models"[^>]*aria-current="page"/);
      expect(html).toContain('data-settings-editor="models"');
      expect(html).not.toContain('data-permission-settings');
      expect(html).not.toContain('data-settings-nav-item="skills-plugins"');
      expect(html).not.toContain('data-self-check');
    }
  );

  it('falls back to the available Git tab when SSH has no backend binding', () => {
    const html = renderSettings(ORIA_CORE_ROUND_1_PRODUCT_SHELL_CAPABILITIES.settings, 'ssh');
    expect(html).toMatch(/data-settings-nav-item="projects-workspaces"[^>]*aria-current="page"/);
    expect(html).toContain('data-settings-view="git"');
    expect(html).toContain('data-settings-view="git"');
    expect(html).not.toContain('data-settings-tab="ssh"');
    expect(html).not.toContain('data-settings-view="ssh"');
  });
});
