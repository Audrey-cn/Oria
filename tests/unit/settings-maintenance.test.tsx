import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type HostNode, type RenderedTree } from '../helpers/render-tree';
import { useState } from 'react';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AboutSettingsSection } from '../../src/features/settings-maintenance/ui/AboutSettingsSection';
import { DataSettingsSection } from '../../src/features/settings-maintenance/ui/DataSettingsSection';
import { ArchivedConversationManager } from '../../src/features/settings-maintenance/ui/ArchivedConversationManager';
import { MemorySettingsSection } from '../../src/features/settings-maintenance/ui/MemorySettingsSection';
import { NotificationsSection } from '../../src/features/settings-maintenance/ui/NotificationsSection';
import { ShortcutsSettingsSection } from '../../src/features/settings-maintenance/ui/ShortcutsSettingsSection';
import { LogsSection } from '../../src/features/logs/ui/LogsSection';
import * as selfCheckModel from '../../src/features/self-check/model';
import type { SelfCheckReport } from '../../src/features/self-check/model/types';
import { SelfCheckSection } from '../../src/features/self-check/ui/SelfCheckSection';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';
import type { ChatSession } from '../../src/entities/session';
import { GlobalConfirmDialog, useConfirmStore } from '../../src/shared/ui';
import type { AppSettings } from '../../src/types';
import oriaEmblemUrl from '../../src/resources/oria-emblem.webp';
import packageMetadata from '../../package.json';

vi.mock('react-dom', async () => {
  const actual = await vi.importActual<typeof import('react-dom')>('react-dom');
  const patched = { ...actual, createPortal: (node: unknown) => node as never };
  return { ...patched, default: patched };
});

const settingsHarness = vi.hoisted(() => {
  const tempRoot = (
    process.env.RUNNER_TEMP ??
    process.env.TEMP ??
    process.env.TMPDIR ??
    '/tmp'
  ).replace(/[\\/]+$/, '');
  const separator = process.platform === 'win32' ? '\\' : '/';
  return { userDataPath: `${tempRoot}${separator}new-cc-settings-maintenance-test` };
});
const testUserDataPath = settingsHarness.userDataPath;

const saveDialogMock = vi.fn(async () => ({
  canceled: false,
  filePath: `${testUserDataPath}/exports/new-cc-export.json`,
}));

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => {
      if (name === 'userData') return settingsHarness.userDataPath;
      if (name === 'downloads') return `${settingsHarness.userDataPath}/downloads`;
      return settingsHarness.userDataPath;
    },
  },
  dialog: {
    showSaveDialog: saveDialogMock,
  },
}));

const baseSettings: AppSettings = {
  theme: 'auto',
  language: 'en',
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
  projectInstructions: 'Use npm run typecheck before finishing.',
  commandExecutorConfig: { maxConcurrent: 3, defaultTimeout: 300000, sandboxMode: true },
  appServerEnabled: false,
  appServerPort: 4193,
  wslPathAutoConvert: false,
};

const labels: Record<string, string> = {
  memoryOverview: 'Workspace context',
  memoryOverviewDesc: 'Context settings',
  memoryEnabled: 'Enable workspace memory',
  memoryEnabledDesc: 'Remember workspace preferences.',
  contextSync: 'Sync workspace context',
  contextSyncDesc: 'Keep context across chats.',
  instructions: 'Workspace instructions',
  instructionsDesc: 'Local guidance.',
  instructionsPlaceholder: 'Add guidance...',
  memoryKeepsTitle: 'Currently active',
  memoryKeepsDesc: 'Instructions are saved locally.',
  memoryBoundariesTitle: 'Coming later',
  memoryBoundariesDesc: 'Review tools later.',
  comingSoon: 'Coming soon',
  dataOverview: 'Privacy and local data',
  dataOverviewDesc: 'Local data overview.',
  localDb: 'Local database',
  localDbDesc: 'Conversation metadata is local.',
  localOnly: 'Local only',
  telemetry: 'Telemetry',
  telemetryDesc: 'No analytics.',
  telemetryOff: 'Off',
  dataKeysTitle: 'API keys',
  dataKeysDesc: 'Keys are encrypted.',
  dataPrivacyTitle: 'Privacy boundary',
  dataPrivacyDesc: 'Data stays local.',
  dataPlannedActions: 'Data controls',
  dataActionsDesc: 'Export and cache tools.',
  planned: 'Planned',
  dataExport: 'Export data',
  dataExportPlanDesc: 'Export data without secrets.',
  dataClearCache: 'Clear cache',
  dataClearCachePlanDesc: 'Clear temporary caches.',
  openDataDirectory: 'Open data directory',
  desktopOnly: 'Desktop only',
  deviceAuth: 'Device Authentication',
  deviceAuthDesc: 'Manage device key.',
  generateKey: 'Generate Key',
  archivedThreadsTitle: 'Archived chats',
  archivedThreadsDesc: 'Archived chats remain local.',
  archivedThreadsCount: '{count} archived',
  archivedThreadsEmpty: 'No archived chats yet.',
  archivedAtLabel: 'Archived {time}',
  restoreArchivedThread: 'Restore',
  deleteArchivedThread: 'Delete',
  shortcutsOverview: 'Keyboard shortcuts',
  shortcutsOverviewDesc: 'Current shell shortcuts.',
  shortcutsFixed: 'Available now',
  shortcutsCustomizeNote: 'Customization will come later.',
  shortcutNew: 'New chat',
  shortcutNewDesc: 'Create a new chat.',
  shortcutSettings: 'Open settings',
  shortcutSettingsDesc: 'Open settings.',
  shortcutSidebar: 'Toggle sidebar',
  shortcutSidebarDesc: 'Collapse or expand sidebar.',
  shortcutSend: 'Send message',
  shortcutSendDesc: 'Submit composer text.',
  shortcutNewLine: 'Insert line break',
  shortcutNewLineDesc: 'Add a new line.',
  shortcutClose: 'Close overlay',
  shortcutCloseDesc: 'Close active overlay.',
  aboutText: 'Local-first AI desktop shell.',
  aboutDesktopTitle: 'Desktop shell',
  aboutDesktopDesc: 'Electron hosts the local UI.',
  aboutAgentTitle: 'Agent bridge',
  aboutAgentDesc: 'Agent bridge drives model execution.',
  aboutDocsTitle: 'Maintenance docs',
  aboutDocsDesc: 'Docs are the handoff surface.',
  aboutLocalTitle: 'Local-first posture',
  aboutLocalDesc: 'Local data stays on this machine.',
  aboutStack: 'Current stack',
  help: 'Help and support',
  helpDesc: 'Find support surfaces for local troubleshooting.',
  selfCheck: 'Self-Check',
  selfCheckDesc: 'System diagnostics.',
};

function renderedText(node: HostNode): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : renderedText(child)))
    .join('');
}

function control(
  renderer: RenderedTree,
  type: 'button' | 'input',
  name: string | RegExp
): HostNode {
  const match = renderer.root.findAllByType(type).find((node) => {
    const accessibleName = String(node.props['aria-label'] ?? renderedText(node));
    return typeof name === 'string' ? accessibleName === name : name.test(accessibleName);
  });
  if (!match) throw new Error(`Missing ${type} named ${String(name)}`);
  return match;
}

function labeledInput(renderer: RenderedTree, label: string): HostNode {
  const match = renderer.root
    .findAllByType('label')
    .find((node) => renderedText(node).includes(label));
  if (!match) throw new Error(`Missing input labelled ${label}`);
  return match.findByType('input');
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, reject, resolve };
}

function stubAnimationFrames() {
  const callbacks = new Map<number, FrameRequestCallback>();
  let nextHandle = 1;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const handle = nextHandle++;
    callbacks.set(handle, callback);
    return handle;
  });
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => {
    callbacks.delete(handle);
  });

  return async () => {
    const pending = [...callbacks.values()];
    callbacks.clear();
    for (const callback of pending) {
      callback(performance.now());
    }
  };
}

function archivedSession(id: string, title: string): ChatSession {
  return {
    id,
    title,
    description: `${title} description`,
    updatedAt: new Date('2026-08-14T00:00:00Z'),
    archivedAt: new Date('2026-08-14T00:00:00Z'),
    messages: [],
    mode: 'auto',
    semanticArchive: null,
  };
}

function archivedLifecycleSessions(): ChatSession[] {
  const committed = {
    state: 'committed' as const,
    archiveId: 'archive',
    generatedAt: new Date('2026-08-14T00:00:00Z'),
    purgeAfter: new Date('2026-09-14T00:00:00Z'),
    retainSource: true,
    sourcePurgedAt: null,
    staleReason: null,
    sourceMessageCount: 5,
    cleanupError: null,
    memorySyncState: 'complete',
    memorySyncError: null,
  };
  const full = archivedSession('full', 'Full source');
  const retained = archivedSession('retained', 'Retained archive');
  retained.semanticArchive = committed;
  const semanticOnly = archivedSession('semantic-only', 'Semantic only');
  semanticOnly.semanticArchive = {
    ...committed,
    state: 'semantic_only',
    sourcePurgedAt: new Date('2026-08-14T01:00:00Z'),
  };
  const stale = archivedSession('stale', 'Stale archive');
  stale.semanticArchive = { ...committed, state: 'stale', staleReason: 'source changed' };
  const cleanupFailed = archivedSession('cleanup-failed', 'Cleanup failed');
  cleanupFailed.semanticArchive = { ...committed, cleanupError: 'cleanup locked' };
  return [full, retained, semanticOnly, stale, cleanupFailed];
}

function semanticController() {
  return {
    operation: {
      selectedSessionId: null,
      phase: 'idle' as const,
      operationId: null,
      progress: null,
      preview: null,
      archive: null,
      warnings: [],
      error: null,
    },
    onOpen: vi.fn(),
    onCreate: vi.fn(),
    onCommit: vi.fn(),
    onCancel: vi.fn(),
    onRetainSource: vi.fn(),
    onPurgeSource: vi.fn(),
    onExportSource: vi.fn(),
    onContinue: vi.fn(),
  };
}

