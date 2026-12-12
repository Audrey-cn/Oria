import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { InputArea } from '../../src/widgets/composer/ui/InputArea';
import type {
  ComposerSlashCommandItem,
  ComposerWorkspaceFileItem,
} from '../../src/widgets/composer/model/composerReferences';

vi.mock('../../src/shared/ui/model-selector/ModelSelector', () => ({
  ModelSelector: () => <button type="button">Model</button>,
}));

vi.mock('../../src/features/permission-settings', () => ({
  RunModeSelector: () => <button type="button">Run mode</button>,
}));

const P2_CAPABILITIES = {
  runningSubmit: 'queue' as const,
  attachments: false,
  goal: true,
  desktopParity: {
    attachments: 'hidden' as const,
    fileReferences: 'available' as const,
    folderReferences: 'hidden' as const,
    urlReferences: 'hidden' as const,
    slashCommands: 'available' as const,
    errorRecovery: { retry: true, diagnostics: true, repair: true, settings: true },
  },
};

const URL_CAPABILITIES = {
  ...P2_CAPABILITIES,
  desktopParity: { ...P2_CAPABILITIES.desktopParity, urlReferences: 'available' as const },
};

const SLASH_COMMANDS: ComposerSlashCommandItem[] = [
  { command: '/help', description: 'Show help', category: 'Basics', kind: 'command' },
  { command: '/new', description: 'New session', category: 'Session', kind: 'command' },
];

const WORKSPACE_FILES: ComposerWorkspaceFileItem[] = [
  { relativePath: 'src/main.ts', isDirectory: false },
  { relativePath: 'src/widgets', isDirectory: true },
];

function stubWindow() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', {
    setTimeout: vi.fn(() => 1),
    clearTimeout: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    electronAPI: {},
  });
}

function renderInputArea(overrides: Record<string, unknown> = {}) {
  const onInputChange = vi.fn();
  const rendererRef: { current: RenderedTree | undefined } = { current: undefined };
  act(() => {
    rendererRef.current = create(
      <InputArea
        sessionId="composer-p2"
        input=""
        isResponding={false}
        modelProvider="ollama"
        modelName="qwen2.5"
        mode="agent"
        runMode="standard"
        language="en"
        hasMessages={false}
        agentStatus="configured"
        capabilities={P2_CAPABILITIES}
        onInputChange={onInputChange}
        onSend={vi.fn()}
        onOpenSettings={vi.fn()}
        onStop={vi.fn()}
        onSteer={vi.fn()}
        {...overrides}
      />
    );
  });
  return {
    onInputChange,
    get renderer() {
      return rendererRef.current!;
    },
  };
}

function setTextarea(renderer: RenderedTree, value: string, caret: number) {
  const textarea = renderer.root.findByProps({ 'data-composer-input': 'true' });
  act(() => {
    textarea.props.onChange({ target: { value, selectionStart: caret } });
  });
  act(() => {
    textarea.props.onSelect({ target: { value, selectionStart: caret } });
  });
}

describe('InputArea slash-command completion (P2)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('opens the slash popover for a half-typed command and inserts the pick', async () => {
    stubWindow();
    const { onInputChange, renderer } = renderInputArea({
      input: '/he',
      slashCommands: SLASH_COMMANDS,
    });

    setTextarea(renderer, '/he', 3);
    const drawer = renderer.root.findByProps({ 'data-composer-completion-drawer': 'slash' });
    expect(drawer.findAllByProps({ role: 'option' })).toHaveLength(1);

    const textarea = renderer.root.findByProps({ 'data-composer-input': 'true' });
    await act(async () => {
      textarea.props.onKeyDown({ key: 'Tab', preventDefault: vi.fn() });
    });
    expect(onInputChange).toHaveBeenCalledWith('/help ');
    await act(async () => renderer.unmount());
  });

  it('keeps the drawer closed when the capability is hidden', async () => {
    stubWindow();
    const { renderer } = renderInputArea({
      input: '/he',
      slashCommands: SLASH_COMMANDS,
      capabilities: {
        ...P2_CAPABILITIES,
        desktopParity: { ...P2_CAPABILITIES.desktopParity, slashCommands: 'hidden' },
      },
    });
    setTextarea(renderer, '/he', 3);
    expect(
      renderer.root.findAllByProps({ 'data-composer-completion-drawer': 'slash' })
    ).toHaveLength(0);
    await act(async () => renderer.unmount());
  });
});

