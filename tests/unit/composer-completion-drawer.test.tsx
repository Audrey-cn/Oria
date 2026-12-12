import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ComposerCompletionDrawer } from '../../src/widgets/composer/ui/ComposerCompletionDrawer';
import { useEscapeDismissLayer } from '../../src/shared/hooks/useEscapeDismissLayer';
import type {
  ComposerSlashCommandItem,
  ComposerWorkspaceFileItem,
} from '../../src/widgets/composer/model/composerReferences';

vi.mock('../../src/shared/hooks/useEscapeDismissLayer', () => ({
  useEscapeDismissLayer: vi.fn(),
}));

const SLASH_COMMANDS: ComposerSlashCommandItem[] = [
  { command: '/help', description: 'Show help', category: 'Basics', kind: 'command' },
  { command: '/clean', description: 'Clean', category: 'Skills', kind: 'skill' },
];

const WORKSPACE_FILES: ComposerWorkspaceFileItem[] = [
  { relativePath: 'src/main.ts', isDirectory: false },
  { relativePath: 'docs', isDirectory: true },
];

function textOf(node: { children: unknown[] }): string {
  let text = '';
  const visit = (instance: { children: unknown[] }) => {
    for (const child of instance.children) {
      if (typeof child === 'string') text += child;
      else if (child && typeof child === 'object' && 'children' in child) {
        visit(child as { children: unknown[] });
      }
    }
  };
  visit(node);
  return text;
}

function renderDrawer(props: Partial<React.ComponentProps<typeof ComposerCompletionDrawer>> = {}) {
  let renderer: RenderedTree | undefined;
  act(() => {
    renderer = create(
      <ComposerCompletionDrawer
        visible
        kind="slash"
        language="en"
        loading={false}
        selectedIndex={0}
        slashCommands={SLASH_COMMANDS}
        workspaceFiles={[]}
        anchorRect={null}
        onSelectSlashCommand={vi.fn()}
        onSelectWorkspaceFile={vi.fn()}
        onClose={vi.fn()}
        {...props}
      />
    );
  });
  return renderer!;
}

describe('ComposerCompletionDrawer', () => {
  afterEach(() => vi.clearAllMocks());

  it('renders slash command rows with descriptions', () => {
    const renderer = renderDrawer();
    const root = renderer.root;
    expect(root.findByProps({ 'data-composer-completion-drawer': 'slash' })).toBeTruthy();
    const options = root.findAllByProps({ role: 'option' });
    expect(options).toHaveLength(2);
    expect(textOf(options[0])).toContain('/help');
    expect(textOf(options[0])).toContain('Show help');
    act(() => renderer.unmount());
  });

  it('shows category headers when browsing without changing option positions', () => {
    const renderer = renderDrawer({ showSlashCategories: true, selectedIndex: 1 });
    expect(textOf(renderer.root)).toContain('Basics');
    expect(textOf(renderer.root)).toContain('Skills');
    expect(textOf(renderer.root.findByProps({ 'data-completion-selected': 'true' }))).toContain(
      '/clean'
    );
    act(() => renderer.unmount());
  });

  it('marks only the selected row', () => {
    const renderer = renderDrawer({ selectedIndex: 1 });
    const selected = renderer.root.findAllByProps({ 'data-completion-selected': 'true' });
    expect(selected).toHaveLength(1);
    expect(textOf(selected[0])).toContain('/clean');
    act(() => renderer.unmount());
  });

  it('registers the Escape dismiss layer while visible', () => {
    const onClose = vi.fn();
    const renderer = renderDrawer({ onClose });

    expect(useEscapeDismissLayer).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: true,
        onDismiss: onClose,
        priority: 82,
      })
    );
    act(() => renderer.unmount());
  });

  it('renders workspace file rows with directory flag intact', () => {
    const renderer = renderDrawer({
      kind: 'file',
      slashCommands: [],
      workspaceFiles: WORKSPACE_FILES,
    });
    const options = renderer.root.findAllByProps({ role: 'option' });
    expect(options).toHaveLength(2);
    expect(textOf(options[0])).toContain('src/main.ts');
    expect(textOf(options[1])).toContain('docs');
    act(() => renderer.unmount());
  });

  it('shows an empty state with a slash hint', () => {
    const renderer = renderDrawer({ slashCommands: [] });
    // C2-9：slash 空态为 Codex slashCommands.noResults R1（无命令 / No commands），
    // 抽屉可访问名为 dialogLabel R1（Slash command menu）。
    expect(textOf(renderer.root)).toContain('No commands');
    expect(textOf(renderer.root)).toContain('/help');
    expect(renderer.root.findAllByProps({ 'aria-label': 'Slash command menu' }).length).toBe(1);
    act(() => renderer.unmount());
  });

  it('shows an empty state with a file hint for file triggers', () => {
    const renderer = renderDrawer({ kind: 'file', slashCommands: [], workspaceFiles: [] });
    expect(textOf(renderer.root)).toContain('No matches');
    expect(textOf(renderer.root)).toContain('@file:');
    act(() => renderer.unmount());
  });

  it('shows a loading row while file lookup is pending', () => {
    const renderer = renderDrawer({
      kind: 'file',
      loading: true,
      slashCommands: [],
      workspaceFiles: [],
    });
    expect(textOf(renderer.root)).toContain('Looking up…');
    act(() => renderer.unmount());
  });

  it('invokes pick handlers on click', () => {
    const onSelectSlashCommand = vi.fn();
    const renderer = renderDrawer({ onSelectSlashCommand });
    const options = renderer.root.findAllByProps({ role: 'option' });
    act(() => {
      options[0].props.onClick();
    });
    expect(onSelectSlashCommand).toHaveBeenCalledWith(SLASH_COMMANDS[0]);
    act(() => renderer.unmount());
  });

  it('renders nothing when hidden', () => {
    const renderer = renderDrawer({ visible: false });
    expect(() =>
      renderer.root.findByProps({ 'data-composer-completion-drawer': 'slash' })
    ).toThrow();
    act(() => renderer.unmount());
  });
});
