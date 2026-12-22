import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot, type Root } from 'react-dom/client';
import {
  Children,
  isValidElement,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from 'react';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppSettings, ModelPreferences, RunMode } from '../../src/types';
import { InputArea } from '../../src/widgets/composer/ui/InputArea';
import { InputToolbar, type InputToolbarProps } from '../../src/widgets/composer/ui/InputToolbar';
import { StatusNotice } from '../../src/widgets/composer/ui/StatusNotice';
import { useChatStore } from '../../src/stores/useChatStore';
import { GoalControl } from '../../src/modules/oria-shell/components/GoalControl';

const picker = vi.hoisted(() => ({
  root: '',
  paths: [] as string[],
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => picker.root },
  dialog: {
    showOpenDialog: vi.fn(async () => ({
      canceled: picker.paths.length === 0,
      filePaths: picker.paths,
    })),
  },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      picker.handlers.set(channel, handler),
  },
}));

type VisibleQueueStoreContract = {
  visibleQueuedTurnsBySessionId: Record<
    string,
    Array<{ id: string; content: string; attachmentPaths: string[] }>
  >;
  moveVisibleQueuedTurn: (sessionId: string, turnId: string, direction: 'up' | 'down') => void;
  consumeVisibleQueuedTurn: (sessionId: string, turnId: string, accepted: boolean) => void;
};

vi.mock('../../src/shared/ui/model-selector/ModelSelector', () => ({
  ModelSelector: () => <button type="button">Model</button>,
}));

vi.mock('../../src/features/permission-settings', () => ({
  RunModeSelector: () => <button type="button">Run mode</button>,
}));

let mockComposerTabRewriteEnabled = false;
let mockVoiceDictationEnabled = false;
vi.mock('../../src/stores/useAppStore', () => ({
  useAppStore: (
    selector: (state: {
      settings: { composerTabRewriteEnabled: boolean; voiceDictationEnabled: boolean };
    }) => unknown
  ) =>
    selector({
      settings: {
        composerTabRewriteEnabled: mockComposerTabRewriteEnabled,
        voiceDictationEnabled: mockVoiceDictationEnabled,
      },
    }),
}));

const modelPreferences: ModelPreferences = {
  intelligence: 'standard',
  speed: 'standard',
  thinking: 'auto',
};

const domRoots: Array<{ root: Root; host: HTMLDivElement }> = [];
const pickerRoots: string[] = [];

afterEach(async () => {
  for (const { root, host } of domRoots.splice(0)) {
    await act(async () => root.unmount());
    host.remove();
  }
  await Promise.all(
    pickerRoots.splice(0).map((root) => rm(root, { recursive: true, force: true }))
  );
  vi.unstubAllGlobals();
  mockVoiceDictationEnabled = false;
});

async function mountComposer(overrides: Partial<ComponentProps<typeof InputArea>> = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  domRoots.push({ root, host });
  const props: ComponentProps<typeof InputArea> = {
    sessionId: 'composer-add-menu',
    input: 'Keep this draft',
    isResponding: false,
    modelProvider: 'ollama',
    modelName: 'qwen2.5',
    mode: 'act',
    runMode: 'standard',
    language: 'en',
    hasMessages: true,
    agentStatus: 'configured',
    capabilities: { runningSubmit: 'queue', attachments: true, goal: true },
    onInputChange: vi.fn(),
    onSend: vi.fn(),
    onOpenSettings: vi.fn(),
    onStop: vi.fn(),
    onSteer: vi.fn(),
    ...overrides,
  };
  const update = async (next: Partial<typeof props>) => {
    Object.assign(props, next);
    await act(async () => root.render(<InputArea {...props} />));
  };
  await update({});
  const click = async (selector: string) => {
    const button = host.querySelector<HTMLButtonElement>(selector);
    expect(button, selector).not.toBeNull();
    await act(async () => button!.click());
  };
  return { host, props, update, click };
}

function toolbarMarkup(
  overrides: Partial<InputToolbarProps> & {
    queueLabel?: string;
  } = {}
) {
  const props = {
    language: 'en',
    modelProvider: 'ollama',
    modelName: 'qwen2.5',
    modelPreferences,
    runMode: 'standard' as RunMode,
    isControlsCompact: false,
    isControlsTight: false,
    isControlsIconOnly: false,
    isResponding: true,
    isLocalComposerCommand: false,
    canSend: true,
    voiceStatus: '',
    isVoiceListening: false,
    textareaRef: { current: null },
    onProviderChange: vi.fn(),
    onModelChange: vi.fn(),
    onModelPreferencesChange: vi.fn(),
    onOpenSettings: vi.fn(),
    onOpenFileExplorer: vi.fn(),
    onStop: vi.fn(),
    onToggleVoiceInput: vi.fn(),
    onSelectFiles: vi.fn(),
    goalLabel: 'Goal',
    setGoalLabel: 'Set goal',
    editGoalLabel: 'Edit',
    pauseGoalLabel: 'Pause',
    resumeGoalLabel: 'Resume',
    completeGoalLabel: 'Complete',
    clearGoalLabel: 'Clear goal',
    attachLabel: 'Add content',
    attachButtonLabel: 'Add files and more',
    uploadFilesLabel: 'Upload files',
    attachFolderLabel: 'Add folder or context',
    attachmentHintLabel: 'Files will be used as context',
    voiceLabel: 'Voice input',
    voiceListeningLabel: 'Listening',
    sendLabel: 'Send message',
    sendHintLabel: 'Enter to send, Shift+Enter for newline',
    queueLabel: 'Queue message',
    stopLabel: 'Stop',
    onInputChange: vi.fn(),
    sessionId: 'composer-test-session',
    ...overrides,
  } as unknown as InputToolbarProps;

  return renderToStaticMarkup(<InputToolbar {...props} />);
}