function batchController(items: Array<Record<string, unknown>> = []) {
  return {
    batchOperation: {
      action: items.length ? ('refine' as const) : null,
      running: false,
      items,
    },
    onBatchRefine: vi.fn(),
    onBatchCommitValid: vi.fn(),
    onBatchRetry: vi.fn(),
    onBatchCancelPreview: vi.fn(),
    onBatchRetainSource: vi.fn(),
    onBatchPurgeSource: vi.fn(),
    onBatchExport: vi.fn(),
    onBatchDelete: vi.fn(),
    onBatchReset: vi.fn(),
    onSearch: vi.fn(async () => ({ matchedSessionIds: [], failed: [] })),
  };
}

describe('ArchivedConversationManager', () => {
  let renderer: RenderedTree | undefined;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('document', {
      body: {},
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
  });

  afterEach(async () => {
    if (useConfirmStore.getState().state) useConfirmStore.getState().resolveConfirm(false);
    if (renderer) await act(async () => renderer?.unmount());
    renderer = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('supports archived selection and refines only the selected visible conversations', async () => {
    const batch = batchController();
    await act(async () => {
      renderer = create(
        <ArchivedConversationManager
          settings={baseSettings}
          t={i18n.en}
          archivedSessions={[
            archivedSession('first', 'First archive'),
            archivedSession('second', 'Second archive'),
            archivedSession('third', 'Third archive'),
          ]}
          semanticArchiveController={semanticController()}
          batchController={batch}
        />
      );
    });

    await act(async () => control(renderer!, 'button', 'Manage archived chats').props.onClick());
    await act(async () => control(renderer!, 'input', /First archive/).props.onChange());
    await act(async () => control(renderer!, 'button', 'Select visible').props.onClick());
    expect(
      renderer!.root.findByProps({ 'data-testid': 'archived-management-selected-count' }).children
    ).toContain('3 selected total');

    await act(async () => control(renderer!, 'button', 'Refine selected').props.onClick());
    expect(batch.onBatchRefine).toHaveBeenCalledWith(['first', 'second', 'third']);
    expect(renderedText(renderer!.root)).not.toContain('Continue from archive');
  });

  it('batch purge shows exact eligible and excluded rows in an alert dialog before mutation', async () => {
    const batch = batchController();
    await act(async () => {
      renderer = create(
        <>
          <ArchivedConversationManager
            settings={baseSettings}
            t={i18n.en}
            archivedSessions={archivedLifecycleSessions()}
            semanticArchiveController={semanticController()}
            batchController={batch}
          />
          <GlobalConfirmDialog />
        </>
      );
    });

    await act(async () => control(renderer!, 'button', 'Manage archived chats').props.onClick());
    await act(async () => control(renderer!, 'button', 'Select visible').props.onClick());
    await act(async () => control(renderer!, 'button', 'Purge original now').props.onClick());

    expect(batch.onBatchPurgeSource).not.toHaveBeenCalled();
    const dialog = renderer!.root.findByProps({ role: 'alertdialog' });
    expect(renderedText(dialog)).toContain(
      'Purge original source for 2 conversations; their semantic archives will remain'
    );
    expect(renderedText(dialog)).toContain('Full source: no committed semantic archive');
    expect(renderedText(dialog)).toContain('Semantic only: original source is already absent');
    expect(renderedText(dialog)).toContain('Stale archive: archive is stale');

    await act(async () => useConfirmStore.getState().resolveConfirm(true));
    expect(batch.onBatchPurgeSource).toHaveBeenCalledWith(['retained', 'cleanup-failed']);
  });

  it('batch permanent delete counts source and semantic data separately and cancel preserves selection', async () => {
    const batch = batchController();
    await act(async () => {
      renderer = create(
        <>
          <ArchivedConversationManager
            settings={baseSettings}
            t={i18n.en}
            archivedSessions={archivedLifecycleSessions()}
            semanticArchiveController={semanticController()}
            batchController={batch}
          />
          <GlobalConfirmDialog />
        </>
      );
    });

    await act(async () => control(renderer!, 'button', 'Manage archived chats').props.onClick());
    await act(async () => control(renderer!, 'button', 'Select visible').props.onClick());
    await act(async () =>
      control(renderer!, 'button', 'Permanently delete selected').props.onClick()
    );

    expect(batch.onBatchDelete).not.toHaveBeenCalled();
    const dialog = renderer!.root.findByProps({ role: 'alertdialog' });
    expect(renderedText(dialog)).toContain(
      'Permanently delete 5 selected conversations: 4 include full source and 4 include semantic archives, including 1 where the semantic archive is the only recovery artifact'
    );

    await act(async () => useConfirmStore.getState().resolveConfirm(false));
    expect(batch.onBatchDelete).not.toHaveBeenCalled();
    expect(
      renderer!.root.findByProps({ 'data-testid': 'archived-management-selected-count' }).children
    ).toContain('5 selected total');
  });

  it('explains semantic-only recovery artifacts in the Chinese delete confirmation', async () => {
    const batch = batchController();
    await act(async () => {
      renderer = create(
        <>
          <ArchivedConversationManager
            settings={{ ...baseSettings, language: 'zh' }}
            t={i18n.zh}
            archivedSessions={archivedLifecycleSessions()}
            semanticArchiveController={semanticController()}
            batchController={batch}
          />
          <GlobalConfirmDialog />
        </>
      );
    });

    await act(async () => control(renderer!, 'button', '管理已归档对话').props.onClick());
    await act(async () => control(renderer!, 'button', '选择当前可见项').props.onClick());
    await act(async () => control(renderer!, 'button', '永久删除所选对话').props.onClick());

    expect(batch.onBatchDelete).not.toHaveBeenCalled();
    const dialog = renderer!.root.findByProps({ role: 'alertdialog' });
    expect(renderedText(dialog)).toContain(
      '永久删除所选 5 个对话：4 个包含完整原文，4 个包含语义档案，其中 1 个仅剩语义档案这一恢复产物'
    );

    await act(async () => useConfirmStore.getState().resolveConfirm(false));
    expect(batch.onBatchDelete).not.toHaveBeenCalled();
  });

  it('batch permanent delete removes successes from selection and focuses the first failed row', async () => {
    const batch = batchController();
    batch.onBatchDelete.mockResolvedValue({
      succeededIds: ['full', 'stale', 'cleanup-failed'],
      failedIds: ['retained', 'semantic-only'],
      errors: ['retained: delete locked', 'semantic-only: delete locked'],
    });
    const retainedFocus = vi.fn();
    const flushAnimationFrames = stubAnimationFrames();
    await act(async () => {
      renderer = create(
        <>
          <ArchivedConversationManager
            settings={baseSettings}
            t={i18n.en}
            archivedSessions={archivedLifecycleSessions()}
            semanticArchiveController={semanticController()}
            batchController={batch}
          />
          <GlobalConfirmDialog />
        </>,
        {
          createRefValue: (element) =>
            element.props['data-archived-session-id']
              ? {
                  focus:
                    element.props['data-archived-session-id'] === 'retained'
                      ? retainedFocus
                      : vi.fn(),
                }
              : null,
        }
      );
    });

    await act(async () => control(renderer!, 'button', 'Manage archived chats').props.onClick());
    await act(async () => control(renderer!, 'button', 'Select visible').props.onClick());
    await act(async () =>
      control(renderer!, 'button', 'Permanently delete selected').props.onClick()
    );
    await act(async () => useConfirmStore.getState().resolveConfirm(true));
    await act(async () => {
      await flushAnimationFrames();
    });

    expect(
      renderer!.root.findByProps({ 'data-testid': 'archived-management-selected-count' }).children
    ).toContain('2 selected total');
    expect(control(renderer!, 'input', /Retained archive/).props.checked).toBe(true);
    expect(control(renderer!, 'input', /Semantic only/).props.checked).toBe(true);
    expect(control(renderer!, 'input', /Full source/).props.checked).toBe(false);
    expect(retainedFocus).toHaveBeenCalledOnce();
    expect(renderer!.root.findByProps({ role: 'status' }).children).toContain(
      'Deletion complete: 3 deleted; 2 failed.'
    );
  });

  it('batch export cancellation keeps every row selected and announces cancellation', async () => {
    const batch = batchController();
    batch.onBatchExport.mockResolvedValue({
      cancelled: true,
      filePath: null,
      succeededIds: [],
      failed: [],
    });
    await act(async () => {
      renderer = create(
        <ArchivedConversationManager
          settings={baseSettings}
          t={i18n.en}
          archivedSessions={archivedLifecycleSessions()}
          semanticArchiveController={semanticController()}
          batchController={batch}
        />
      );
    });

    await act(async () => control(renderer!, 'button', 'Manage archived chats').props.onClick());
    await act(async () => control(renderer!, 'button', 'Select visible').props.onClick());
    await act(async () => control(renderer!, 'button', 'Export selected').props.onClick());

    expect(batch.onBatchExport).toHaveBeenCalledWith([
      'full',
      'retained',
      'semantic-only',
      'stale',
      'cleanup-failed',
    ]);
    expect(renderer!.root.findByProps({ role: 'status' }).children).toContain('Export cancelled.');
    expect(
      renderer!.root.findByProps({ 'data-testid': 'archived-management-selected-count' }).children
    ).toContain('5 selected total');
  });

  it('batch retain and resume exclude rows without a committed source archive', async () => {
    const batch = batchController();
    await act(async () => {
      renderer = create(
        <ArchivedConversationManager
          settings={baseSettings}
          t={i18n.en}
          archivedSessions={archivedLifecycleSessions()}
          semanticArchiveController={semanticController()}
          batchController={batch}
        />
      );
    });

    await act(async () => control(renderer!, 'button', 'Manage archived chats').props.onClick());
    await act(async () => control(renderer!, 'button', 'Select visible').props.onClick());
    expect(renderedText(renderer!.root)).toContain('2 eligible · 3 excluded');

    await act(async () =>
      control(renderer!, 'button', 'Keep original indefinitely').props.onClick()
    );
    await act(async () => control(renderer!, 'button', 'Resume 30-day cleanup').props.onClick());

    expect(batch.onBatchRetainSource).toHaveBeenNthCalledWith(
      1,
      ['retained', 'cleanup-failed'],
      true
    );
    expect(batch.onBatchRetainSource).toHaveBeenNthCalledWith(
      2,
      ['retained', 'cleanup-failed'],
      false
    );
  });

  it('refreshes an open archive detail after its row retention state changes', async () => {
    const retained = archivedLifecycleSessions().find((session) => session.id === 'retained')!;
    retained.semanticArchive = { ...retained.semanticArchive!, retainSource: false };
    const single = semanticController();
    single.operation = {
      ...single.operation,
      selectedSessionId: 'retained',
      archive: {
        ...retained.semanticArchive,
        logicalSessionId: 'retained',
        sourceSessionIds: ['retained'],
        content: { overview: 'Retained archive details' },
        generatorProvider: 'openai',
        generatorModel: 'gpt-5.6',
      },
    };
    const batch = batchController();

    function RefreshedRetentionHarness() {
      const [sessions, setSessions] = useState([retained]);
      batch.onBatchRetainSource.mockImplementation(async (sessionIds, retainSource) => {
        setSessions((current) =>
          current.map((session) =>
            sessionIds.includes(session.id) && session.semanticArchive
              ? {
                  ...session,
                  semanticArchive: { ...session.semanticArchive, retainSource },
                }
              : session
          )
        );
      });
      return (
        <ArchivedConversationManager
          settings={baseSettings}
          t={i18n.en}
          archivedSessions={sessions}
          semanticArchiveController={single}
          batchController={batch}
        />
      );
    }

    await act(async () => {
      renderer = create(<RefreshedRetentionHarness />);
    });
    expect(control(renderer!, 'button', 'Keep original indefinitely')).toBeDefined();

    await act(async () =>
      control(renderer!, 'button', 'Keep original indefinitely').props.onClick()
    );

    expect(batch.onBatchRetainSource).toHaveBeenCalledWith(['retained'], true);
    expect(renderedText(renderer!.root)).toContain('Original retained indefinitely');
    expect(control(renderer!, 'button', 'Resume 30-day cleanup')).toBeDefined();
    expect(
      renderer!.root
        .findAllByType('button')
        .some((button) => renderedText(button) === 'Keep original indefinitely')
    ).toBe(false);
  });

  it('batch export announces its path and exact failed count', async () => {
    const batch = batchController();
    batch.onBatchExport.mockResolvedValue({
      cancelled: false,
      filePath: '/tmp/archives.zip',
      succeededIds: ['full', 'retained', 'semantic-only', 'stale'],
      failed: [{ sessionId: 'cleanup-failed', error: 'archive unreadable' }],
    });
    await act(async () => {
      renderer = create(
        <ArchivedConversationManager
          settings={baseSettings}
          t={i18n.en}
          archivedSessions={archivedLifecycleSessions()}
          semanticArchiveController={semanticController()}
          batchController={batch}
        />
      );
    });

    await act(async () => control(renderer!, 'button', 'Manage archived chats').props.onClick());
    await act(async () => control(renderer!, 'button', 'Select visible').props.onClick());
    await act(async () => control(renderer!, 'button', 'Export selected').props.onClick());

    expect(renderer!.root.findByProps({ role: 'status' }).children).toContain(
      'Exported to /tmp/archives.zip; 1 failed.'
    );
  });

  it('one-item permanent delete uses the same batch controller path as multi-delete', async () => {
    const batch = batchController();
    batch.onBatchDelete.mockResolvedValue({
      succeededIds: ['first'],
      failedIds: [],
      errors: [],
    });
    const legacyDelete = vi.fn();
    await act(async () => {
      renderer = create(
        <>
          <ArchivedConversationManager
            settings={baseSettings}
            t={i18n.en}
            archivedSessions={[archivedSession('first', 'First archive')]}
            semanticArchiveController={semanticController()}
            batchController={batch}
            onDeleteArchivedSession={legacyDelete}
          />
          <GlobalConfirmDialog />
        </>
      );
    });

    await act(async () =>
      control(renderer!, 'button', 'Permanently delete everything First archive').props.onClick()
    );
    expect(batch.onBatchDelete).not.toHaveBeenCalled();
    await act(async () => useConfirmStore.getState().resolveConfirm(true));

    expect(batch.onBatchDelete).toHaveBeenCalledWith(['first']);
    expect(legacyDelete).not.toHaveBeenCalled();
  });

  it.each([
    [true, 'Resume 30-day cleanup'],
    [false, 'Keep original indefinitely'],
  ])(
    'locks every row lifecycle mutation behind an uncommitted preview when retainSource is %s',
    async (retainSource, retentionLabel) => {
      const sessions = archivedLifecycleSessions();
      const retained = sessions.find((session) => session.id === 'retained')!;
      retained.semanticArchive = { ...retained.semanticArchive!, retainSource };
      const batch = batchController([
        {
          sessionId: 'full',
          status: 'review' as const,
          preview: {
            previewToken: 'preview-full',
            logicalSessionId: 'full',
            sourceSessionIds: ['full'],
            sourceMessageCount: 2,
            content: { overview: 'Uncommitted preview' },
            createdAt: new Date('2026-08-14T00:00:00Z'),
            expiresAt: new Date('2026-08-15T00:00:00Z'),
            generatorProvider: 'openai',
            generatorModel: 'gpt-5.6',
            memorySyncState: 'complete',
            memorySyncError: null,
          },
          archive: null,
          warnings: [],
          error: null,
          retry: null,
        },
      ]);
      const single = semanticController();
      single.operation = {
        ...single.operation,
        selectedSessionId: 'retained',
        archive: {
          ...retained.semanticArchive!,
          logicalSessionId: 'retained',
          sourceSessionIds: ['retained'],
          content: { overview: 'Retained archive details' },
          generatorProvider: 'openai',
          generatorModel: 'gpt-5.6',
        },
      };
      const restore = vi.fn();
      await act(async () => {
        renderer = create(
          <ArchivedConversationManager
            settings={baseSettings}
            t={i18n.en}
            archivedSessions={sessions}
            semanticArchiveController={single}
            batchController={batch}
            onRestoreArchivedSession={restore}
          />
        );
      });

      for (const name of [
        `${retentionLabel}`,
        'Purge original now',
        'Export conversation',
        'Cancel cleanup',
        'Restore Retained archive',
        'Permanently delete everything Retained archive',
      ]) {
        expect(control(renderer!, 'button', name).props.disabled).toBe(true);
      }
      expect(batch.onBatchRetainSource).not.toHaveBeenCalled();
      expect(batch.onBatchPurgeSource).not.toHaveBeenCalled();
      expect(batch.onBatchExport).not.toHaveBeenCalled();
      expect(batch.onBatchDelete).not.toHaveBeenCalled();
      expect(single.onCancel).not.toHaveBeenCalled();
      expect(restore).not.toHaveBeenCalled();
    }
  );

  it('keeps a selected failed delete row rendered and focusable outside an active retained filter', async () => {
    const retained = archivedLifecycleSessions().find((session) => session.id === 'retained')!;
    const batch = batchController();
    batch.onBatchDelete.mockImplementation(async () => {
      batch.batchOperation = {
        action: null,
        running: false,
        items: [
          {
            sessionId: 'retained',
            status: 'failed',
            preview: null,
            archive: null,
            warnings: [],
            error: 'delete locked by backend',
            retry: { action: 'delete' },
          },
        ],
      };
      return {
        succeededIds: [],
        failedIds: ['retained'],
        errors: ['retained: delete locked by backend'],
      };
    });
    const retainedFocus = vi.fn();
    const flushAnimationFrames = stubAnimationFrames();
    const confirm = vi.spyOn(useConfirmStore.getState(), 'showConfirm').mockResolvedValue(true);
    await act(async () => {
      renderer = create(
        <ArchivedConversationManager
          settings={baseSettings}
          t={i18n.en}
          archivedSessions={[retained]}
          semanticArchiveController={semanticController()}
          batchController={batch}
        />,
        {
          createRefValue: (element) =>
            element.props['data-archived-session-id'] === 'retained'
              ? { focus: retainedFocus }
              : null,
        }
      );
    });

    await act(async () => control(renderer!, 'button', 'Manage archived chats').props.onClick());
    await act(async () => control(renderer!, 'button', 'Select visible').props.onClick());
    await act(async () =>
      renderer!.root
        .findByProps({ 'aria-label': 'Filter archived chats' })
        .props.onChange({ target: { value: 'retained_forever' } })
    );
    await act(async () =>
      control(renderer!, 'button', 'Permanently delete selected').props.onClick()
    );
    await act(async () => {
      await flushAnimationFrames();
    });

    expect(confirm).toHaveBeenCalledOnce();
    expect(renderedText(renderer!.root)).toContain('Retained archive');
    expect(renderedText(renderer!.root)).toContain('delete locked by backend');
    expect(renderedText(renderer!.root)).toContain(
      '1 failed batch item is shown outside the current filter'
    );
    expect(control(renderer!, 'input', /Retained archive/).props.checked).toBe(true);
    expect(retainedFocus).toHaveBeenCalledOnce();
  });

  it('debounces authoritative archive-body search and combines it with local matches', async () => {
    vi.useFakeTimers();
    const batch = batchController();
    batch.onSearch.mockResolvedValue({ matchedSessionIds: ['body-match'], failed: [] });
    await act(async () => {
      renderer = create(
        <ArchivedConversationManager
          settings={baseSettings}
          t={i18n.en}
          archivedSessions={[
            archivedSession('local-match', 'Provider migration'),
            archivedSession('body-match', 'Unrelated title'),
            archivedSession('hidden', 'Another title'),
          ]}
          semanticArchiveController={semanticController()}
          batchController={batch}
        />
      );
    });

    await act(async () =>
      control(renderer!, 'input', 'Search archived chats').props.onChange({
        target: { value: 'provider' },
      })
    );
    expect(renderedText(renderer!.root)).toContain('Provider migration');
    expect(renderedText(renderer!.root)).not.toContain('Unrelated title');

    await act(async () => vi.advanceTimersByTimeAsync(249));
    expect(batch.onSearch).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));

    expect(batch.onSearch).toHaveBeenCalledWith('provider', [
      'local-match',
      'body-match',
      'hidden',
    ]);
    expect(renderedText(renderer!.root)).toContain('Unrelated title');
    expect(renderedText(renderer!.root)).not.toContain('Another title');
  });

  it('keeps healthy archive search matches visible while reporting failed profiles', async () => {
    vi.useFakeTimers();
    const batch = batchController();
    batch.onSearch.mockResolvedValue({
      matchedSessionIds: ['body-match'],
      failed: [
        {
          profile: 'offline',
          sessionIds: ['offline-row'],
          error: 'profile unavailable',
        },
      ],
    });
    await act(async () => {
      renderer = create(
        <ArchivedConversationManager
          settings={baseSettings}
          t={i18n.en}
          archivedSessions={[
            archivedSession('body-match', 'Healthy body result'),
            archivedSession('offline-row', 'Offline archive'),
          ]}
          semanticArchiveController={semanticController()}
          batchController={batch}
        />
      );
    });

    await act(async () =>
      control(renderer!, 'input', 'Search archived chats').props.onChange({
        target: { value: 'provider' },
      })
    );
    await act(async () => vi.advanceTimersByTimeAsync(250));

    expect(renderedText(renderer!.root)).toContain('Healthy body result');
    expect(renderedText(renderer!.root)).not.toContain('Offline archive');
    expect(renderedText(renderer!.root)).toContain('[offline] offline-row: profile unavailable');
  });

  it('does not restart a pending search when only the controller object identity changes', async () => {
    vi.useFakeTimers();
    const sessions = [archivedSession('first', 'First archive')];
    const batch = batchController();
    await act(async () => {
      renderer = create(
        <ArchivedConversationManager
          settings={baseSettings}
          t={i18n.en}
          archivedSessions={sessions}
          semanticArchiveController={semanticController()}
          batchController={batch}
        />
      );
    });
    await act(async () =>
      control(renderer!, 'input', 'Search archived chats').props.onChange({
        target: { value: 'provider' },
      })
    );
    await act(async () => vi.advanceTimersByTimeAsync(200));

    await act(async () => {
      renderer!.update(
        <ArchivedConversationManager
          settings={baseSettings}
          t={i18n.en}
          archivedSessions={sessions}
          semanticArchiveController={semanticController()}
          batchController={{ ...batch }}
        />
      );
    });
    await act(async () => vi.advanceTimersByTimeAsync(50));

    expect(batch.onSearch).toHaveBeenCalledOnce();
  });

  it('shows batch refinement previews with per-row retry/cancel and one accept action', async () => {
    const preview = (sessionId: string) => ({
      previewToken: `preview-${sessionId}`,
      logicalSessionId: sessionId,
      sourceSessionIds: [sessionId],
      sourceMessageCount: 4,
      content: { overview: `${sessionId} refined overview` },
      createdAt: new Date('2026-08-14T00:00:00Z'),
      expiresAt: new Date('2026-08-15T00:00:00Z'),
      generatorProvider: 'openai',
      generatorModel: 'gpt-5.6',
      memorySyncState: 'complete',
      memorySyncError: null,
    });
    const batch = batchController(
      ['first', 'second'].map((sessionId) => ({
        sessionId,
        status: 'review' as const,
        preview: preview(sessionId),
        archive: null,
        warnings: [],
        error: null,
        retry: null,
      }))
    );

    await act(async () => {
      renderer = create(
        <ArchivedConversationManager
          settings={baseSettings}
          t={i18n.en}
          archivedSessions={[
            archivedSession('first', 'First archive'),
            archivedSession('second', 'Second archive'),
          ]}
          semanticArchiveController={semanticController()}
          batchController={batch}
        />
      );
    });

    expect(renderedText(renderer!.root)).toContain('first refined overview');
    expect(renderedText(renderer!.root)).toContain('second refined overview');
    expect(renderer!.root.findAllByProps({ children: 'Accept all valid archives' })).toHaveLength(
      1
    );
    expect(renderer!.root.findAllByProps({ children: 'Retry' })).toHaveLength(2);
    expect(renderer!.root.findAllByProps({ children: 'Cancel preview' })).toHaveLength(2);

    await act(async () => control(renderer!, 'button', 'Retry First archive').props.onClick());
    await act(async () =>
      control(renderer!, 'button', 'Cancel preview Second archive').props.onClick()
    );
    expect(batch.onBatchRetry).toHaveBeenCalledWith('first');
    expect(batch.onBatchCancelPreview).toHaveBeenCalledWith('second');

    await act(async () =>
      renderer!.root
        .findByProps({ 'aria-label': 'Filter archived chats' })
        .props.onChange({ target: { value: 'full_source' } })
    );
    expect(renderedText(renderer!.root)).toContain('first refined overview');
    expect(renderedText(renderer!.root)).toContain('second refined overview');
    expect(renderedText(renderer!.root)).toContain(
      '2 uncommitted previews are shown outside the current filter'
    );
    expect(renderer!.root.findAllByProps({ children: 'Accept all valid archives' })).toHaveLength(
      1
    );
  });

  it('explains why current archives are excluded from refinement preflight', async () => {
    const current = archivedSession('current', 'Current archive');
    current.semanticArchive = {
      state: 'committed',
      archiveId: 'archive-current',
      generatedAt: new Date('2026-08-14T00:00:00Z'),
      purgeAfter: new Date('2026-09-14T00:00:00Z'),
      retainSource: false,
      sourcePurgedAt: null,
      staleReason: null,
      sourceMessageCount: 5,
      cleanupError: null,
      memorySyncState: 'complete',
      memorySyncError: null,
    };
    const stale = archivedSession('stale', 'Stale archive');
    stale.semanticArchive = { ...current.semanticArchive, state: 'stale', staleReason: 'changed' };
    const batch = batchController([
      {
        sessionId: 'full',
        status: 'failed' as const,
        preview: null,
        archive: null,
        warnings: [],
        error: 'prior provider failure',
        retry: { action: 'refine' as const, previewToken: null },
      },
    ]);

    await act(async () => {
      renderer = create(
        <ArchivedConversationManager
          settings={baseSettings}
          t={i18n.en}
          archivedSessions={[archivedSession('full', 'Full source'), current, stale]}
          semanticArchiveController={semanticController()}
          batchController={batch}
        />
      );
    });
    await act(async () => control(renderer!, 'button', 'Manage archived chats').props.onClick());
    await act(async () => control(renderer!, 'button', 'Select visible').props.onClick());
    await act(async () =>
      renderer!.root
        .findByProps({ 'aria-label': 'Filter archived chats' })
        .props.onChange({ target: { value: 'stale' } })
    );
    expect(renderedText(renderer!.root)).not.toContain('Current archive description');
    await act(async () => control(renderer!, 'button', 'Refine selected').props.onClick());

    expect(batch.onBatchRefine).toHaveBeenCalledWith(['full', 'stale']);
    expect(renderedText(renderer!.root)).toContain(
      '1 excluded from refinement; review the reasons below.'
    );
    expect(renderedText(renderer!.root)).toContain(
      'Current archive: excluded because it already has a current archive'
    );
  });

  it('confirms and resets before exiting when a failed row retains an uncommitted preview', async () => {
    const batch = batchController([
      {
        sessionId: 'first',
        status: 'failed' as const,
        preview: {
          previewToken: 'preview-first',
          logicalSessionId: 'first',
          sourceSessionIds: ['first'],
          sourceMessageCount: 2,
          content: { overview: 'Uncommitted failed preview' },
          createdAt: new Date('2026-08-14T00:00:00Z'),
          expiresAt: new Date('2026-08-15T00:00:00Z'),
          generatorProvider: 'openai',
          generatorModel: 'gpt-5.6',
          memorySyncState: 'complete',
          memorySyncError: null,
        },
        archive: null,
        warnings: [],
        error: 'commit refused',
        retry: { action: 'commit' as const, previewToken: 'preview-first' },
      },
    ]);
    const confirm = vi.spyOn(useConfirmStore.getState(), 'showConfirm').mockResolvedValue(true);
    await act(async () => {
      renderer = create(
        <ArchivedConversationManager
          settings={baseSettings}
          t={i18n.en}
          archivedSessions={[archivedSession('first', 'First archive')]}
          semanticArchiveController={semanticController()}
          batchController={batch}
        />
      );
    });

    await act(async () => control(renderer!, 'button', 'Manage archived chats').props.onClick());
    await act(async () => control(renderer!, 'button', 'Done').props.onClick());

    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('cancel all uncommitted previews'),
      })
    );
    expect(batch.onBatchReset).toHaveBeenCalledOnce();
  });

  it('disables new refinement while an uncommitted preview token is tracked', async () => {
    const batch = batchController([
      {
        sessionId: 'first',
        status: 'review' as const,
        preview: {
          previewToken: 'preview-first',
          logicalSessionId: 'first',
          sourceSessionIds: ['first'],
          sourceMessageCount: 2,
          content: { overview: 'Existing preview' },
          createdAt: new Date('2026-08-14T00:00:00Z'),
          expiresAt: new Date('2026-08-15T00:00:00Z'),
          generatorProvider: 'openai',
          generatorModel: 'gpt-5.6',
          memorySyncState: 'complete',
          memorySyncError: null,
        },
        archive: null,
        warnings: [],
        error: null,
        retry: null,
      },
    ]);
    await act(async () => {
      renderer = create(
        <ArchivedConversationManager
          settings={baseSettings}
          t={i18n.en}
          archivedSessions={[
            archivedSession('first', 'First archive'),
            archivedSession('second', 'Second archive'),
          ]}
          semanticArchiveController={semanticController()}
          batchController={batch}
        />
      );
    });

    await act(async () => control(renderer!, 'button', 'Manage archived chats').props.onClick());
    await act(async () => control(renderer!, 'button', 'Select visible').props.onClick());

    expect(control(renderer!, 'button', 'Refine selected').props.disabled).toBe(true);
    expect(batch.onBatchRefine).not.toHaveBeenCalled();
  });

  it('does not allow management exit while preview cleanup is already running', async () => {
    const batch = batchController([
      {
        sessionId: 'first',
        status: 'running' as const,
        preview: {
          previewToken: 'preview-first',
          logicalSessionId: 'first',
          sourceSessionIds: ['first'],
          sourceMessageCount: 2,
          content: { overview: 'Cleanup in progress' },
          createdAt: new Date('2026-08-14T00:00:00Z'),
          expiresAt: new Date('2026-08-15T00:00:00Z'),
          generatorProvider: 'openai',
          generatorModel: 'gpt-5.6',
          memorySyncState: 'complete',
          memorySyncError: null,
        },
        archive: null,
        warnings: [],
        error: null,
        retry: null,
      },
    ]);
    batch.batchOperation.running = true;
    await act(async () => {
      renderer = create(
        <ArchivedConversationManager
          settings={baseSettings}
          t={i18n.en}
          archivedSessions={[archivedSession('first', 'First archive')]}
          semanticArchiveController={semanticController()}
          batchController={batch}
        />
      );
    });

    await act(async () => control(renderer!, 'button', 'Manage archived chats').props.onClick());

    expect(control(renderer!, 'button', 'Done').props.disabled).toBe(true);
  });

  it('does not accept a preview whose archived row is unavailable for review', async () => {
    const batch = batchController([
      {
        sessionId: 'missing',
        status: 'review' as const,
        preview: {
          previewToken: 'preview-missing',
          logicalSessionId: 'missing',
          sourceSessionIds: ['missing'],
          sourceMessageCount: 2,
          content: { overview: 'Invisible preview' },
          createdAt: new Date('2026-08-14T00:00:00Z'),
          expiresAt: new Date('2026-08-15T00:00:00Z'),
          generatorProvider: 'openai',
          generatorModel: 'gpt-5.6',
          memorySyncState: 'complete',
          memorySyncError: null,
        },
        archive: null,
        warnings: [],
        error: null,
        retry: null,
      },
    ]);
    await act(async () => {
      renderer = create(
        <ArchivedConversationManager
          settings={baseSettings}
          t={i18n.en}
          archivedSessions={[archivedSession('present', 'Present archive')]}
          semanticArchiveController={semanticController()}
          batchController={batch}
        />
      );
    });

    expect(control(renderer!, 'button', 'Accept all valid archives').props.disabled).toBe(true);
    expect(renderedText(renderer!.root)).toContain(
      '1 preview(s) cannot be accepted until their archived rows are available for review'
    );
    expect(renderedText(renderer!.root)).not.toContain('Invisible preview');
  });
});

