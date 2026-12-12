import type { ReactNode } from 'react';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DirectiveChip } from '../../src/modules/chat-shell/components/DirectiveChip';
import {
  DirectiveChipActions,
  directiveActionsFor,
  type DirectivePillAnchor,
} from '../../src/modules/chat-shell/components/DirectiveChipActions';
import { MarkdownRenderer } from '../../src/modules/chat-shell/components/MarkdownRenderer';
import { MessageBubble } from '../../src/modules/chat-shell/components/MessageBubble';

vi.mock('react-dom', async () => {
  const actual = await vi.importActual<typeof import('react-dom')>('react-dom');
  const patched = { ...actual, createPortal: (node: ReactNode) => node as never };
  return { ...patched, default: patched };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function stubWindow() {
  vi.stubGlobal('window', {
    open: vi.fn(),
    setTimeout: (...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof clearTimeout>) => globalThis.clearTimeout(...args),
  });
}

function textOf(node: { children: ReactNode[] }): string {
  let text = '';
  const visit = (child: ReactNode) => {
    if (typeof child === 'string') text += child;
    else if (Array.isArray(child)) child.forEach(visit);
    else if (child && typeof child === 'object' && 'children' in child) {
      visit((child as { children: ReactNode }).children);
    }
  };
  (node.children ?? []).forEach(visit);
  return text;
}

describe('directive chip rendering', () => {
  it('renders url/file/folder/session directives as chips with ref attributes', () => {
    stubWindow();
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = create(
        <MarkdownRenderer
          content={
            'See @url:`https://example.com/a b` and @session:`profile/abc` plus ' +
            '@file:src/main.ts and @folder:src'
          }
          language="en"
          onOpenFile={() => undefined}
          onOpenSession={() => undefined}
        />
      );
    });

    const chips = renderer!.root.findAll(
      (node) =>
        node.props &&
        typeof node.props === 'object' &&
        typeof node.props.onPointerEnter === 'function'
    );
    expect(chips.filter((chip) => chip.props['data-ref-kind'] === 'url')).toHaveLength(1);
    expect(
      chips.filter((chip) => chip.props['data-ref-id'] === 'https://example.com/a b')
    ).toHaveLength(1);
    expect(chips.filter((chip) => chip.props['data-ref-kind'] === 'session')).toHaveLength(1);
    expect(chips.filter((chip) => chip.props['data-ref-kind'] === 'file')).toHaveLength(1);
    expect(chips.filter((chip) => chip.props['data-ref-kind'] === 'folder')).toHaveLength(1);
    expect(textOf(renderer!.root)).toContain('@url:`https://example.com/a b`');
    expect(textOf(renderer!.root)).toContain('@folder:src');
    act(() => renderer?.unmount());
  });

  it('keeps plain prose around directives intact', () => {
    stubWindow();
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = create(
        <MarkdownRenderer content={'Read @file:src/main.ts carefully.'} language="en" />
      );
    });
    const text = textOf(renderer!.root);
    expect(text).toContain('Read ');
    expect(text).toContain(' carefully.');
    act(() => renderer?.unmount());
  });

  it('chips an unquoted assistant @url that GFM autolinks', () => {
    stubWindow();
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = create(
        <MarkdownRenderer
          content={'See @url:https://example.com/page now'}
          language="en"
          onOpenFile={() => undefined}
          onOpenSession={() => undefined}
        />
      );
    });

    const urlChips = renderer!.root.findAll(
      (node) =>
        typeof node.props?.onPointerEnter === 'function' && node.props['data-ref-kind'] === 'url'
    );
    expect(urlChips).toHaveLength(1);
    expect(urlChips[0].props['data-ref-id']).toBe('https://example.com/page');
    expect(textOf(renderer!.root)).toContain('@url:https://example.com/page');
    expect(textOf(renderer!.root)).toContain('See ');
    expect(textOf(renderer!.root)).toContain(' now');
    expect(textOf(renderer!.root).match(/@url:/g)).toHaveLength(1);
    act(() => renderer?.unmount());
  });

  it('chips a directive before a bare markdown link and keeps the link', () => {
    stubWindow();
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = create(
        <MarkdownRenderer
          content={'Use @file:src/main.ts and [docs](https://example.com)'}
          language="en"
          onOpenFile={() => undefined}
          onOpenSession={() => undefined}
        />
      );
    });

    const fileChips = renderer!.root.findAll(
      (node) =>
        typeof node.props?.onPointerEnter === 'function' && node.props['data-ref-kind'] === 'file'
    );
    expect(fileChips).toHaveLength(1);
    expect(fileChips[0].props['data-ref-id']).toBe('src/main.ts');
    expect(
      renderer!.root.findAll(
        (node) => node.type === 'a' && node.props.href === 'https://example.com'
      )
    ).toHaveLength(1);
    expect(textOf(renderer!.root)).toContain('@file:src/main.ts');
    expect(textOf(renderer!.root)).toContain('docs');
    act(() => renderer?.unmount());
  });

  it('chips a file directive before an unquoted trailing @url directive', () => {
    stubWindow();
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = create(
        <MarkdownRenderer
          content={'Use @file:src/main.ts @url:https://example.com'}
          language="en"
          onOpenFile={() => undefined}
          onOpenSession={() => undefined}
        />
      );
    });

    const chips = renderer!.root.findAll(
      (node) => typeof node.props?.onPointerEnter === 'function' && node.props['data-ref-kind']
    );
    expect(chips.map((chip) => chip.props['data-ref-kind']).sort()).toEqual(['file', 'url']);
    expect(chips.find((chip) => chip.props['data-ref-kind'] === 'file')?.props['data-ref-id']).toBe(
      'src/main.ts'
    );
    expect(chips.find((chip) => chip.props['data-ref-kind'] === 'url')?.props['data-ref-id']).toBe(
      'https://example.com'
    );
    expect(textOf(renderer!.root)).toContain('@file:src/main.ts');
    expect(textOf(renderer!.root)).toContain('@url:https://example.com');
    expect(textOf(renderer!.root).match(/@url:/g)).toHaveLength(1);
    act(() => renderer?.unmount());
  });

  it('chips a file directive before a quoted trailing @url directive', () => {
    stubWindow();
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = create(
        <MarkdownRenderer
          content={'Open @file:src/main.ts @url:`https://example.com/a b`'}
          language="en"
          onOpenFile={() => undefined}
          onOpenSession={() => undefined}
        />
      );
    });

    const chips = renderer!.root.findAll(
      (node) => typeof node.props?.onPointerEnter === 'function' && node.props['data-ref-kind']
    );
    expect(chips.map((chip) => chip.props['data-ref-kind']).sort()).toEqual(['file', 'url']);
    expect(chips.find((chip) => chip.props['data-ref-kind'] === 'url')?.props['data-ref-id']).toBe(
      'https://example.com/a b'
    );
    expect(textOf(renderer!.root)).toContain('@file:src/main.ts');
    expect(textOf(renderer!.root)).toContain('@url:`https://example.com/a b`');
    expect(textOf(renderer!.root).match(/@url:/g)).toHaveLength(1);
    act(() => renderer?.unmount());
  });

  it('keeps a text+link adjacency with no directive unchanged', () => {
    stubWindow();
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = create(
        <MarkdownRenderer
          content={'See [docs](https://example.com) for details'}
          language="en"
          onOpenFile={() => undefined}
          onOpenSession={() => undefined}
        />
      );
    });

    expect(
      renderer!.root.findAll(
        (node) => node.type === 'a' && node.props.href === 'https://example.com'
      )
    ).toHaveLength(1);
    expect(textOf(renderer!.root)).toContain('See ');
    expect(textOf(renderer!.root)).toContain('docs');
    expect(textOf(renderer!.root)).toContain(' for details');
    act(() => renderer?.unmount());
  });

  it('does not chip a directive kind without an action', () => {
    stubWindow();
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = create(
        <MarkdownRenderer content={'A tool ref stays prose: @tool:whatever'} language="en" />
      );
    });
    expect(renderer!.root.findAllByProps({ 'data-ref-kind': 'tool' })).toHaveLength(0);
    expect(textOf(renderer!.root)).toContain('@tool:whatever');
    act(() => renderer?.unmount());
  });

  it('renders directive chips inside a user message bubble', () => {
    stubWindow();
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = create(
        <MessageBubble
          language="en"
          message={{
            id: 'user-1',
            role: 'user',
            content: 'Open @file:src/main.ts please',
            timestamp: '2026-08-18T00:00:00.000Z',
          }}
        />
      );
    });
    expect(
      renderer!.root
        .findAllByProps({ 'data-ref-kind': 'file' })
        .some((node) => typeof node.props.onPointerEnter === 'function')
    ).toBe(true);
    expect(textOf(renderer!.root)).toContain('Open ');
    expect(textOf(renderer!.root)).toContain(' please');
    act(() => renderer?.unmount());
  });

  it('keeps markdown special characters literal in user bubbles while chipping directives', () => {
    stubWindow();
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = create(
        <MessageBubble
          language="en"
          message={{
            id: 'user-md',
            role: 'user',
            content: '**bold** and # heading plus @url:https://example.com/page',
            timestamp: '2026-08-18T00:00:00.000Z',
          }}
        />
      );
    });
    const text = textOf(renderer!.root);
    expect(text).toContain('**bold**');
    expect(text).toContain('# heading');
    expect(text).toContain('@url:https://example.com/page');
    expect(renderer!.root.findAllByType('strong')).toHaveLength(0);
    expect(renderer!.root.findAllByType('h1')).toHaveLength(0);
    expect(
      renderer!.root
        .findAllByProps({ 'data-ref-kind': 'url' })
        .some((node) => typeof node.props.onPointerEnter === 'function')
    ).toBe(true);
    act(() => renderer?.unmount());
  });

  it('does not chip a directive token embedded inside a larger token', () => {
    stubWindow();
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = create(
        <MessageBubble
          language="en"
          message={{
            id: 'user-boundary',
            role: 'user',
            content: 'mail me at myemail@file:data or use @file:src/main.ts',
            timestamp: '2026-08-18T00:00:00.000Z',
          }}
        />
      );
    });
    expect(textOf(renderer!.root)).toContain('myemail@file:data');
    const fileChips = renderer!.root.findAllByProps({ 'data-ref-kind': 'file' });
    expect(fileChips).toHaveLength(1);
    expect(fileChips[0].props['data-ref-id']).toBe('src/main.ts');
    act(() => renderer?.unmount());
  });

  it('chips single- and double-quoted directive values with quotes preserved in display', () => {
    stubWindow();
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = create(
        <MessageBubble
          language="en"
          message={{
            id: 'user-quoted',
            role: 'user',
            content: 'See @file:"my file.txt" and @url:\'https://example.com/a b\'',
            timestamp: '2026-08-18T00:00:00.000Z',
          }}
        />
      );
    });
    const fileChip = renderer!.root.find(
      (node) =>
        typeof node.props?.onPointerEnter === 'function' && node.props['data-ref-kind'] === 'file'
    );
    expect(fileChip.props['data-ref-id']).toBe('my file.txt');
    const urlChip = renderer!.root.find(
      (node) =>
        typeof node.props?.onPointerEnter === 'function' && node.props['data-ref-kind'] === 'url'
    );
    expect(urlChip.props['data-ref-id']).toBe('https://example.com/a b');
    expect(textOf(renderer!.root)).toContain('@file:"my file.txt"');
    expect(textOf(renderer!.root)).toContain("@url:'https://example.com/a b'");
    act(() => renderer?.unmount());
  });

  it('keeps unknown directive kinds literal with no chip in user bubbles', () => {
    stubWindow();
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = create(
        <MessageBubble
          language="en"
          message={{
            id: 'user-tool',
            role: 'user',
            content: 'A tool ref stays prose: @tool:whatever',
            timestamp: '2026-08-18T00:00:00.000Z',
          }}
        />
      );
    });
    expect(renderer!.root.findAllByProps({ 'data-ref-kind': 'tool' })).toHaveLength(0);
    expect(textOf(renderer!.root)).toContain('@tool:whatever');
    act(() => renderer?.unmount());
  });
});