function findQueueMoveUpButtons(
  node: ReactNode
): Array<ReactElement<{ 'aria-label'?: string; onClick?: () => void; children?: ReactNode }>> {
  const buttons: Array<
    ReactElement<{ 'aria-label'?: string; onClick?: () => void; children?: ReactNode }>
  > = [];
  const visit = (children: ReactNode) => {
    Children.forEach(children, (child) => {
      if (!isValidElement(child)) return;
      const props = child.props as {
        'aria-label'?: string;
        onClick?: () => void;
        children?: ReactNode;
      };
      if (props['aria-label'] === 'Move queued turn up') {
        buttons.push(child as ReactElement<typeof props>);
      }
      visit(props.children);
    });
  };

  visit(node);
  return buttons;
}

describe('Composer turn-control components', () => {
  it('keeps the mic visible alongside exactly one primary action', async () => {
    mockVoiceDictationEnabled = true;
    const onStop = vi.fn(async () => true);
    const { host, click, update } = await mountComposer({ input: '', onStop });
    expect(host.querySelector('[data-composer-primary-state="voice"]')).not.toBeNull();
    expect(host.querySelector('[data-composer-action="send"]')).toBeNull();
    expect(host.querySelector('[data-composer-action="voice"]')).not.toBeNull();
    await update({ input: 'Send this draft' });
    expect(host.querySelector<HTMLButtonElement>('[data-composer-action="send"]')?.disabled).toBe(
      false
    );
    await update({ isResponding: true });
    expect(host.querySelector('[data-composer-primary-state="stop"]')).not.toBeNull();
    expect(host.querySelector('[data-composer-action="send"]')).toBeNull();
    await click('[data-composer-action="stop"]');
    expect(onStop).toHaveBeenCalledOnce();
  });

  it('puts permissions in the empty-state identity cradle and moves them into the toolbar for a conversation', async () => {
    const { host, update } = await mountComposer({
      input: '',
      hasMessages: false,
      identityControls: <button data-test-identity>Workspace and Agent</button>,
      modelSelector: <button data-test-model>Model and effort</button>,
      permissionControl: <button data-test-permission>Approval</button>,
    });
    const card = host.querySelector('[data-task-canvas-composer]')!;
    const header = host.querySelector('[data-composer-identity-controls]')!;
    expect(host.querySelector('[data-composer-cradle]')?.contains(card)).toBe(true);
    expect(header.contains(host.querySelector('[data-test-identity]'))).toBe(true);
    expect(card.contains(header)).toBe(false);
    expect(header.querySelector('[data-test-model]')).toBeNull();
    expect(header.querySelector('[data-test-permission]')).not.toBeNull();
    expect(card.querySelector('.obsidian-composer-controls [data-test-model]')).not.toBeNull();
    expect(card.querySelector('.obsidian-composer-actions [data-test-permission]')).toBeNull();
    await update({ hasMessages: true });
    expect(host.querySelector('.obsidian-composer-actions [data-test-permission]')).not.toBeNull();
    expect(host.querySelector('[data-composer-cradle]')).toBeNull();
    expect(host.querySelector('[data-composer-identity-controls]')).toBeNull();
    expect(host.querySelectorAll('.obsidian-composer-toolbar')).toHaveLength(1);
  });

  it('renders Queue and Stop as distinct running controls with truthful shortcuts', () => {
    const html = toolbarMarkup();

    expect(html).toContain('data-composer-action="queue"');
    expect(html).toContain('aria-label="Queue message"');
    expect(html).toContain('aria-keyshortcuts="Enter"');
    const queue = html.match(/<button[^>]*data-composer-action="queue"[^>]*>/)?.[0];
    expect(queue).toContain('bg-accent text-accent-fg hover:bg-accent-hover');
    expect(html).toContain('data-composer-action="stop"');
    expect(html).toContain('aria-label="Stop"');
    // CB-1（契约 2026-08-29-composer-hints §1.2）：键位由按钮内 kbd 徽章承载，
    // 持久提示行已删除。
    expect(html).toContain('<kbd aria-hidden="true"');
    expect(html).toContain('>⏎</kbd>');
    expect(html).not.toContain('Enter queues · Cmd/Ctrl+Enter steers · Shift+Enter newline');
    expect(html).not.toContain('Shift+Enter to steer');
  });

  it('exposes one Add popup trigger without a standalone Goal button', () => {
    const html = toolbarMarkup({ isResponding: false });

    expect(html).toContain('aria-label="Add files and more"');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('data-composer-action="goal"');
    expect(html).not.toContain('aria-label="Goal"');
  });

  it('lets Hermes Desktop parity hide unsupported attachment affordances', () => {
    const html = toolbarMarkup({
      isResponding: false,
      capabilities: {
        runningSubmit: 'queue',
        attachments: true,
        goal: true,
        desktopParity: {
          attachments: 'hidden',
          fileReferences: 'hidden',
          folderReferences: 'hidden',
          urlReferences: 'hidden',
          slashCommands: 'hidden',
          errorRecovery: {
            retry: true,
            diagnostics: true,
            repair: true,
            settings: true,
          },
        },
      },
    });

    expect(html).toContain('data-composer-action="attach"');
    expect(html).not.toContain('data-composer-action="goal"');
  });

  it.each(['en', 'zh'] as const)(
    'arms and disarms Goal through Add and the header pill in %s',
    async (language) => {
      const onAddGoal = vi.fn();
      const onCancelGoalArming = vi.fn();
      const { host, click, update, props } = await mountComposer({
        language,
        onAddGoal,
        onCancelGoalArming,
      });
      expect(host.querySelector('[data-composer-action="goal"]')).toBeNull();
      await click('[data-composer-action="attach"]');
      expect(host.querySelector('[data-composer-add-menu]')?.textContent).toContain(
        language === 'zh' ? '添加' : 'Add'
      );
      expect(host.querySelector('[data-composer-add-goal]')?.textContent).toContain(
        language === 'zh' ? '设置要持续追求的目标' : 'Set an ongoing goal'
      );
      await click('[data-composer-add-goal]');
      expect(onAddGoal).toHaveBeenCalledOnce();
      expect(host.querySelector('[data-composer-add-menu]')).toBeNull();
      await update({ goalArmed: true });
      const pill = host.querySelector('[data-composer-goal-armed]');
      expect(pill?.textContent).toContain(language === 'zh' ? '目标模式' : 'Goal');
      expect(host.querySelector('.obsidian-composer-toolbar')?.contains(pill)).toBe(false);
      await click('[data-composer-action="attach"]');
      expect(host.querySelector('[data-composer-add-goal]')?.getAttribute('aria-checked')).toBe(
        'true'
      );
      await click('[data-composer-add-goal]');
      expect(onCancelGoalArming).toHaveBeenCalledOnce();
      await update({ goalArmed: false });
      expect(host.querySelector('[data-composer-goal-armed]')).toBeNull();
      await update({ goalArmed: true });
      await click('[data-composer-goal-armed]');
      expect(onCancelGoalArming).toHaveBeenCalledTimes(2);
      expect(props.onInputChange).not.toHaveBeenCalled();
    }
  );

  it('uses the injected Hermes arming callbacks without leaving its standalone icon in the toolbar', async () => {
    const onCancelArm = vi.fn();
    const { host, click } = await mountComposer({
      goalArmed: true,
      goalControl: (
        <GoalControl
          snapshot={null}
          pendingAction={null}
          language="en"
          disabled={false}
          armed
          iconOnly
          onArm={vi.fn()}
          onCancelArm={onCancelArm}
          onSet={vi.fn()}
          onPause={vi.fn()}
          onResume={vi.fn()}
          onClear={vi.fn()}
        />
      ),
    });
    expect(host.querySelector('[data-oria-core-goal-control]')).toBeNull();
    await click('[data-composer-goal-armed]');
    expect(onCancelArm).toHaveBeenCalledOnce();
  });

  it.each([
    ['report.docx', '看看这个文件', true],
    ['report.pdf', '帮我看一下这个文件', true],
    ['report.pdf', '预览 a.json', false],
    ['report.docx', '把 a.json 格式化另存为 b.json', false],
    ['report.json', '看看这个文件', false],
  ] as const)('routes %s with %s without bypassing scoped turns', async (filename, input, send) => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        filesystem: {
          selectFiles: async () => [{ id: 'sha256:office', filename }],
        },
      },
    });
    const { host, click, props } = await mountComposer({ input });
    await click('[data-composer-action="attach"]');
    await click('[data-composer-add-files]');
    await click('[data-composer-action="send"]');
    if (send) {
      expect(props.onSend).toHaveBeenCalledWith(undefined, ['sha256:office']);
      expect(host.querySelector('[data-rpe-intent]')).toBeNull();
    } else expect(props.onSend).not.toHaveBeenCalled();
  });

  it('selects files and folders through the attachment bridge and retains their ids on send', async () => {
    const selections = [
      { id: 'sha256:office', filename: 'report.docx' },
      { id: 'sha256:folder', filename: 'project/' },
    ];
    const selectFiles = vi.fn(async () => selections);
    vi.stubGlobal('electronAPI', undefined);
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { filesystem: { selectFiles } },
    });
    const onSend = vi.fn(async () => true);
    const { host, click } = await mountComposer({ onSend });
    await click('[data-composer-action="attach"]');
    await click('[data-composer-add-files]');
    expect(selectFiles).toHaveBeenCalledOnce();
    expect(host.querySelector('[data-composer-add-menu]')).toBeNull();
    expect(host.textContent).toContain('report.docx');
    expect(host.textContent).toContain('project/');
    await click('[data-composer-action="send"]');
    expect(onSend).toHaveBeenCalledWith(undefined, ['sha256:office', 'sha256:folder']);
  });

  it('dismisses Add on Escape or outside pointerdown, preserves inside clicks, and restores focus', async () => {
    const { host, click } = await mountComposer({ onAddGoal: vi.fn() });
    await click('[data-composer-action="attach"]');
    await act(async () =>
      host
        .querySelector('[data-composer-add-menu]')!
        .dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    );
    expect(host.querySelector('[data-composer-add-menu]')).not.toBeNull();
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    );
    expect(host.querySelector('[data-composer-add-menu]')).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('[data-composer-action="attach"]'));
    await click('[data-composer-action="attach"]');
    await act(async () =>
      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    );
    expect(host.querySelector('[data-composer-add-menu]')).toBeNull();
    await click('[data-composer-action="attach"]');
    await click('[data-composer-action="attach"]');
    expect(host.querySelector('[data-composer-add-menu]')).toBeNull();
  });

  it('shows and toggles Plan only with a real plan callback, keeping permissions independent', async () => {
    const onTogglePlanMode = vi.fn();
    const { host, click, update } = await mountComposer({
      permissionControl: <button data-test-permissions>Permissions</button>,
      capabilities: { runningSubmit: 'queue', attachments: true, goal: false },
    });
    await click('[data-composer-action="attach"]');
    expect(host.querySelector('[data-composer-add-goal]')).toBeNull();
    expect(host.querySelector('[data-composer-add-plan]')).toBeNull();
    await update({ onTogglePlanMode, planMode: true });
    expect(host.querySelector('[data-composer-add-plan]')?.getAttribute('aria-checked')).toBe(
      'true'
    );
    expect(host.querySelector('[data-composer-add-plan]')?.textContent).toContain(
      'Enable structured plan mode'
    );
    await click('[data-composer-add-plan]');
    expect(onTogglePlanMode).toHaveBeenCalledOnce();
    expect(host.querySelector('[data-composer-add-menu]')).toBeNull();
    expect(host.querySelector('[data-test-permissions]')).not.toBeNull();
  });

  it('supports keyboard opening, arrow navigation and focus leaving the Add menu', async () => {
    const { host } = await mountComposer({ onAddGoal: vi.fn(), onTogglePlanMode: vi.fn() });
    const trigger = host.querySelector<HTMLButtonElement>('[data-composer-action="attach"]')!;
    const key = async (target: Element, value: string) =>
      act(async () => {
        target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true }));
      });
    await key(trigger, 'ArrowUp');
    const plan = host.querySelector('[data-composer-add-plan]')!;
    const files = host.querySelector('[data-composer-add-files]')!;
    expect(document.activeElement).toBe(plan);
    await key(plan, 'ArrowDown');
    expect(document.activeElement).toBe(files);
    await key(files, 'End');
    expect(document.activeElement).toBe(plan);
    await key(plan, 'Home');
    expect(document.activeElement).toBe(files);
    await act(async () => host.querySelector<HTMLTextAreaElement>('textarea')!.focus());
    expect(host.querySelector('[data-composer-add-menu]')).toBeNull();
  });

  it('keeps Goal in Add when attachment capability is hidden', async () => {
    const { host, click } = await mountComposer({
      capabilities: { runningSubmit: 'queue', attachments: false, goal: true },
      onAddGoal: vi.fn(),
    });
    await click('[data-composer-action="attach"]');
    expect(host.querySelector('[data-composer-add-files]')).toBeNull();
    expect(host.querySelector('[data-composer-add-goal]')).not.toBeNull();
  });

  it.each(['legacy', 'stream'])(
    'cancels %s native dictation on stop or conversation change and discards late results',
    async (mode) => {
      mockVoiceDictationEnabled = true;
      const cancel = vi.fn().mockResolvedValue(undefined);
      const onInputChange = vi.fn();
      let finish!: (result: { ok: boolean; transcript: string }) => void;
      const start = vi.fn(
        () =>
          new Promise<{ ok: boolean; transcript: string }>((resolve) => {
            finish = resolve;
          })
      );
      const startWithPreview = vi.fn((_requestId: string) => start());
      let publish!: (update: { requestId: string; text: string }) => void;
      const onPreview = vi.fn((callback: typeof publish) => {
        publish = callback;
        return vi.fn();
      });
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      vi.stubGlobal('window', {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        electronAPI: {
          voiceInput: {
            start,
            cancel,
            isAvailable: vi.fn().mockResolvedValue(true),
            ...(mode === 'stream' ? { startWithPreview, onPreview } : {}),
          },
        },
      });
      const composer = (sessionId: string) => (
        <InputArea
          sessionId={sessionId}
          input=""
          isResponding={false}
          modelProvider="ollama"
          modelName="qwen2.5"
          modelPreferences={modelPreferences}
          mode="agent"
          runMode="standard"
          language="en"
          hasMessages={false}
          agentStatus="configured"
          onInputChange={onInputChange}
          onSend={vi.fn()}
          onQueue={vi.fn()}
          onRemoveQueuedTurn={vi.fn()}
          onProviderChange={vi.fn()}
          onModelChange={vi.fn()}
          onModelPreferencesChange={vi.fn()}
          onOpenSettings={vi.fn()}
          onOpenFileExplorer={vi.fn()}
          onStop={vi.fn()}
          onSteer={vi.fn()}
        />
      );
      let renderer: RenderedTree | undefined;
      try {
        await act(async () => {
          renderer = create(composer('voice-original'));
        });
        const click = () =>
          renderer!.root.findByProps({ 'data-composer-action': 'voice' }).props.onClick();
        await act(async () => {
          void click();
        });
        expect(start).toHaveBeenCalledOnce();
        const preview = () => renderer!.root.findAllByProps({ 'aria-label': 'Dictation preview' });
        if (mode === 'stream') {
          const requestId = startWithPreview.mock.calls[0][0];
          await act(async () => {
            publish({ requestId: 'old-request', text: 'stale' });
          });
          expect(preview()).toHaveLength(0);
          await act(async () => {
            publish({ requestId, text: 'Draft from recognizer' });
          });
          expect(preview()[0].props.children).toBe('Draft from recognizer');
          expect(onInputChange).not.toHaveBeenCalled();
        }
        await act(async () => {
          void click();
        });
        expect(cancel).toHaveBeenCalledOnce();
        expect(preview()).toHaveLength(0);
        await act(async () => {
          finish({ ok: true, transcript: 'cancelled result' });
        });
        await act(async () => {
          void click();
        });
        expect(start).toHaveBeenCalledTimes(2);
        await act(async () => {
          renderer!.update(composer('voice-next'));
        });
        expect(cancel).toHaveBeenCalledTimes(2);
        await act(async () => {
          finish({ ok: true, transcript: 'old conversation' });
        });
        if (mode === 'stream') {
          expect(onInputChange).toHaveBeenCalledExactlyOnceWith('Draft from recognizer');
          onInputChange.mockClear();
        } else {
          expect(onInputChange).not.toHaveBeenCalled();
        }
        if (mode === 'stream') {
          await act(async () => {
            void click();
          });
          const requestId = startWithPreview.mock.calls[2][0];
          await act(async () => {
            publish({ requestId, text: 'Partial only' });
          });
          await act(async () => {
            finish({ ok: true, transcript: 'Final text' });
          });
          expect(preview()).toHaveLength(0);
          expect(onInputChange).toHaveBeenCalledExactlyOnceWith(
            'Draft from recognizer\nFinal text'
          );
        }
      } finally {
        await act(async () => {
          renderer?.unmount();
        });
        vi.unstubAllGlobals();
      }
    }
  );

  it('keeps identity controls outside Context chips and only real context opens details', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', {
      setTimeout: vi.fn(() => 1),
      clearTimeout: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      electronAPI: {},
    });
    let renderer!: RenderedTree;
    await act(async () => {
      renderer = create(
        <InputArea
          sessionId="composer-agent-indicator"
          input=""
          isResponding={false}
          modelProvider="ollama"
          modelName="qwen2.5"
          modelPreferences={modelPreferences}
          mode="agent"
          runMode="standard"
          language="en"
          hasMessages={false}
          agentStatus="configured"
          identityControls={<button data-test-identity>Agent: work</button>}
          contextChips={[
            {
              id: 'real-context',
              kind: 'context',
              label: 'Context',
              title: 'requirements.md',
            },
          ]}
          onInputChange={vi.fn()}
          onSend={vi.fn()}
          onOpenSettings={vi.fn()}
          onStop={vi.fn()}
          onSteer={vi.fn()}
          onRemoveContextChip={vi.fn()}
        />
      );
    });

    await act(async () =>
      renderer.root.findByProps({ 'data-test-identity': true }).props.onClick?.()
    );
    expect(renderer.root.findAllByProps({ 'data-composer-context-detail': true })).toHaveLength(0);
    const contextChip = renderer.root.findByProps({ 'data-composer-context-chip': true });
    await act(async () => contextChip.findByProps({ 'aria-expanded': false }).props.onClick());
    expect(renderer.root.findAllByProps({ 'data-composer-context-detail': true })).toHaveLength(1);
    const json = JSON.stringify(renderer.toJSON());
    expect(json).not.toContain('oria-core-new-conversation-profile');
    expect(json).not.toContain('oria-core-composer-agent');
    await act(async () => renderer.unmount());
    vi.unstubAllGlobals();
  });

  it('renders an injected Hermes goal control instead of the legacy goal menu', () => {
    const html = toolbarMarkup({
      capabilities: { runningSubmit: 'queue', attachments: false, goal: true },
      goalControl: <span data-oria-core-goal-control="true">Hermes goal</span>,
      isResponding: false,
    } as Partial<InputToolbarProps>);

    expect(html).toContain('data-oria-core-goal-control="true"');
    expect(html).toContain('Hermes goal');
    expect(html).not.toContain('data-composer-action="goal"');
  });

  it('keeps a running local command on Send while retaining an independent Stop', () => {
    const html = toolbarMarkup({ isLocalComposerCommand: true });

    expect(html).toContain('data-composer-action="send"');
    expect(html).toContain('aria-label="Send message"');
    expect(html).toContain('data-composer-action="stop"');
    expect(html).not.toContain('data-composer-action="queue"');
    expect(html.match(/data-composer-primary-state=/g)).toHaveLength(1);
    expect(html).toContain('data-composer-primary-state="stop"');
  });

  it('reports a rejected Stop without clearing the active Composer draft', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', {
      setTimeout: vi.fn(() => 1),
      clearTimeout: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      electronAPI: {},
    });
    const onInputChange = vi.fn();
    const onStop = vi.fn(async () => false);
    let renderer!: RenderedTree;
    await act(async () => {
      renderer = create(
        <InputArea
          sessionId="composer-stop-rejected"
          input="Keep the active draft"
          isResponding
          modelProvider="ollama"
          modelName="qwen2.5"
          modelPreferences={modelPreferences}
          mode="agent"
          runMode="standard"
          language="en"
          hasMessages
          agentStatus="configured"
          capabilities={{ runningSubmit: 'queue', attachments: false, goal: false }}
          onInputChange={onInputChange}
          onSend={vi.fn()}
          onQueue={vi.fn()}
          onProviderChange={vi.fn()}
          onModelChange={vi.fn()}
          onModelPreferencesChange={vi.fn()}
          onOpenSettings={vi.fn()}
          onStop={onStop}
          onSteer={vi.fn()}
        />
      );
    });

    await act(async () => {
      renderer.root.findByProps({ 'data-composer-action': 'stop' }).props.onClick();
    });

    expect(onStop).toHaveBeenCalledOnce();
    expect(onInputChange).not.toHaveBeenCalled();
    expect(renderer.root.findByProps({ role: 'status' })).toBeTruthy();
    expect(JSON.stringify(renderer.toJSON())).toContain('could not be stopped');
    await act(async () => renderer.unmount());
    vi.unstubAllGlobals();
  });

  it('presents an armed Hermes goal draft as a Set goal Composer action', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', {
      setTimeout: vi.fn(() => 1),
      clearTimeout: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      electronAPI: {},
    });
    let renderer!: RenderedTree;
    await act(async () => {
      renderer = create(
        <InputArea
          sessionId="composer-goal-armed"
          input="Ship the goal-mode UX"
          isResponding={false}
          modelProvider="ollama"
          modelName="qwen2.5"
          modelPreferences={modelPreferences}
          mode="agent"
          runMode="standard"
          language="en"
          hasMessages
          agentStatus="configured"
          capabilities={{ runningSubmit: 'queue', attachments: false, goal: true }}
          goalArmed
          onInputChange={vi.fn()}
          onSend={vi.fn()}
          onQueue={vi.fn()}
          onProviderChange={vi.fn()}
          onModelChange={vi.fn()}
          onModelPreferencesChange={vi.fn()}
          onOpenSettings={vi.fn()}
          onStop={vi.fn()}
          onSteer={vi.fn()}
        />
      );
    });

    expect(renderer.root.findByProps({ 'data-composer-input': 'true' }).props.placeholder).toBe(
      'Describe your goal, define measurable outcomes for best results'
    );
    expect(renderer.root.findByProps({ 'data-composer-action': 'send' }).props['aria-label']).toBe(
      'Set goal'
    );
    await act(async () => renderer.unmount());
    vi.unstubAllGlobals();
  });

  it('offers a visible Run as goal action without changing normal Enter send semantics', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', {
      setTimeout: vi.fn(() => 1),
      clearTimeout: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      electronAPI: {},
    });
    const onArmGoalFromDraft = vi.fn();
    const onSend = vi.fn(async () => true);
    let renderer!: RenderedTree;
    await act(async () => {
      renderer = create(
        <InputArea
          sessionId="composer-goal-suggestion"
          input="Goal: clean up permissions"
          isResponding={false}
          modelProvider="ollama"
          modelName="qwen2.5"
          modelPreferences={modelPreferences}
          mode="agent"
          runMode="standard"
          language="en"
          hasMessages
          agentStatus="configured"
          capabilities={{ runningSubmit: 'queue', attachments: false, goal: true }}
          goalSuggestionVisible
          onArmGoalFromDraft={onArmGoalFromDraft}
          onInputChange={vi.fn()}
          onSend={onSend}
          onQueue={vi.fn()}
          onProviderChange={vi.fn()}
          onModelChange={vi.fn()}
          onModelPreferencesChange={vi.fn()}
          onOpenSettings={vi.fn()}
          onStop={vi.fn()}
          onSteer={vi.fn()}
        />
      );
    });

    await act(async () => {
      renderer.root.findByProps({ 'data-composer-goal-suggestion': true }).props.onClick();
    });
    await act(async () => {
      renderer.root.findByProps({ 'data-composer-input': 'true' }).props.onKeyDown({
        key: 'Enter',
        shiftKey: false,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        isComposing: false,
        preventDefault: vi.fn(),
      });
    });

    expect(onArmGoalFromDraft).toHaveBeenCalledOnce();
    expect(onSend).toHaveBeenCalledOnce();
    await act(async () => renderer.unmount());
    vi.unstubAllGlobals();
  });

  // Production break caught: truncating the visible queue or omitting move controls hides work
  // and leaves keyboard users unable to reorder every visible queued turn.
  it('shows every queued turn with labeled keyboard controls for moving and removing it', () => {
    const queuedTurns = [
      { id: 'queued-1', content: 'First queued turn', attachmentPaths: [] },
      { id: 'queued-2', content: 'Second queued turn', attachmentPaths: [] },
      { id: 'queued-3', content: 'Third queued turn', attachmentPaths: [] },
      { id: 'queued-4', content: 'Fourth queued turn', attachmentPaths: [] },
    ];
    const html = renderToStaticMarkup(
      <StatusNotice
        agentStatus="configured"
        turnControlNotice=""
        queuedTurns={queuedTurns}
        language="en"
        onOpenSettings={vi.fn()}
        onRemoveQueuedTurn={vi.fn()}
        onFocusComposer={vi.fn()}
      />
    );

    expect(html).toContain('Queued turns · 4');
    expect(html.match(/role="listitem"/g)).toHaveLength(4);
    expect(html).toContain('First queued turn');
    expect(html).toContain('Fourth queued turn');
    expect(html.match(/aria-label="Move queued turn up"/g)).toHaveLength(4);
    expect(html.match(/aria-label="Move queued turn down"/g)).toHaveLength(4);
    expect(html.match(/aria-label="Remove from queue"/g)).toHaveLength(4);

    const moves: Array<{ id: string; direction: 'up' | 'down' }> = [];
    const onMoveQueuedTurn = (id: string, direction: 'up' | 'down') => {
      moves.push({ id, direction });
      const index = queuedTurns.findIndex((turn) => turn.id === id);
      const targetIndex = direction === 'up' ? index - 1 : index + 1;
      [queuedTurns[index], queuedTurns[targetIndex]] = [
        queuedTurns[targetIndex],
        queuedTurns[index],
      ];
    };
    const element = StatusNotice({
      agentStatus: 'configured',
      turnControlNotice: '',
      queuedTurns,
      language: 'en',
      onOpenSettings: vi.fn(),
      onRemoveQueuedTurn: vi.fn(),
      onMoveQueuedTurn,
    } as Parameters<typeof StatusNotice>[0] & {
      onMoveQueuedTurn: (id: string, direction: 'up' | 'down') => void;
    });
    const moveUpButtons = findQueueMoveUpButtons(element);
    const secondMoveUpButton = moveUpButtons[1];

    expect(secondMoveUpButton).toBeDefined();
    expect(secondMoveUpButton.props.onClick).toBeTypeOf('function');
    secondMoveUpButton.props.onClick?.();
    expect(moves).toEqual([{ id: 'queued-2', direction: 'up' }]);
    expect(queuedTurns.map((turn) => turn.id)).toEqual([
      'queued-2',
      'queued-1',
      'queued-3',
      'queued-4',
    ]);
  });

  it('exposes polite feedback, queue list semantics, and a 28px remove target', () => {
    const html = renderToStaticMarkup(
      <StatusNotice
        agentStatus="configured"
        turnControlNotice="Queued."
        queuedTurns={[
          {
            id: 'queued-1',
            content: 'Verify the Composer contract',
            attachmentPaths: [],
          },
        ]}
        language="en"
        onOpenSettings={vi.fn()}
        onRemoveQueuedTurn={vi.fn()}
        onFocusComposer={vi.fn()}
      />
    );

    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('aria-atomic="true"');
    expect(html).toContain('role="list"');
    expect(html).toContain('role="listitem"');
    expect(html).toContain('h-7 w-7');
    expect(html).toContain('aria-label="Remove from queue"');
  });

  it('integrates queued state with the scoped task-canvas composer surface', () => {
    const status = renderToStaticMarkup(
      <StatusNotice
        agentStatus="configured"
        turnControlNotice=""
        queuedTurns={[
          { id: 'queued-1', content: 'Verify the surface hierarchy', attachmentPaths: [] },
        ]}
        language="en"
        onOpenSettings={vi.fn()}
        onRemoveQueuedTurn={vi.fn()}
        onFocusComposer={vi.fn()}
      />
    );

    expect(status).toContain('data-task-canvas-status="queued"');
    expect(status).toContain('task-canvas-composer-status');
    expect(status).toContain('task-canvas-queue-row');
    expect(status).toContain('Queued turns');
    expect(status).toContain('aria-label="Remove from queue"');
  });

  it('keeps notice feedback scoped to the task-canvas composer surface', () => {
    const status = renderToStaticMarkup(
      <StatusNotice
        agentStatus="configured"
        turnControlNotice="Sent mid-run steering."
        queuedTurns={[]}
        language="en"
        onOpenSettings={vi.fn()}
        onRemoveQueuedTurn={vi.fn()}
        onFocusComposer={vi.fn()}
      />
    );

    expect(status).toContain('data-task-canvas-status="notice"');
    expect(status).toContain('task-canvas-composer-status');
    expect(status).toContain('Sent mid-run steering.');
  });

  it('keeps an empty queue agent error visibly scoped to the task-canvas composer', () => {
    const status = renderToStaticMarkup(
      <StatusNotice
        agentStatus="error"
        agentStatusReason="Connection refused"
        turnControlNotice=""
        queuedTurns={[]}
        language="en"
        onOpenSettings={vi.fn()}
        onRemoveQueuedTurn={vi.fn()}
        onFocusComposer={vi.fn()}
      />
    );

    expect(status).toContain('data-task-canvas-status="error"');
    expect(status).toContain('task-canvas-composer-status');
    expect(status).toContain('Model is not ready');
    expect(status).toContain('Connection refused');
  });

  // Production break caught: inert keyboard move actions cannot reorder queued work, and
  // dequeuing before acceptance loses the queue head or corrupts the resulting order.
  it('moves a queued turn and retains the reordered head until the send is accepted', () => {
    const sessionId = 'session-with-rejected-queue-head';
    const queue = [
      { id: 'queued-head', content: 'First', attachmentPaths: [] },
      { id: 'queued-second', content: 'Second', attachmentPaths: [] },
      { id: 'queued-third', content: 'Third', attachmentPaths: [] },
    ];
    useChatStore.setState({
      visibleQueuedTurnsBySessionId: { [sessionId]: queue },
    } as Partial<VisibleQueueStoreContract>);
    const store = useChatStore.getState() as unknown as VisibleQueueStoreContract;

    store.moveVisibleQueuedTurn(sessionId, 'queued-third', 'up');
    expect(store.visibleQueuedTurnsBySessionId[sessionId].map((turn) => turn.id)).toEqual([
      'queued-head',
      'queued-third',
      'queued-second',
    ]);

    store.consumeVisibleQueuedTurn(sessionId, 'queued-head', false);
    expect(store.visibleQueuedTurnsBySessionId[sessionId].map((turn) => turn.id)).toEqual([
      'queued-head',
      'queued-third',
      'queued-second',
    ]);

    store.consumeVisibleQueuedTurn(sessionId, 'queued-head', true);
    expect(
      (
        useChatStore.getState() as unknown as VisibleQueueStoreContract
      ).visibleQueuedTurnsBySessionId[sessionId].map((turn) => turn.id)
    ).toEqual(['queued-third', 'queued-second']);
  });

  it.each([
    {
      language: 'en' as AppSettings['language'],
      aria: 'Enter Shift+Enter Meta+Enter Control+Enter',
    },
    {
      language: 'zh' as AppSettings['language'],
      aria: 'Enter Shift+Enter Meta+Enter Control+Enter',
    },
  ])('describes the real InputArea keyboard contract in $language', ({ language, aria }) => {
    const html = renderToStaticMarkup(
      <InputArea
        sessionId={`composer-${language}`}
        input="Inspect the active task"
        isResponding
        modelProvider="ollama"
        modelName="qwen2.5"
        modelPreferences={modelPreferences}
        mode="agent"
        runMode="standard"
        language={language}
        hasMessages
        agentStatus="configured"
        onInputChange={vi.fn()}
        onSend={vi.fn()}
        onQueue={vi.fn()}
        onRemoveQueuedTurn={vi.fn()}
        onProviderChange={vi.fn()}
        onModelChange={vi.fn()}
        onModelPreferencesChange={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenFileExplorer={vi.fn()}
        onStop={vi.fn()}
        onSteer={vi.fn()}
      />
    );

    expect(html).toContain(`aria-keyshortcuts="${aria}"`);
    // CB-1：持久提示行删除后 aria-describedby 关联一并移除（键位经 aria-keyshortcuts 承载）。
    expect(html).not.toContain('aria-describedby');
    expect(html).not.toContain('composer-turn-control-hint');
    expect(html).toContain('data-task-canvas-composer="true"');
    expect(html).toContain('task-canvas-composer');
  });

  it.each([
    ['en', false, 'Ask anything…'],
    ['en', true, 'Ask anything…'],
    ['zh', false, '输入消息，或用 @ / 唤起工具…'],
    ['zh', true, '输入消息，或用 @ / 唤起工具…'],
  ] as const)(
    'shows composer guidance for %s with Tab rewrite %s',
    (language, rewriteEnabled, placeholder) => {
      mockComposerTabRewriteEnabled = rewriteEnabled;
      const html = renderToStaticMarkup(
        <InputArea
          sessionId="composer-empty"
          input=""
          isResponding={false}
          modelProvider="ollama"
          modelName="qwen2.5"
          modelPreferences={modelPreferences}
          mode="agent"
          runMode="standard"
          language={language}
          hasMessages={false}
          agentStatus="configured"
          onInputChange={vi.fn()}
          onSend={vi.fn()}
          onQueue={vi.fn()}
          onRemoveQueuedTurn={vi.fn()}
          onProviderChange={vi.fn()}
          onModelChange={vi.fn()}
          onModelPreferencesChange={vi.fn()}
          onOpenSettings={vi.fn()}
          onOpenFileExplorer={vi.fn()}
          onStop={vi.fn()}
          onSteer={vi.fn()}
        />
      );

      expect(html).toContain(`placeholder="${placeholder}"`);
      expect(html).not.toContain('data-composer-ghost-suggestion="true"');
      expect(html).not.toContain('Help me write...');
    }
  );

  it('hides Tab ghost by default even when a task has input (opt-in setting)', () => {
    mockComposerTabRewriteEnabled = false;
    const html = renderToStaticMarkup(
      <InputArea
        sessionId="composer-active-off"
        input="help me write an email"
        isResponding={false}
        modelProvider="ollama"
        modelName="qwen2.5"
        modelPreferences={modelPreferences}
        mode="agent"
        runMode="standard"
        language="en"
        hasMessages
        agentStatus="configured"
        onInputChange={vi.fn()}
        onSend={vi.fn()}
        onQueue={vi.fn()}
        onRemoveQueuedTurn={vi.fn()}
        onProviderChange={vi.fn()}
        onModelChange={vi.fn()}
        onModelPreferencesChange={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenFileExplorer={vi.fn()}
        onStop={vi.fn()}
        onSteer={vi.fn()}
      />
    );
    expect(html).not.toContain('data-composer-ghost-suggestion="true"');
  });

  it('shows the Tab ghost suggestion once enabled in settings and a task started with input', () => {
    mockComposerTabRewriteEnabled = true;
    const html = renderToStaticMarkup(
      <InputArea
        sessionId="composer-active"
        input="help me write an email"
        isResponding={false}
        modelProvider="ollama"
        modelName="qwen2.5"
        modelPreferences={modelPreferences}
        mode="agent"
        runMode="standard"
        language="en"
        hasMessages
        agentStatus="configured"
        onInputChange={vi.fn()}
        onSend={vi.fn()}
        onQueue={vi.fn()}
        onRemoveQueuedTurn={vi.fn()}
        onProviderChange={vi.fn()}
        onModelChange={vi.fn()}
        onModelPreferencesChange={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenFileExplorer={vi.fn()}
        onStop={vi.fn()}
        onSteer={vi.fn()}
      />
    );

    expect(html).toContain('data-composer-rewrite-discovery="true"');
    expect(html).toContain('Press Tab to polish draft');
    expect(html).not.toContain('outline first then write');
  });
});

describe('Composer files and folders picker', () => {
  async function preparePicker() {
    picker.root = await mkdtemp(join(tmpdir(), 'newcc-composer-picker-'));
    pickerRoots.push(picker.root);
    picker.paths = [];
    const attachments = await import('../../electron/modules/attachments');
    attachments.resetLocalAttachmentStoreForTests();
    const { registerFilesystemIpcHandlers } = await import('../../electron/ipc/filesystem.ipc');
    registerFilesystemIpcHandlers();
    const select = () =>
      picker.handlers.get('filesystem:selectFiles')!({}) as Promise<
        Array<{ id: string; filename: string }>
      >;
    return { select, store: attachments.getLocalAttachmentStore() };
  }

  it('opens an unrestricted multi-selection dialog and stores binary formats with their original bytes', async () => {
    const { select, store } = await preparePicker();
    const formats = ['pdf', 'docx', 'xlsx', 'pptx', 'md', 'ts', 'mp4', 'mp3', 'zip', 'unknown'];
    const bytes = Buffer.from([0, 255, 1, 128, 2, 0]);
    for (const extension of formats) {
      const file = join(picker.root, `sample.${extension}`);
      await writeFile(file, Buffer.concat([bytes, Buffer.from(extension)]));
      picker.paths.push(file);
    }
    const selections = await select();
    const { dialog } = await import('electron');
    expect(dialog.showOpenDialog).toHaveBeenLastCalledWith({
      title: 'Select files or folders',
      properties: ['openFile', 'openDirectory', 'multiSelections'],
      filters: [{ name: 'All files', extensions: ['*'] }],
    });
    expect(selections.map((entry) => entry.filename)).toEqual(
      formats.map((extension) => `sample.${extension}`)
    );
    for (const [index, entry] of selections.entries()) {
      expect(Buffer.from((await store.getBytes(entry.id))!)).toEqual(
        Buffer.concat([bytes, Buffer.from(formats[index])])
      );
    }
    await expect(store.put(bytes, 'clipboard.bin')).rejects.toThrow('Unsupported attachment type');
  });

  it('stores a UTF-8 folder manifest through depth two and skips dependency metadata and symlink traversal', async () => {
    const { select, store } = await preparePicker();
    const folder = join(picker.root, '项目');
    await mkdir(join(folder, 'src', 'nested'), { recursive: true });
    await writeFile(join(folder, 'src', 'hello.ts'), 'export {};');
    await writeFile(join(folder, 'src', 'nested', 'too-deep.txt'), 'hidden by depth');
    await writeFile(join(folder, '说明.md'), '说明');
    await writeFile(join(folder, '.DS_Store'), 'ignored');
    for (const ignored of ['.git', 'node_modules']) {
      await mkdir(join(folder, ignored));
      await writeFile(join(folder, ignored, 'secret.txt'), 'ignored');
    }
    await symlink(folder, join(folder, 'loop'));
    picker.paths = [folder];
    const selections = await select();
    expect(selections).toEqual([{ id: expect.stringMatching(/^sha256:/), filename: '项目/' }]);
    const ref = await store.get(selections[0].id);
    expect(ref?.filename).toBe('项目.folder.md');
    const manifest = Buffer.from((await store.getBytes(selections[0].id))!).toString('utf8');
    expect(manifest.split('\n')).toContain(`Full path: ${JSON.stringify(folder)}`);
    expect(manifest).toContain('说明.md');
    expect(manifest).toContain('hello.ts');
    expect(manifest).not.toMatch(/too-deep\.txt|secret\.txt|\.git|node_modules|\.DS_Store/);
    expect(manifest).toContain('```text');
  });

  it('caps folder manifests at 120 entries and identifies a truncated listing', async () => {
    const { select, store } = await preparePicker();
    const folder = join(picker.root, 'many');
    await mkdir(folder);
    await Promise.all(
      Array.from({ length: 125 }, (_, index) =>
        writeFile(join(folder, `entry-${String(index).padStart(3, '0')}.txt`), '')
      )
    );
    picker.paths = [folder];
    const [selection] = await select();
    expect(selection?.filename).toBe('many/');
    const manifest = Buffer.from((await store.getBytes(selection.id))!).toString('utf8');
    expect(manifest.match(/entry-\d{3}\.txt/g)).toHaveLength(120);
    expect(manifest).toContain('truncated');
  });

  it('keeps valid selections when other paths are unreadable or oversized, and handles cancellation', async () => {
    const { select, store } = await preparePicker();
    const good = join(picker.root, 'valid.md');
    const oversized = join(picker.root, 'huge.zip');
    await writeFile(good, '# Keep me');
    await writeFile(oversized, '');
    await truncate(oversized, 16 * 1024 * 1024 + 1);
    picker.paths = [join(picker.root, 'missing'), oversized, good];
    const selections = await select();
    expect(selections).toEqual([{ id: expect.stringMatching(/^sha256:/), filename: 'valid.md' }]);
    expect(Buffer.from((await store.getBytes(selections[0].id))!).toString()).toBe('# Keep me');
    picker.paths = [];
    await expect(select()).resolves.toEqual([]);
    expect(await readFile(good, 'utf8')).toBe('# Keep me');
  });
});