describe('InputArea @file reference completion (P2)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lists workspace files after @path and inserts a typed @file: directive', async () => {
    stubWindow();
    const onListWorkspaceFiles = vi.fn(async () => WORKSPACE_FILES);
    const { onInputChange, renderer } = renderInputArea({
      input: '@src/',
      onListWorkspaceFiles,
    });

    setTextarea(renderer, '@src/', 5);
    // Let the async file lookup settle.
    await act(async () => undefined);
    const drawer = renderer.root.findByProps({ 'data-composer-completion-drawer': 'file' });
    expect(drawer.findAllByProps({ role: 'option' })).toHaveLength(2);
    expect(onListWorkspaceFiles).toHaveBeenCalledWith('src/');

    const textarea = renderer.root.findByProps({ 'data-composer-input': 'true' });
    await act(async () => {
      textarea.props.onKeyDown({ key: 'Tab', preventDefault: vi.fn() });
    });
    expect(onInputChange).toHaveBeenCalledWith('@file:src/main.ts ');
    await act(async () => renderer.unmount());
  });

  it('inserts a folder directive for directory picks', async () => {
    stubWindow();
    const onListWorkspaceFiles = vi.fn(async () => WORKSPACE_FILES);
    const { onInputChange, renderer } = renderInputArea({
      input: '@src/',
      onListWorkspaceFiles,
    });

    setTextarea(renderer, '@src/', 5);
    await act(async () => undefined);
    const drawer = renderer.root.findByProps({ 'data-composer-completion-drawer': 'file' });
    const options = drawer.findAllByProps({ role: 'option' });
    await act(async () => {
      options[1].props.onClick();
    });
    expect(onInputChange).toHaveBeenCalledWith('@folder:src/widgets ');
    await act(async () => renderer.unmount());
  });

  it('leaves bare @mentions to the mention dropdown', async () => {
    stubWindow();
    const onListWorkspaceFiles = vi.fn(async () => WORKSPACE_FILES);
    const { renderer } = renderInputArea({
      input: '@teammate',
      onListWorkspaceFiles,
    });
    setTextarea(renderer, '@teammate', 9);
    await act(async () => undefined);
    expect(
      renderer.root.findAllByProps({ 'data-composer-completion-drawer': 'file' })
    ).toHaveLength(0);
    expect(onListWorkspaceFiles).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });
});

describe('InputArea path-reference promotion (P2)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('promotes a hand-typed file path into @file: on space', async () => {
    stubWindow();
    const { onInputChange, renderer } = renderInputArea({
      input: 'read @src/main.ts',
    });
    const textarea = renderer.root.findByProps({ 'data-composer-input': 'true' });
    setTextarea(renderer, 'read @src/main.ts', 17);

    await act(async () => {
      textarea.props.onKeyDown({ key: ' ', preventDefault: vi.fn() });
    });
    expect(onInputChange).toHaveBeenCalledWith('read @file:`src/main.ts` ');
    await act(async () => renderer.unmount());
  });

  it('promotes a trailing-separator path into @folder: on space', async () => {
    stubWindow();
    const { onInputChange, renderer } = renderInputArea({
      input: '@docs/',
    });
    const textarea = renderer.root.findByProps({ 'data-composer-input': 'true' });
    setTextarea(renderer, '@docs/', 6);

    await act(async () => {
      textarea.props.onKeyDown({ key: ' ', preventDefault: vi.fn() });
    });
    expect(onInputChange).toHaveBeenCalledWith('@folder:`docs` ');
    await act(async () => renderer.unmount());
  });

  it('pathifies pasted bare paths while leaving mentions alone', async () => {
    stubWindow();
    const { onInputChange, renderer } = renderInputArea({ input: '' });
    const textarea = renderer.root.findByProps({ 'data-composer-input': 'true' });

    await act(async () => {
      textarea.props.onPaste({
        clipboardData: { files: [], getData: () => '@src/main.ts and @teammate' },
        preventDefault: vi.fn(),
        target: { selectionStart: 0, selectionEnd: 0 },
      });
    });
    expect(onInputChange).toHaveBeenCalledWith('@file:`src/main.ts` and @teammate');
    await act(async () => renderer.unmount());
  });
});