describe('directive actions', () => {
  it('opens a safe http url through the external bridge when available', () => {
    const openExternalUrl = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('window', { electronAPI: { openExternalUrl } });

    directiveActionsFor({}, 'en').url.run('https://example.com/page');
    expect(openExternalUrl).toHaveBeenCalledWith('https://example.com/page');
  });

  it('falls back to window.open and fails closed for unsafe urls', () => {
    const open = vi.fn();
    vi.stubGlobal('window', { open });

    directiveActionsFor({}, 'en').url.run('https://example.com');
    expect(open).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener,noreferrer');

    directiveActionsFor({}, 'en').url.run('javascript:alert(1)');
    directiveActionsFor({}, 'en').url.run('file:///etc/passwd');
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('routes file and folder actions through the existing open callback', () => {
    const onOpenFile = vi.fn();
    const actions = directiveActionsFor({ onOpenFile }, 'en');
    actions.file.run('src/main.ts');
    actions.folder.run('src');
    expect(onOpenFile).toHaveBeenNthCalledWith(1, 'src/main.ts');
    expect(onOpenFile).toHaveBeenNthCalledWith(2, 'src');
  });

  it('routes session actions through the existing session navigator', () => {
    const onOpenSession = vi.fn();
    directiveActionsFor({ onOpenSession }, 'zh').session.run('profile/abc');
    expect(onOpenSession).toHaveBeenCalledWith('profile/abc');
  });
});

describe('directive hover pill', () => {
  it('shows a pill for an actionable chip and runs its action', () => {
    stubWindow();
    const onOpenSession = vi.fn();
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = create(
        <MarkdownRenderer
          content={'Open @session:`profile/abc` now'}
          language="zh"
          onOpenSession={onOpenSession}
        />
      );
    });

    const chip = renderer!.root.find(
      (node) =>
        typeof node.props?.onPointerEnter === 'function' &&
        node.props['data-ref-kind'] === 'session'
    );
    act(() => {
      chip.props.onPointerEnter({
        currentTarget: {
          getBoundingClientRect: () => ({ left: 120, top: 40 }),
        },
      });
    });

    const pill = renderer!.root.findByProps({ 'data-slot': 'directive-action-pill' });
    expect(
      renderer!.root.findAllByProps({ 'data-ref-id': 'profile/abc' }).length
    ).toBeGreaterThanOrEqual(1);
    expect(textOf(pill)).toContain('打开会话');

    act(() => {
      pill.findByType('button').props.onClick();
    });
    expect(onOpenSession).toHaveBeenCalledWith('profile/abc');

    act(() => renderer?.unmount());
  });

  it('does not render a pill for a chip kind without an action', () => {
    stubWindow();
    const onOpenFile = vi.fn();
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = create(
        <DirectiveChip
          kind="tool"
          value="whatever"
          display="@tool:whatever"
          onHoverChange={(hovered) => {
            if (hovered) onOpenFile('should-not-be-called');
          }}
        />
      );
    });
    const chip = renderer!.root.findByProps({ 'data-ref-kind': 'tool' });
    act(() => {
      chip.props.onPointerEnter({
        currentTarget: {
          getBoundingClientRect: () => ({ left: 0, top: 0 }),
        },
      });
    });
    expect(renderer!.root.findAllByProps({ 'data-slot': 'directive-action-pill' })).toHaveLength(0);
    act(() => renderer?.unmount());
  });

  it('runs the anchored action when the pill is clicked', () => {
    const run = vi.fn();
    const anchor: DirectivePillAnchor = {
      action: { icon: () => null, label: () => 'Open', run },
      kind: 'url',
      value: 'https://example.com',
      left: 10,
      top: 20,
    };
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = create(
        <DirectiveChipActions
          anchor={anchor}
          locale="en"
          onMouseEnter={() => undefined}
          onMouseLeave={() => undefined}
          onRun={(next) => next.action.run(next.value)}
        />
      );
    });
    act(() => {
      renderer!.root
        .findByProps({ 'data-slot': 'directive-action-pill' })
        .findByType('button')
        .props.onClick();
    });
    expect(run).toHaveBeenCalledWith('https://example.com');
    act(() => renderer?.unmount());
  });
});