describe('MemorySettingsSection', () => {
  it('explains the real workspace memory source without exposing inert controls', () => {
    const renderMemory = (language: 'en' | 'zh') =>
      renderToStaticMarkup(
        <MemorySettingsSection settings={baseSettings} t={i18n[language]} onUpdate={vi.fn()} />
      );
    const englishHtml = renderMemory('en');
    const chineseHtml = renderMemory('zh');

    expect(englishHtml).toContain('.oria/memory.md');
    expect(englishHtml).toContain('do not change Bot behavior');
    expect(chineseHtml).toContain('.oria/memory.md');
    expect(chineseHtml).toContain('不会改变 Bot 行为');

    for (const html of [englishHtml, chineseHtml]) {
      expect(html).not.toContain('role="switch"');
      expect(html).not.toContain('<textarea');
    }
    expect(englishHtml).not.toContain('Enable workspace memory');
    expect(englishHtml).not.toContain('Sync workspace context');
    expect(englishHtml).not.toContain('Workspace instructions');
  });
});

describe('DataSettingsSection', () => {
  it('omits unimplemented telemetry controls', () => {
    const html = renderToStaticMarkup(<DataSettingsSection settings={baseSettings} t={labels} />);
    expect(html).not.toContain('data.telemetry');
    expect(html).not.toContain('Telemetry');
  });
  it('uses two shared cards for data controls and dangerous actions', () => {
    const html = renderToStaticMarkup(<DataSettingsSection settings={baseSettings} t={labels} />);

    expect(html.match(/data-settings-section="true"/g)).toHaveLength(2);
    expect(html.match(/data-settings-card="default"/g)).toHaveLength(2);
    expect(html.match(/data-settings-row-stack="true"/g)).toHaveLength(2);
    expect(html).toContain('Dangerous actions');
  });

  it('enables export and clear cache actions when desktop maintenance API exists', () => {
    vi.stubGlobal('window', {
      electronAPI: {
        openDataDirectory: vi.fn(),
        settingsMaintenance: {
          exportData: vi.fn(),
          clearCache: vi.fn(),
        },
      },
    });

    const html = renderToStaticMarkup(<DataSettingsSection settings={baseSettings} t={labels} />);

    expect(html).toContain('Export data');
    expect(html).toContain('Clear cache');
    expect(html).not.toContain('disabled=""');
    expect(html).toContain('Data controls');
    expect(html).not.toContain('Planned');
    expect(html).not.toContain('Archived chats');
  });
});