describe('InputArea slash-command navigation (P2)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('moves selection with arrows and commits Enter on the highlighted row', async () => {
    stubWindow();
    const { onInputChange, renderer } = renderInputArea({
      input: '/',
      slashCommands: SLASH_COMMANDS,
    });
    setTextarea(renderer, '/', 1);

    const textarea = renderer.root.findByProps({ 'data-composer-input': 'true' });
    await act(async () => {
      textarea.props.onKeyDown({ key: 'ArrowDown', preventDefault: vi.fn() });
    });
    await act(async () => {
      textarea.props.onKeyDown({ key: 'Enter', preventDefault: vi.fn() });
    });
    expect(onInputChange).toHaveBeenCalledWith('/new ');
    await act(async () => renderer.unmount());
  });

  it('keeps parameterized commands and path-like slashes out of the popover', async () => {
    stubWindow();
    const parameterized = renderInputArea({
      input: '/goal ship it',
      slashCommands: SLASH_COMMANDS,
    });
    setTextarea(parameterized.renderer, '/goal ship it', 13);
    expect(
      parameterized.renderer.root.findAllByProps({ 'data-composer-completion-drawer': 'slash' })
    ).toHaveLength(0);
    await act(async () => parameterized.renderer.unmount());

    const pathLike = renderInputArea({
      input: '/usr/local',
      slashCommands: SLASH_COMMANDS,
    });
    setTextarea(pathLike.renderer, '/usr/local', 10);
    expect(
      pathLike.renderer.root.findAllByProps({ 'data-composer-completion-drawer': 'slash' })
    ).toHaveLength(0);
    await act(async () => pathLike.renderer.unmount());
  });
});

