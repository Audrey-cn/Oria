import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  MentionDropdown,
  useMentionState,
  type MentionItem,
} from '../../src/widgets/composer/ui/MentionDropdown';
import { useEscapeDismissLayer } from '../../src/shared/hooks/useEscapeDismissLayer';

vi.mock('../../src/shared/hooks/useEscapeDismissLayer', () => ({
  useEscapeDismissLayer: vi.fn(),
}));

const MIXED_ITEMS: MentionItem[] = [
  { id: 'agent:helper', label: 'Helper', category: 'sub-agent' },
  { id: 'mcp:files', label: 'Files server', category: 'mcp' },
  { id: 'skill:clean', label: 'Clean', category: 'skill' },
  { id: 'plugin:sync', label: 'Sync', category: 'plugin' },
  { id: 'ctx:rules', label: 'Project rules', category: 'context' },
  { id: 'file:src/main.ts', label: 'src/main.ts', category: 'file' },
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

function renderDropdown(props: Partial<React.ComponentProps<typeof MentionDropdown>> = {}) {
  let renderer: RenderedTree | undefined;
  act(() => {
    renderer = create(
      <MentionDropdown
        visible
        items={MIXED_ITEMS}
        selectedIndex={0}
        language="zh"
        onSelect={vi.fn()}
        onClose={vi.fn()}
        {...props}
      />
    );
  });
  return renderer!;
}

function headerTexts(renderer: RenderedTree): string[] {
  return renderer.root
    .findAll((node) => node.type === 'div' && node.props.className?.includes?.('uppercase'))
    .map((node) => textOf(node));
}

describe('MentionDropdown', () => {
  afterEach(() => vi.clearAllMocks());

  it('renders C2-10 adopted section headers for mixed sources (zh)', () => {
    const renderer = renderDropdown();
    // 同值零 diff 组头（Codex skills/plugins/files）+ 值采用（agents→sub-agent、mcpServers→mcp）。
    expect(headerTexts(renderer)).toEqual([
      '智能体',
      'MCP 服务器',
      '技能',
      '插件',
      '上下文',
      '文件',
    ]);
    act(() => renderer.unmount());
  });

  it('renders English headers mirroring the Codex defaultMessages', () => {
    const renderer = renderDropdown({ language: 'en' });
    expect(headerTexts(renderer)).toEqual([
      'Agents',
      'MCP servers',
      'Skills',
      'Plugins',
      'Context',
      'Files',
    ]);
    act(() => renderer.unmount());
  });

  it('keeps New CC badges (Codex has none) and item labels intact', () => {
    const renderer = renderDropdown();
    const badges = renderer.root
      .findAll((node) => typeof node.props['data-mention-source'] === 'string')
      .map((node) => textOf(node));
    // 每行文本 = item label + 行尾徽标（New CC 特有，Codex 无徽标概念）。
    expect(badges[0]).toContain('Helper');
    expect(badges[0]).toContain('顾问');
    expect(badges[1]).toContain('Files server');
    expect(badges[1]).toContain('MCP');
    expect(badges[5]).toContain('src/main.ts');
    act(() => renderer.unmount());
  });

  it('renders nothing when there are no matching items (noResults 不注入空态行)', () => {
    const renderer = renderDropdown({ items: [] });
    expect(renderer.toJSON()).toBeNull();
    expect(
      renderer.root.findAll((node) => typeof node.props['data-mention-source'] === 'string')
    ).toHaveLength(0);
    act(() => renderer.unmount());
  });

  it('renders nothing when hidden', () => {
    const renderer = renderDropdown({ visible: false });
    expect(renderer.toJSON()).toBeNull();
    act(() => renderer.unmount());
  });

  it('registers the Escape dismiss layer while visible', () => {
    const onClose = vi.fn();
    renderDropdown({ onClose });
    expect(useEscapeDismissLayer).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true, onDismiss: onClose, priority: 80 })
    );
  });

  it('invokes the select handler with the clicked item', () => {
    const onSelect = vi.fn();
    const renderer = renderDropdown({ onSelect });
    const rows = renderer.root.findAll(
      (node) => typeof node.props['data-mention-source'] === 'string'
    );
    act(() => {
      rows[2].props.onClick();
    });
    expect(onSelect).toHaveBeenCalledWith(MIXED_ITEMS[2]);
    act(() => renderer.unmount());
  });
});

describe('useMentionState', () => {
  it('activates on a bare @ with an empty query', () => {
    const result = renderMention('Hello @', 7);
    expect(result.isMentionActive).toBe(true);
    expect(result.mentionQuery).toBe('');
    expect(result.mentionStart).toBe(6);
  });

  it('captures the query after @ and reports the start', () => {
    const result = renderMention('Hi @Cod', 7);
    expect(result.isMentionActive).toBe(true);
    expect(result.mentionQuery).toBe('Cod');
    expect(result.mentionStart).toBe(3);
  });

  it('keeps a localized mention active while the user narrows its label', () => {
    expect(renderMention('引用 @项目规', 7)).toEqual({
      isMentionActive: true,
      mentionQuery: '项目规',
      mentionStart: 3,
    });
  });

  it('deactivates once @ is no longer the last token', () => {
    const result = renderMention('@Cod then', 9);
    expect(result.isMentionActive).toBe(false);
    expect(result.mentionQuery).toBe('');
  });
});

function renderMention(input: string, caretPos: number) {
  let result: ReturnType<typeof useMentionState> | undefined;
  act(() => {
    const Harness = () => {
      result = useMentionState(input, caretPos);
      return null;
    };
    create(<Harness />);
  });
  return result!;
}