describe('ArchivedConversationManager route content', () => {
  it('leaves archive retention copy to the settings page header', () => {
    const html = renderToStaticMarkup(
      <ArchivedConversationManager settings={baseSettings} t={i18n.en} archivedSessions={[]} />
    );
    expect(html).toContain(i18n.en.archivedThreadsEmpty);
    expect(html).not.toContain('30 days');
  });
  it('groups archived conversations into one shared row card per project', async () => {
    const archivedSessions = [
      {
        ...archivedSession('new-cc-older', 'Older New CC archive'),
        projectId: 'project-new-cc',
        workspaceRoot: '/workspace/New-cc',
      },
      {
        ...archivedSession('new-cc-newer', 'Newer New CC archive'),
        projectId: 'project-new-cc',
        workspaceRoot: '/workspace/New-cc',
      },
      {
        ...archivedSession('runtime', 'Runtime archive'),
        projectId: 'project-runtime',
        workspaceRoot: '/workspace/runtime',
      },
      archivedSession('projectless', 'Projectless archive'),
    ];
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let archiveRenderer: RenderedTree | undefined;
    await act(async () => {
      archiveRenderer = create(
        <ArchivedConversationManager
          settings={baseSettings}
          t={i18n.en}
          archivedSessions={archivedSessions}
          onRestoreArchivedSession={vi.fn()}
          onDeleteArchivedSession={vi.fn()}
        />
      );
    });
    const archive = archiveRenderer!.root;

    expect(archive.findAllByProps({ 'data-archive-project-group': true })).toHaveLength(3);
    expect(archive.findAllByProps({ 'data-settings-card': 'default' })).toHaveLength(3);
    expect(archive.findAllByProps({ 'data-settings-row-stack': 'true' })).toHaveLength(3);
    expect(archive.findAllByProps({ 'data-settings-row': 'compact' })).toHaveLength(4);
    expect(archive.findAllByProps({ 'data-archive-conversation-card': true })).toHaveLength(0);
    expect(archive.findAllByProps({ 'data-archive-sticky-controls': true })).toHaveLength(1);

    await act(async () => archiveRenderer?.unmount());
    vi.unstubAllGlobals();
  });

  it('renders archived chats with session-specific restore and delete actions', () => {
    const archivedSessions: ChatSession[] = [
      {
        id: 'archived-1',
        title: 'Refactor provider flow',
        description: 'Model settings cleanup',
        updatedAt: new Date('2026-05-30T12:00:00Z'),
        archivedAt: new Date('2026-05-31T10:00:00Z'),
        messages: [],
        mode: 'auto',
      },
    ];

    const html = renderToStaticMarkup(
      <ArchivedConversationManager
        settings={baseSettings}
        t={labels}
        archivedSessions={archivedSessions}
        onRestoreArchivedSession={vi.fn()}
        onDeleteArchivedSession={vi.fn()}
      />
    );

    expect(html).toContain('1 archived');
    expect(html).toContain('Refactor provider flow');
    expect(html).toContain('Model settings cleanup');
    expect(html).toContain('aria-label="Restore Refactor provider flow"');
    expect(html).toContain('aria-label="Delete Refactor provider flow"');
  });

  it('offers semantic refinement without turning ordinary archive into deletion', () => {
    const archivedSessions: ChatSession[] = [
      {
        id: 'archived-full',
        title: 'Long implementation task',
        description: '/workspace/new-cc',
        updatedAt: new Date('2026-08-11T12:00:00Z'),
        messages: [],
        mode: 'auto',
        semanticArchive: null,
      },
    ];

    const html = renderToStaticMarkup(
      <ArchivedConversationManager
        settings={baseSettings}
        t={i18n.en}
        archivedSessions={archivedSessions}
        semanticArchiveController={{
          operation: {
            selectedSessionId: null,
            phase: 'idle',
            operationId: null,
            progress: null,
            preview: null,
            archive: null,
            warnings: [],
            error: null,
          },
          onOpen: vi.fn(),
          onCreate: vi.fn(),
          onCommit: vi.fn(),
          onCancel: vi.fn(),
          onRetainSource: vi.fn(),
          onPurgeSource: vi.fn(),
          onExportSource: vi.fn(),
          onContinue: vi.fn(),
        }}
      />
    );

    expect(html).toContain('Full history retained');
    expect(html).toContain('Refine and clean up');
    expect(html).toContain('Permanently delete everything');
  });

  it('renders a lossy semantic preview with coverage and review actions', () => {
    const archivedSessions: ChatSession[] = [
      {
        id: 'archived-preview',
        title: 'Provider migration',
        description: '/workspace/new-cc',
        updatedAt: new Date('2026-08-11T12:00:00Z'),
        messages: [],
        mode: 'auto',
        semanticArchive: null,
      },
    ];
    const html = renderToStaticMarkup(
      <ArchivedConversationManager
        settings={baseSettings}
        t={i18n.en}
        archivedSessions={archivedSessions}
        semanticArchiveController={{
          operation: {
            selectedSessionId: 'archived-preview',
            phase: 'review',
            operationId: 'operation-1',
            progress: 'completed',
            preview: {
              previewToken: 'preview-1',
              logicalSessionId: 'archived-preview',
              sourceSessionIds: ['archived-preview', 'delegate-1'],
              sourceMessageCount: 42,
              content: {
                overview: 'Migrated provider settings to the Hermes authority.',
                current_state: 'Ready for review.',
                decisions: ['Hermes remains the only runtime authority.'],
                artifacts: [{ path: 'electron/modules/oria-engine/service.ts' }],
                unresolved_work: ['Run desktop acceptance.'],
                timeline: ['Implemented typed RPC bridge.'],
              },
              createdAt: new Date('2026-08-11T12:00:00Z'),
              expiresAt: new Date('2026-08-12T12:00:00Z'),
              generatorProvider: 'openai',
              generatorModel: 'gpt-5.6',
              memorySyncState: 'failed',
              memorySyncError: 'Memory is disabled.',
            },
            archive: null,
            warnings: [{ kind: 'memory', message: 'Memory is disabled.' }],
            error: null,
          },
          onOpen: vi.fn(),
          onCreate: vi.fn(),
          onCommit: vi.fn(),
          onCancel: vi.fn(),
          onRetainSource: vi.fn(),
          onPurgeSource: vi.fn(),
          onExportSource: vi.fn(),
          onContinue: vi.fn(),
        }}
      />
    );

    expect(html).toContain(
      'This is a refined archive and cannot reproduce the original chat word for word.'
    );
    expect(html).toContain('42 messages across 2 sessions');
    expect(html).toContain('Migrated provider settings to the Hermes authority.');
    expect(html).toContain('Hermes remains the only runtime authority.');
    expect(html).toContain('Accept archive');
    expect(html).toContain('Regenerate');
    expect(html).toContain('Cancel');
    expect(html).toContain('Memory is disabled.');
  });

  it('separates semantic-only continuation from exact restoration', () => {
    const archivedSessions: ChatSession[] = [
      {
        id: 'semantic-only',
        title: 'Compressed task',
        description: '/workspace/new-cc',
        updatedAt: new Date('2026-08-11T12:00:00Z'),
        messages: [],
        mode: 'auto',
        semanticArchive: {
          state: 'semantic_only',
          archiveId: 'archive-1',
          generatedAt: new Date('2026-08-11T12:00:00Z'),
          purgeAfter: null,
          retainSource: false,
          sourcePurgedAt: new Date('2026-08-11T13:00:00Z'),
          staleReason: null,
          sourceMessageCount: 42,
          cleanupError: null,
          memorySyncState: 'not_attempted',
          memorySyncError: null,
        },
      },
    ];
    const html = renderToStaticMarkup(
      <ArchivedConversationManager
        settings={baseSettings}
        t={i18n.en}
        archivedSessions={archivedSessions}
        semanticArchiveController={{
          operation: {
            selectedSessionId: null,
            phase: 'idle',
            operationId: null,
            progress: null,
            preview: null,
            archive: null,
            warnings: [],
            error: null,
          },
          onOpen: vi.fn(),
          onCreate: vi.fn(),
          onCommit: vi.fn(),
          onCancel: vi.fn(),
          onRetainSource: vi.fn(),
          onPurgeSource: vi.fn(),
          onExportSource: vi.fn(),
          onContinue: vi.fn(),
        }}
      />
    );

    expect(html).toContain('Semantic archive only');
    expect(html).toContain('Continue from archive');
    expect(html).not.toContain('Restore original conversation');
  });
});