describe('InputArea URL refs (P2)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('chips a bare URL typed before the caret when space is pressed', async () => {
    stubWindow();
    const { onInputChange, renderer } = renderInputArea({
      input: 'see https://example.dev/a',
      capabilities: URL_CAPABILITIES,
    });
    const textarea = renderer.root.findByProps({ 'data-composer-input': 'true' });
    setTextarea(renderer, 'see https://example.dev/a', 25);

    await act(async () => {
      textarea.props.onKeyDown({ key: ' ', preventDefault: vi.fn() });
    });
    expect(onInputChange).toHaveBeenCalledWith('see @url:`https://example.dev/a` ');
    await act(async () => renderer.unmount());
  });

  it('keeps sentence punctuation outside the chipped URL', async () => {
    stubWindow();
    const { onInputChange, renderer } = renderInputArea({
      input: 'https://example.dev.',
      capabilities: URL_CAPABILITIES,
    });
    const textarea = renderer.root.findByProps({ 'data-composer-input': 'true' });
    setTextarea(renderer, 'https://example.dev.', 20);

    await act(async () => {
      textarea.props.onKeyDown({ key: ' ', preventDefault: vi.fn() });
    });
    expect(onInputChange).toHaveBeenCalledWith('@url:`https://example.dev`. ');
    await act(async () => renderer.unmount());
  });

  it('quotes a URL typed after an explicit @url: scope', async () => {
    stubWindow();
    const { onInputChange, renderer } = renderInputArea({
      input: '@url:https://example.dev',
      capabilities: URL_CAPABILITIES,
    });
    const textarea = renderer.root.findByProps({ 'data-composer-input': 'true' });
    setTextarea(renderer, '@url:https://example.dev', 24);

    await act(async () => {
      textarea.props.onKeyDown({ key: ' ', preventDefault: vi.fn() });
    });
    expect(onInputChange).toHaveBeenCalledWith('@url:`https://example.dev` ');
    await act(async () => renderer.unmount());
  });

  it('leaves URLs alone when the capability is hidden', async () => {
    stubWindow();
    const { onInputChange, renderer } = renderInputArea({
      input: 'https://example.dev',
      capabilities: P2_CAPABILITIES,
    });
    const textarea = renderer.root.findByProps({ 'data-composer-input': 'true' });
    setTextarea(renderer, 'https://example.dev', 19);
    onInputChange.mockClear();

    await act(async () => {
      textarea.props.onKeyDown({ key: ' ', preventDefault: vi.fn() });
    });
    expect(onInputChange).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('linkifies pasted URLs and consumes an open @url: scope', async () => {
    stubWindow();
    const { onInputChange, renderer } = renderInputArea({
      input: '@url:',
      capabilities: URL_CAPABILITIES,
    });
    const textarea = renderer.root.findByProps({ 'data-composer-input': 'true' });
    setTextarea(renderer, '@url:', 5);

    await act(async () => {
      textarea.props.onPaste({
        clipboardData: { files: [], getData: () => 'https://example.dev/a' },
        preventDefault: vi.fn(),
        target: { selectionStart: 5, selectionEnd: 5 },
      });
    });
    expect(onInputChange).toHaveBeenCalledWith('@url:`https://example.dev/a`');
    await act(async () => renderer.unmount());
  });

  it('leaves pasted URLs unchanged when the capability is hidden', async () => {
    stubWindow();
    const { onInputChange, renderer } = renderInputArea({
      input: 'see https://example.dev',
      capabilities: P2_CAPABILITIES,
    });
    const textarea = renderer.root.findByProps({ 'data-composer-input': 'true' });
    const preventDefault = vi.fn();

    await act(async () => {
      textarea.props.onPaste({
        clipboardData: { files: [], getData: () => 'https://example.dev/a' },
        preventDefault,
        target: { selectionStart: 19, selectionEnd: 19 },
      });
    });
    expect(onInputChange).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('does not rewrite pasted URLs while composing', async () => {
    stubWindow();
    const { onInputChange, renderer } = renderInputArea({
      input: 'https://example.dev',
      capabilities: URL_CAPABILITIES,
    });
    const textarea = renderer.root.findByProps({ 'data-composer-input': 'true' });
    const preventDefault = vi.fn();

    act(() => {
      textarea.props.onCompositionStart();
    });
    await act(async () => {
      textarea.props.onPaste({
        clipboardData: { files: [], getData: () => 'https://example.dev/a' },
        preventDefault,
        target: { selectionStart: 19, selectionEnd: 19 },
      });
    });
    expect(onInputChange).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });
});

describe('InputArea IME composition (P2)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('suppresses the slash drawer while composing and restores it after', async () => {
    stubWindow();
    const { renderer } = renderInputArea({ input: '/he', slashCommands: SLASH_COMMANDS });
    const textarea = renderer.root.findByProps({ 'data-composer-input': 'true' });
    setTextarea(renderer, '/he', 3);
    expect(
      renderer.root.findAllByProps({ 'data-composer-completion-drawer': 'slash' })
    ).toHaveLength(1);

    act(() => {
      textarea.props.onCompositionStart();
    });
    setTextarea(renderer, '/he', 3);
    expect(
      renderer.root.findAllByProps({ 'data-composer-completion-drawer': 'slash' })
    ).toHaveLength(0);

    act(() => {
      textarea.props.onCompositionEnd();
    });
    setTextarea(renderer, '/he', 3);
    expect(
      renderer.root.findAllByProps({ 'data-composer-completion-drawer': 'slash' })
    ).toHaveLength(1);
    await act(async () => renderer.unmount());
  });

  it('suppresses the file drawer while composing and restores it after', async () => {
    stubWindow();
    const onListWorkspaceFiles = vi.fn(async () => WORKSPACE_FILES);
    const { renderer } = renderInputArea({
      input: '@src/',
      onListWorkspaceFiles,
    });
    const textarea = renderer.root.findByProps({ 'data-composer-input': 'true' });
    setTextarea(renderer, '@src/', 5);
    await act(async () => undefined);
    expect(
      renderer.root.findAllByProps({ 'data-composer-completion-drawer': 'file' })
    ).toHaveLength(1);

    act(() => {
      textarea.props.onCompositionStart();
    });
    setTextarea(renderer, '@src/', 5);
    expect(
      renderer.root.findAllByProps({ 'data-composer-completion-drawer': 'file' })
    ).toHaveLength(0);

    act(() => {
      textarea.props.onCompositionEnd();
    });
    setTextarea(renderer, '@src/', 5);
    await act(async () => undefined);
    expect(
      renderer.root.findAllByProps({ 'data-composer-completion-drawer': 'file' })
    ).toHaveLength(1);
    await act(async () => renderer.unmount());
  });

  it('does not submit while composing', async () => {
    stubWindow();
    const onSend = vi.fn(async () => true);
    const { renderer } = renderInputArea({ input: '中', onSend });
    const textarea = renderer.root.findByProps({ 'data-composer-input': 'true' });

    act(() => {
      textarea.props.onCompositionStart();
    });
    await act(async () => {
      textarea.props.onKeyDown({ key: 'Enter', preventDefault: vi.fn() });
    });
    expect(onSend).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('does not commit a slash completion while composing', async () => {
    stubWindow();
    const { onInputChange, renderer } = renderInputArea({
      input: '/he',
      slashCommands: SLASH_COMMANDS,
    });
    const textarea = renderer.root.findByProps({ 'data-composer-input': 'true' });
    setTextarea(renderer, '/he', 3);
    onInputChange.mockClear();

    act(() => {
      textarea.props.onCompositionStart();
    });
    await act(async () => {
      textarea.props.onKeyDown({ key: 'Tab', preventDefault: vi.fn() });
    });
    expect(onInputChange).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });
});

describe('InputArea hermes @mention insertion (B4)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('opens the dropdown for a hermes-built item and inserts @ label', async () => {
    stubWindow();
    const { onInputChange, renderer } = renderInputArea({
      input: '@Cod',
      mentionItems: [{ id: 'agent:codex', label: 'Codex', category: 'sub-agent' }],
    });
    setTextarea(renderer, '@Cod', 4);
    await act(async () => undefined);

    const rows = renderer.root.findAllByProps({ 'data-mention-source': 'sub-agent' });
    expect(rows.length).toBeGreaterThan(0);
    act(() => {
      rows[0].props.onClick();
    });
    expect(onInputChange).toHaveBeenCalledWith('@Codex ');
    await act(async () => renderer.unmount());
  });

  it('shows no dropdown when the query matches no mention item', async () => {
    stubWindow();
    const { renderer } = renderInputArea({
      input: '@Nope',
      mentionItems: [{ id: 'agent:codex', label: 'Codex', category: 'sub-agent' }],
    });
    setTextarea(renderer, '@Nope', 5);
    await act(async () => undefined);
    expect(renderer.root.findAllByProps({ 'data-mention-source': 'sub-agent' })).toHaveLength(0);
    await act(async () => renderer.unmount());
  });
});

describe('InputArea drop-to-attach overlay (C2-14)', () => {
  afterEach(() => vi.unstubAllGlobals());

  const ATTACH_CAPABILITIES = { ...P2_CAPABILITIES, attachments: true as const };

  function dragEnter(renderer: RenderedTree) {
    const canvas = renderer.root.findByProps({ 'data-task-canvas-composer': 'true' });
    act(() => {
      canvas.props.onDragEnter({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
    });
  }

  it('shows the adopted 松开即可添加 overlay while dragging files (zh)', async () => {
    stubWindow();
    const { renderer } = renderInputArea({ language: 'zh', capabilities: ATTACH_CAPABILITIES });
    const tree = JSON.stringify(renderer.toJSON() ?? null);
    expect(tree).not.toContain('松开即可添加');
    dragEnter(renderer);
    const dragging = JSON.stringify(renderer.toJSON() ?? null);
    expect(dragging).toContain('松开即可添加');
    expect(dragging).not.toContain('松开以添加文件');
    await act(async () => renderer.unmount());
  });

  it('shows the Codex English value Drop to attach (en)', async () => {
    stubWindow();
    const { renderer } = renderInputArea({ language: 'en', capabilities: ATTACH_CAPABILITIES });
    dragEnter(renderer);
    const tree = JSON.stringify(renderer.toJSON() ?? null);
    expect(tree).toContain('Drop to attach');
    expect(tree).not.toContain('Drop to attach files');
    await act(async () => renderer.unmount());
  });

  it('does not render the overlay when attachments are disabled', async () => {
    stubWindow();
    const { renderer } = renderInputArea({ language: 'zh' });
    const canvas = renderer.root.findByProps({ 'data-task-canvas-composer': 'true' });
    expect(canvas.props.onDragEnter).toBeUndefined();
    expect(JSON.stringify(renderer.toJSON() ?? null)).not.toContain('松开即可添加');
    await act(async () => renderer.unmount());
  });
});