describe('Settings utility page structures', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders completed diagnostics as one shared row card per category', async () => {
    const report: SelfCheckReport = {
      timestamp: '2026-08-21T12:00:00.000Z',
      ok: false,
      summary: { total: 3, passed: 1, failed: 1, warnings: 1, skipped: 0 },
      items: [
        {
          id: 'browser',
          category: 'system',
          name: 'Browser environment',
          description: 'Checks renderer runtime basics',
          status: 'pass',
          detail: 'Renderer available',
        },
        {
          id: 'network',
          category: 'system',
          name: 'Network',
          description: 'Checks network state',
          status: 'warn',
          detail: 'Offline fixture',
          suggestion: 'Reconnect and retry.',
        },
        {
          id: 'database',
          category: 'database',
          name: 'Database',
          description: 'Checks database access',
          status: 'fail',
          detail: 'Database fixture unavailable',
        },
      ],
    };
    const run = vi.spyOn(selfCheckModel, 'runSelfCheck').mockResolvedValue(report);
    let diagnostics: RenderedTree | undefined;
    await act(async () => {
      diagnostics = create(<SelfCheckSection settings={baseSettings} t={i18n.en} />);
    });

    await act(async () => control(diagnostics!, 'button', 'Run check').props.onClick());

    expect(run).toHaveBeenCalledOnce();
    expect(diagnostics!.root.findAllByProps({ 'data-self-check-category': true })).toHaveLength(2);
    expect(diagnostics!.root.findAllByProps({ 'data-settings-card': 'default' })).toHaveLength(3);
    expect(diagnostics!.root.findAllByProps({ 'data-settings-row-stack': 'true' })).toHaveLength(3);
    expect(diagnostics!.root.findAllByProps({ 'data-settings-row': 'default' })).toHaveLength(3);
    expect(renderedText(diagnostics!.root)).not.toContain('Browser environment');
    await act(async () => control(diagnostics!, 'button', 'Pass (1)').props.onClick());
    expect(renderedText(diagnostics!.root)).toContain('Browser environment');
    expect(diagnostics!.root.findAllByProps({ 'data-self-check-item-card': true })).toHaveLength(0);

    await act(async () => diagnostics?.unmount());
  });

  it('distinguishes passed, warning-only, skipped-only, and failed diagnostic summaries', async () => {
    const cases: Array<{
      expectedLabel: string;
      expectedState: 'pass' | 'warning' | 'fail';
      report: SelfCheckReport;
    }> = [
      {
        expectedLabel: 'Review recommended',
        expectedState: 'warning',
        report: {
          timestamp: '2026-08-21T12:00:00.000Z',
          ok: true,
          summary: { total: 1, passed: 0, failed: 0, warnings: 1, skipped: 0 },
          items: [
            {
              id: 'warning',
              category: 'system',
              name: 'Warning check',
              description: 'Needs review',
              status: 'warn',
              detail: 'Review this warning',
            },
          ],
        },
      },
      {
        expectedLabel: 'Review recommended',
        expectedState: 'warning',
        report: {
          timestamp: '2026-08-21T12:00:00.000Z',
          ok: true,
          summary: { total: 1, passed: 0, failed: 0, warnings: 0, skipped: 1 },
          items: [
            {
              id: 'skipped',
              category: 'system',
              name: 'Skipped check',
              description: 'Could not run',
              status: 'skip',
              detail: 'Skipped by fixture',
            },
          ],
        },
      },
      {
        expectedLabel: 'All passed',
        expectedState: 'pass',
        report: {
          timestamp: '2026-08-21T12:00:00.000Z',
          ok: true,
          summary: { total: 1, passed: 1, failed: 0, warnings: 0, skipped: 0 },
          items: [
            {
              id: 'passed',
              category: 'system',
              name: 'Passing check',
              description: 'Runs successfully',
              status: 'pass',
              detail: 'Passed by fixture',
            },
          ],
        },
      },
      {
        expectedLabel: 'Issues found',
        expectedState: 'fail',
        report: {
          timestamp: '2026-08-21T12:00:00.000Z',
          ok: false,
          summary: { total: 1, passed: 0, failed: 1, warnings: 0, skipped: 0 },
          items: [
            {
              id: 'failed',
              category: 'system',
              name: 'Failing check',
              description: 'Cannot complete',
              status: 'fail',
              detail: 'Failed by fixture',
            },
          ],
        },
      },
    ];
    const run = vi.spyOn(selfCheckModel, 'runSelfCheck');

    for (const fixture of cases) {
      run.mockResolvedValueOnce(fixture.report);
      let diagnostics: RenderedTree | undefined;
      await act(async () => {
        diagnostics = create(<SelfCheckSection settings={baseSettings} t={i18n.en} />);
      });
      await act(async () => control(diagnostics!, 'button', 'Run check').props.onClick());

      expect(renderedText(diagnostics!.root)).toContain(fixture.expectedLabel);
      expect(
        diagnostics!.root.findByProps({
          'data-self-check-summary': fixture.expectedState,
        })
      ).toBeTruthy();

      await act(async () => diagnostics?.unmount());
    }
    expect(run).toHaveBeenCalledTimes(4);
  });

  it('refreshes, filters, copies, and opens the daily log file from the shared editor', async () => {
    const getRecentLogs = vi
      .fn()
      .mockResolvedValue(
        [
          '[2026-08-21T12:00:00.000Z] [info] [settings] Settings loaded',
          '[2026-08-21T12:00:01.000Z] [error] [runtime] Runtime unavailable',
        ].join('\n')
      );
    const writeText = vi.fn().mockResolvedValue(undefined);
    const openFilePath = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });
    vi.stubGlobal('window', {
      electronAPI: {
        openFilePath,
        logger: {
          getRecentLogs,
          getLogFilePath: vi.fn().mockResolvedValue('/local/logs/oria-2026-08-21.log'),
          getEntriesAfter: vi.fn().mockResolvedValue([]),
          openLogFile: vi.fn(),
        },
      },
    });
    let logs: RenderedTree | undefined;
    await act(async () => {
      logs = create(<LogsSection t={i18n.en} />);
    });

    expect(logs!.root.findByProps({ 'data-settings-editor': 'logs' })).toBeTruthy();
    expect(
      logs!.root.findAllByProps({ 'data-settings-action-group': 'true' }).length
    ).toBeGreaterThan(0);
    expect(logs!.root.findByProps({ 'data-settings-log-viewport': true })).toBeTruthy();
    expect(getRecentLogs).toHaveBeenCalledTimes(1);

    await act(async () => control(logs!, 'button', 'Refresh').props.onClick());
    expect(getRecentLogs).toHaveBeenCalledTimes(2);
    await act(async () => control(logs!, 'button', 'ERROR').props.onClick());
    expect(renderedText(logs!.root)).not.toContain('Settings loaded');
    expect(renderedText(logs!.root)).toContain('Runtime unavailable');
    await act(async () => control(logs!, 'button', 'Copy').props.onClick());
    expect(writeText).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenCalledWith(
      '[2026-08-21T12:00:01.000Z] [ERROR] [runtime] Runtime unavailable'
    );
    await act(async () => control(logs!, 'button', 'Open log file').props.onClick());
    expect(openFilePath).toHaveBeenCalledExactlyOnceWith('/local/logs/oria-2026-08-21.log');

    await act(async () => logs?.unmount());
  });

  it('normalizes lowercase live-tail entries for render, source, filter, search, and copy', async () => {
    vi.useFakeTimers();
    const getEntriesAfter = vi.fn().mockResolvedValue([
      {
        timestamp: '2026-08-21T12:00:01.000Z',
        level: 'error',
        module: 'runtime',
        message: 'Tail failure',
      },
      {
        timestamp: '2026-08-21T12:00:02.000Z',
        level: 'info',
        message: 'Needle without source',
      },
    ]);
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    vi.stubGlobal('window', {
      electronAPI: {
        logger: {
          getRecentLogs: vi
            .fn()
            .mockResolvedValue('[2026-08-21T12:00:00.000Z] [info] [settings] Initial entry'),
          getEntriesAfter,
          openLogFile: vi.fn(),
        },
      },
    });
    let logs: RenderedTree | undefined;
    await act(async () => {
      logs = create(<LogsSection t={i18n.en} />);
    });

    await act(async () =>
      labeledInput(logs!, 'Follow').props.onChange({ target: { checked: true } })
    );
    await act(async () => vi.advanceTimersByTimeAsync(2_000));

    expect(getEntriesAfter).toHaveBeenCalledOnce();
    expect(renderedText(logs!.root.findByProps({ 'aria-label': 'Log source' }))).toContain('app');
    expect(renderedText(logs!.root)).toContain('[ERROR]');
    expect(renderedText(logs!.root)).toContain('[app]');

    await act(async () => control(logs!, 'button', 'ERROR').props.onClick());
    expect(renderedText(logs!.root)).toContain('Tail failure');
    expect(renderedText(logs!.root)).not.toContain('Needle without source');

    await act(async () => control(logs!, 'button', 'ERROR').props.onClick());
    await act(async () =>
      logs!.root
        .findByProps({ 'aria-label': 'Search logs...' })
        .props.onChange({ target: { value: 'needle' } })
    );
    expect(renderedText(logs!.root)).toContain('Needle without source');
    await act(async () => control(logs!, 'button', 'Copy').props.onClick());
    expect(writeText).toHaveBeenCalledWith(
      '[2026-08-21T12:00:02.000Z] [INFO] [app] Needle without source'
    );

    await act(async () => logs?.unmount());
  });

  it.each(['snapshot only', 'empty tail', 'disabled while loading'] as const)(
    'retains the initial log snapshot when mounted in Follow mode (%s)',
    async (mode) => {
      vi.useFakeTimers();
      const first = deferred<string>();
      const getRecentLogs = vi.fn(() => first.promise);
      const getEntriesAfter = vi.fn().mockResolvedValue([]);
      vi.stubGlobal(
        'ResizeObserver',
        class {
          observe() {}
          disconnect() {}
        }
      );
      const logger =
        mode === 'snapshot only' ? { getRecentLogs } : { getRecentLogs, getEntriesAfter };
      vi.stubGlobal('window', { electronAPI: { logger } });
      let logs: RenderedTree | undefined;
      await act(async () => {
        logs = create(<LogsSection t={i18n.en} initialFollow />);
      });
      if (mode === 'disabled while loading') {
        await act(async () =>
          labeledInput(logs!, 'Follow').props.onChange({ target: { checked: false } })
        );
      }
      await act(async () => vi.advanceTimersByTimeAsync(2_000));
      expect(renderedText(logs!.root)).toContain('Loading logs...');
      expect(getRecentLogs).toHaveBeenCalledOnce();
      await act(async () => {
        first.resolve('[2026-08-21T12:00:01.000Z] [info] [settings] Initial history row');
        await first.promise;
      });
      expect(renderedText(logs!.root)).toContain('Initial history row');
      expect(renderedText(logs!.root)).not.toContain('Loading logs...');
      await act(async () => vi.advanceTimersByTimeAsync(2_000));
      if (mode === 'empty tail') {
        expect(getEntriesAfter).toHaveBeenLastCalledWith('2026-08-21T12:00:01.000Z', 200);
      } else {
        expect(getEntriesAfter).not.toHaveBeenCalled();
      }
      expect(renderedText(logs!.root)).toContain('Initial history row');
      await act(async () => logs?.unmount());
    }
  );

  it('does not let a late full fetch replace rows appended after Follow is enabled', async () => {
    vi.useFakeTimers();
    const initialFetch = deferred<string>();
    const getRecentLogs = vi.fn(() => initialFetch.promise);
    const getEntriesAfter = vi.fn().mockResolvedValue([
      {
        timestamp: '2026-08-21T12:00:02.000Z',
        level: 'info',
        module: 'runtime',
        message: 'Followed row',
      },
    ]);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
    vi.stubGlobal('window', {
      electronAPI: { logger: { getRecentLogs, getEntriesAfter } },
    });
    let logs: RenderedTree | undefined;
    await act(async () => {
      logs = create(<LogsSection t={i18n.en} />);
    });

    await act(async () =>
      labeledInput(logs!, 'Follow').props.onChange({ target: { checked: true } })
    );
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(renderedText(logs!.root)).toContain('Followed row');
    expect(renderedText(logs!.root)).not.toContain('Loading logs...');

    await act(async () => {
      initialFetch.resolve('[2026-08-21T12:00:01.000Z] [warn] [settings] Late full row');
      await initialFetch.promise;
    });
    expect(renderedText(logs!.root)).toContain('Followed row');
    expect(renderedText(logs!.root)).not.toContain('Late full row');

    await act(async () => logs?.unmount());
  });

  it('discards a follow fallback fetch that resolves after Follow is disabled', async () => {
    vi.useFakeTimers();
    const fallbackFetch = deferred<string>();
    const getRecentLogs = vi
      .fn()
      .mockResolvedValueOnce('[2026-08-21T12:00:00.000Z] [info] [settings] Stable initial row')
      .mockImplementationOnce(() => fallbackFetch.promise);
    const getEntriesAfter = vi.fn().mockRejectedValueOnce(new Error('tail read failed'));
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
    vi.stubGlobal('window', {
      electronAPI: { logger: { getRecentLogs, getEntriesAfter } },
    });
    let logs: RenderedTree | undefined;
    await act(async () => {
      logs = create(<LogsSection t={i18n.en} />);
    });

    await act(async () =>
      labeledInput(logs!, 'Follow').props.onChange({ target: { checked: true } })
    );
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(getEntriesAfter).toHaveBeenCalled();

    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(getRecentLogs).toHaveBeenCalledTimes(2);
    expect(renderedText(logs!.root)).toContain('Loading logs...');

    await act(async () =>
      labeledInput(logs!, 'Follow').props.onChange({ target: { checked: false } })
    );
    expect(renderedText(logs!.root)).toContain('Stable initial row');
    expect(renderedText(logs!.root)).not.toContain('Loading logs...');

    await act(async () => {
      fallbackFetch.resolve(
        '[2026-08-21T12:00:03.000Z] [error] [runtime] Post-disable replacement'
      );
      await fallbackFetch.promise;
    });
    expect(renderedText(logs!.root)).toContain('Stable initial row');
    expect(renderedText(logs!.root)).not.toContain('Post-disable replacement');

    await act(async () => logs?.unmount());
  });
});

describe('ShortcutsSettingsSection', () => {
  it('renders the registry as Codex-style searched groups with kbd chips', () => {
    const html = renderToStaticMarkup(
      <ShortcutsSettingsSection settings={baseSettings} t={labels} onUpdate={vi.fn()} />
    );

    // Codex keyboard-shortcuts 页形态：搜索框 + 分组卡（每组一卡）+ kbd 芯片行。
    expect(html).toContain('data-settings-section="true"');
    expect(html).toContain('role="searchbox"');
    expect(html).toContain('placeholder="Search shortcuts"');
    expect(html.match(/data-settings-card="default"/g)?.length).toBe(5);
    expect(html.match(/data-settings-row="default"/g)?.length).toBe(24);
    expect(html).toContain('data-settings-row-stack="true"');
    for (const group of ['General', 'Navigation', 'Panels', 'Composer']) {
      expect(html).toContain(group);
    }
  });

  it('matches the actual composer send and newline bindings from the registry', () => {
    const html = renderToStaticMarkup(
      <ShortcutsSettingsSection settings={baseSettings} t={labels} onUpdate={vi.fn()} />
    );

    expect(html).toMatch(/Send message[\s\S]*?<kbd[^>]*>Enter<\/kbd>/);
    expect(html).toMatch(/Insert newline[\s\S]*?<kbd[^>]*>⇧<\/kbd><kbd[^>]*>Enter<\/kbd>/);
    expect(html).toMatch(/Smart Rewrite[\s\S]*?<kbd[^>]*>Tab<\/kbd>/);
    expect(html).toMatch(/Undo Rewrite[\s\S]*?<kbd[^>]*>⌘Z<\/kbd>/);
    expect(html).not.toMatch(
      /Send message[\s\S]*?<kbd[^>]*>Ctrl\/Cmd<\/kbd><kbd[^>]*>Enter<\/kbd>/
    );
    // 中央注册表与真实代码出处一致：面板组 = Codex defaultKeybindings 真相表。
    expect(html).toContain('Toggle side panel');
    expect(html).toContain('⌥');
  });
});

describe('NotificationsSection structure', () => {
  it('keeps notification toggles and the test action without exposing history', async () => {
    const onTestNotification = vi.fn();
    let renderer: RenderedTree | undefined;

    await act(async () => {
      renderer = create(
        <NotificationsSection
          language="en"
          inAppNotifications
          systemNotifications
          onNotificationsChange={vi.fn()}
          onTestNotification={onTestNotification}
          t={{
            notifications: 'Notifications',
            sendTestNotification: 'Send test',
          }}
        />
      );
    });

    const cards = renderer!.root.findAll((node) => node.props['data-settings-card'] === 'default');
    expect(cards).toHaveLength(1);
    expect(renderer!.root.findAllByProps({ 'data-settings-row-stack': 'true' })).toHaveLength(1);
    expect(renderedText(renderer!.root)).not.toContain('Notification history');
    expect(renderedText(renderer!.root)).not.toContain('Build finished');

    for (const name of ['Send test']) {
      const action = control(renderer!, 'button', name);
      expect(action.props.className).toContain('inline-flex items-center justify-center');
      await act(async () => action.props.onClick());
    }
    expect(onTestNotification).toHaveBeenCalledTimes(1);
    act(() => renderer!.unmount());
  });

  it('uses shared rows for preferences without an empty history card', () => {
    const html = renderToStaticMarkup(
      <NotificationsSection
        language="en"
        inAppNotifications
        systemNotifications
        onNotificationsChange={vi.fn()}
        onTestNotification={vi.fn()}
        t={{
          notifications: 'Notifications',
          sendTestNotification: 'Send test',
        }}
      />
    );

    expect(html.match(/data-settings-row="default"/g)).toHaveLength(1);
    expect(html.match(/data-settings-row="nested"/g)).toHaveLength(1);
    expect(html).not.toContain('notification-history');
    expect(html).not.toContain('No notifications');
    expect(html).toContain('role="switch"');
    expect(html).toContain('Send test');
  });
});

describe('AboutSettingsSection', () => {
  it('keeps update checks on a shared Button and reports a failed check as a shared state row', async () => {
    const checkForUpdates = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    vi.stubGlobal('window', { electronAPI: { autoUpdater: { checkForUpdates } } });
    let renderer: RenderedTree | undefined;

    await act(async () => {
      renderer = create(
        <AboutSettingsSection settings={baseSettings} t={labels} onUpdate={vi.fn()} />
      );
    });
    const check = control(renderer!, 'button', 'Check for updates');
    expect(check.props.className).toContain('inline-flex items-center justify-center');
    await act(async () => check.props.onClick());

    expect(checkForUpdates).toHaveBeenCalledOnce();
    expect(renderer!.root.findByProps({ role: 'alert' })).toBeDefined();
    act(() => renderer!.unmount());
  });

  it('opens the repository, issue form and app logs through desktop actions', async () => {
    const openExternalUrl = vi.fn();
    const openLogFile = vi.fn().mockRejectedValueOnce(new Error('log folder unavailable'));
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', {
      electronAPI: { openExternalUrl, logger: { openLogFile } },
      dispatchEvent,
    });
    let renderer!: RenderedTree;
    await act(async () => {
      renderer = create(
        <AboutSettingsSection settings={baseSettings} t={labels} onUpdate={vi.fn()} />
      );
    });
    expect(renderer.root.findByType('img').props.src).toBe(oriaEmblemUrl);
    for (const label of ['GitHub repository', 'Report an issue or share feedback']) {
      const button = renderer.root
        .findAllByType('button')
        .find((item) => item.props['aria-label'] === label)!;
      act(() => button.props.onClick());
    }
    expect(openExternalUrl.mock.calls).toEqual([
      ['https://github.com/Audrey-cn/Oria'],
      ['https://github.com/Audrey-cn/Oria/issues/new'],
    ]);
    await act(async () => control(renderer, 'button', 'Open logs').props.onClick());
    expect(openLogFile).toHaveBeenCalledOnce();
    expect(renderedText(renderer.root)).toContain('Could not open app logs');
    act(() => control(renderer, 'button', 'Preview').props.onClick());
    expect(dispatchEvent.mock.calls[0]?.[0].type).toBe('oria:open-onboarding-preview');
    act(() => renderer.unmount());
  });

  it('groups application and resources into two shared row-stack cards', () => {
    const html = renderToStaticMarkup(
      <AboutSettingsSection settings={baseSettings} t={labels} onUpdate={vi.fn()} />
    );

    expect(html.match(/data-settings-card="default"/g)).toHaveLength(2);
    expect(html.match(/data-settings-row-stack="true"/g)).toHaveLength(2);
    expect(html).toContain('Application');
    expect(html).toContain('Resources');
  });

  it('uses two shared cards for application and resources', () => {
    const html = renderToStaticMarkup(
      <AboutSettingsSection settings={baseSettings} t={labels} onUpdate={vi.fn()} />
    );

    expect(html.match(/data-settings-section="true"/g)).toHaveLength(2);
    expect(html.match(/data-settings-card="default"/g)).toHaveLength(2);
    expect(html.match(/data-settings-row-stack="true"/g)).toHaveLength(2);
  });

  it('renders accurate runtime information without placeholder help cards', () => {
    const html = renderToStaticMarkup(
      <AboutSettingsSection settings={baseSettings} t={labels} onUpdate={vi.fn()} />
    );

    expect(html).toContain('Oria');
    expect(html).toContain(`Electron ${packageMetadata.devDependencies.electron}`);
    expect(html).toContain(`React ${packageMetadata.devDependencies.react}`);
    expect(html).toContain('Oria Core');
    expect(html).not.toContain('Help and support');
  });
});

describe('settings maintenance service', () => {
  beforeEach(async () => {
    const fs = await import('fs');
    saveDialogMock.mockResolvedValue({
      canceled: false,
      filePath: `${testUserDataPath}/exports/new-cc-export.json`,
    });
    fs.rmSync(testUserDataPath, { recursive: true, force: true });
    fs.mkdirSync(testUserDataPath, { recursive: true });
    fs.writeFileSync(
      `${testUserDataPath}/model-settings.json`,
      JSON.stringify(
        {
          theme: 'auto',
          modelProvider: 'openai',
          modelName: 'gpt-4o',
          providers: {
            openai: {
              providerId: 'openai',
              displayName: 'OpenAI',
              encryptedApiKey: 'secret-ciphertext',
              models: [{ id: 'gpt-4o', name: 'GPT-4o' }],
            },
          },
        },
        null,
        2
      )
    );
    fs.writeFileSync(
      `${testUserDataPath}/store.json`,
      JSON.stringify({ sessions: [{ id: 's1', title: 'Chat', messages: [] }] }, null, 2)
    );
    fs.writeFileSync(`${testUserDataPath}/oria.db`, 'sqlite snapshot');
    fs.writeFileSync(
      `${testUserDataPath}/oria-store.json`,
      JSON.stringify({ sessions: [{ id: 'fallback-session', title: 'Fallback' }] }, null, 2)
    );
    fs.writeFileSync(
      `${testUserDataPath}/proposal-ledger.json`,
      JSON.stringify(
        {
          proposals: [
            {
              id: 'proposal-1',
              kind: 'memory',
              status: 'approved',
              content: 'Prefer cooperative JSONL.',
            },
          ],
        },
        null,
        2
      )
    );
    fs.mkdirSync(`${testUserDataPath}/Cache`, { recursive: true });
    fs.writeFileSync(`${testUserDataPath}/Cache/temp.bin`, 'cache');
  });

  afterEach(async () => {
    const fs = await import('fs');
    fs.rmSync(testUserDataPath, { recursive: true, force: true });
  });

  it('exports local data without encrypted or plaintext secrets', async () => {
    const { exportLocalData } = await import('../../electron/modules/settings-maintenance/service');

    const result = await exportLocalData();

    expect(result.ok).toBe(true);
    expect(result.filePath).toContain('new-cc-export.json');
    expect(saveDialogMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Export Oria data',
        defaultPath: expect.stringMatching(/oria-export-.*\.json$/),
      })
    );

    const fs = await import('fs');
    const exported = fs.readFileSync(result.filePath, 'utf-8');
    expect(JSON.parse(exported)).toMatchObject({ app: { name: 'Oria' } });
    expect(exported).toContain('"providerId": "openai"');
    expect(exported).toContain('"apiKeyConfigured": true');
    expect(exported).not.toContain('secret-ciphertext');
    expect(exported).not.toContain('encryptedApiKey');
    expect(exported).not.toContain('"apiKey"');
  });

  it('bundles database snapshots so data export contains conversations', async () => {
    const { exportLocalData } = await import('../../electron/modules/settings-maintenance/service');

    const result = await exportLocalData();

    expect(result.ok).toBe(true);

    const fs = await import('fs');
    const exported = JSON.parse(fs.readFileSync(result.filePath, 'utf-8')) as {
      files?: Array<{ name: string; encoding: string; content: string }>;
    };

    expect(exported.files?.some((file) => file.name === 'oria.db')).toBe(true);
    expect(exported.files?.some((file) => file.name === 'oria-store.json')).toBe(true);
    expect(exported.files?.some((file) => file.name === 'proposal-ledger.json')).toBe(true);
    expect(exported.files?.find((file) => file.name === 'oria.db')?.content).toBe(
      Buffer.from('sqlite snapshot').toString('base64')
    );
  });

  it.each([
    ['oria.db', 'oria-store.json'],
    ['new-cc.db', 'new-cc-store.json'],
  ])('restores a bundle containing %s and its matching sidecars', async (database, store) => {
    const { exportLocalData, importData } =
      await import('../../electron/modules/settings-maintenance/service');
    const fs = await import('fs');
    if (database !== 'oria.db') {
      fs.renameSync(join(testUserDataPath, 'oria.db'), join(testUserDataPath, database));
      fs.renameSync(join(testUserDataPath, 'oria-store.json'), join(testUserDataPath, store));
    } else {
      fs.writeFileSync(join(testUserDataPath, 'new-cc.db-wal'), 'stale legacy WAL');
    }
    fs.writeFileSync(join(testUserDataPath, database + '-wal'), 'committed WAL bytes');
    fs.writeFileSync(join(testUserDataPath, database + '-shm'), 'matching SHM bytes');
    const exported = await exportLocalData();
    expect(exported.ok).toBe(true);
    const bundle = JSON.parse(fs.readFileSync(exported.filePath, 'utf8'));
    expect(bundle.files.map((file: { name: string }) => file.name).sort()).toEqual(
      [database, database + '-wal', database + '-shm', store, 'proposal-ledger.json'].sort()
    );
    const destination = join(testUserDataPath, 'restored');

    expect(importData(exported.filePath, destination)).toEqual({ ok: true });
    expect(fs.readFileSync(join(destination, 'oria.db'), 'utf8')).toBe('sqlite snapshot');
    expect(fs.readFileSync(join(destination, 'oria.db-wal'), 'utf8')).toBe('committed WAL bytes');
    expect(fs.readFileSync(join(destination, 'oria.db-shm'), 'utf8')).toBe('matching SHM bytes');
    expect(JSON.parse(fs.readFileSync(join(destination, 'oria-store.json'), 'utf8'))).toEqual({
      sessions: [{ id: 'fallback-session', title: 'Fallback' }],
    });
    expect(importData(exported.filePath, destination)).toMatchObject({ ok: false });
  });

  it('returns a cancelled result without writing an export file', async () => {
    saveDialogMock.mockResolvedValueOnce({ canceled: true, filePath: undefined });
    const { exportLocalData } = await import('../../electron/modules/settings-maintenance/service');

    const result = await exportLocalData();

    expect(result.ok).toBe(true);
    expect(result.cancelled).toBe(true);
    expect(result.filePath).toBe('');

    const fs = await import('fs');
    expect(fs.existsSync(`${testUserDataPath}/exports/new-cc-export.json`)).toBe(false);
  });

  it('clears known runtime cache paths without deleting settings or sessions', async () => {
    const { clearRuntimeCache } =
      await import('../../electron/modules/settings-maintenance/service');

    const result = await clearRuntimeCache();

    expect(result.ok).toBe(true);
    expect(result.removedPaths).toContain(join(testUserDataPath, 'Cache'));

    const fs = await import('fs');
    expect(fs.existsSync(join(testUserDataPath, 'Cache'))).toBe(false);
    expect(fs.existsSync(join(testUserDataPath, 'model-settings.json'))).toBe(true);
    expect(fs.existsSync(join(testUserDataPath, 'store.json'))).toBe(true);
  });
});
