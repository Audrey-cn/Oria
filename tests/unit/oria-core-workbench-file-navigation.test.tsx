import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { loadMessageList } from '../../src/modules/chat-shell';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderOriaCoreConversationSurface } from '../../src/modules/oria-shell/components/renderOriaCoreConversationSurface';
import { FilePreview } from '../../src/modules/oria-shell/components/FilePreview';
import { OriaCoreDesktopWorkspace } from '../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace';
import { useOriaCoreDesktopSurface } from '../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface';
import { parseWorkspaceFileLink } from '../../src/modules/chat-shell/model/workspaceFileLink';

vi.mock('../../src/widgets/composer', () => ({ InputArea: () => null }));
vi.mock('../../src/features/usage-tracking', () => ({ UsageWelcomeDashboard: () => null }));

const fileTarget = {
  kind: 'file' as const,
  source: 'src/code.ts#L10-L20',
  label: 'code.ts',
  path: '/repo/New-cc/src/code.ts',
  previewKind: 'text' as const,
  language: 'typescript',
  content: Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join('\n'),
  byteSize: 200,
  truncated: false,
};
const scrollIntoView = vi.fn();
const writeText = vi.fn(async () => undefined);

function conversation(content: string, compactFilePreview = false) {
  const navigateWorkspace = vi.fn();
  const openPreview = vi.fn();
  const setIsRightPanelOpen = vi.fn();
  const options = {
    activeSession: { id: 's', workspaceRoot: '/repo/New-cc', messages: [] },
    settings: { language: 'en', runMode: 'auto' },
    composerHeight: 100,
    compactFilePreview,
    progressContentInset: 0,
    projection: {
      status: { state: 'ready' },
      activeSessionId: 's',
      activeTurnStatus: 'idle',
      streamingText: '',
      subagentActivity: { groups: [], open: [] },
    },
    chat: { error: null, reportError: vi.fn() },
    activityMessages: [{ id: 'a', role: 'assistant', content, timestamp: new Date(0) }],
    activity: {},
    desktop: { workspaceAvailable: true, openPreview },
    revealSessionWorkspace: () => setIsRightPanelOpen(true),
    openOriaCoreWorkspaceTarget: navigateWorkspace,
    activeApprovals: [],
    recoveredApprovals: [],
    permissionMode: {},
    activeNewConversationDraft: null,
    composerText: '',
    composerIdentityProjection: {},
    profileContextChips: [],
    handoffAttachmentContextChips: [],
    browserEvidenceChips: [],
    composerCatalog: { slashCommands: [] },
    goalController: { snapshot: null },
    turnQueue: {},
  } as unknown as Parameters<typeof renderOriaCoreConversationSurface>[0];
  render(renderOriaCoreConversationSurface(options));
  return { navigateWorkspace, openPreview, setIsRightPanelOpen };
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('electronAPI', {
    oriaCore: {
      resolvePreviewTarget: vi.fn(async () => fileTarget),
      activateWorkspace: vi.fn(async () => ({ ok: true, cwd: '/repo/New-cc' })),
      onEvent: vi.fn(() => () => undefined),
      readWorkspaceChanges: vi.fn(async () => ({ changedFiles: [] })),
    },
    openFilePath: vi.fn(async () => ({ ok: true })),
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: scrollIntoView,
  });
  HTMLElement.prototype.scrollTo ??= () => undefined;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  scrollIntoView.mockClear();
  writeText.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Workbench file jumps', () => {
  // Match desktop warmup so loading the lazy module does not consume the UI assertion deadline.
  beforeAll(async () => {
    await loadMessageList();
  });

  it('opens the file in Quick Look when the right panel cannot fit and restores focus on close', async () => {
    const { navigateWorkspace, setIsRightPanelOpen } = conversation('[Report](notes.md)', true);
    const link = await screen.findByRole('button', { name: 'Report', exact: true });
    link.focus();
    fireEvent.click(link);
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('notes.md');
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(navigateWorkspace).not.toHaveBeenCalled();
    expect(setIsRightPanelOpen).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(link);
  });

  it.each([
    'ts',
    'tsx',
    'js',
    'jsx',
    'mjs',
    'cjs',
    'py',
    'json',
    'css',
    'scss',
    'html',
    'md',
    'yml',
    'yaml',
    'toml',
    'sh',
    'zsh',
    'rs',
    'go',
    'java',
    'kt',
    'swift',
    'c',
    'cpp',
    'h',
    'sql',
    'env',
    'txt',
    'vue',
    'xml',
  ])(
    'routes a .%s Markdown link to the workspace and reveals the right panel',
    async (extension) => {
      const path = `src/code.${extension}#L10-L20`;
      const { navigateWorkspace, setIsRightPanelOpen } = conversation(`[Open source](${path})`);
      fireEvent.click(await screen.findByRole('button', { name: 'Open source' }));
      expect(navigateWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ view: 'file', artifact: { type: 'file', path } })
      );
      expect(setIsRightPanelOpen).toHaveBeenCalledWith(true);
      expect(window.electronAPI.openFilePath).not.toHaveBeenCalled();
    }
  );

  it('preserves file:// line fragments and percent-decoded paths', async () => {
    const path = '/repo/New-cc/src/my code.swift#L12';
    const { navigateWorkspace, setIsRightPanelOpen } = conversation(
      '[Source](file:///repo/New-cc/src/my%20code.swift#L12)'
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Source', exact: true }));
    expect(navigateWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ artifact: { type: 'file', path } })
    );
    expect(setIsRightPanelOpen).toHaveBeenCalledWith(true);
  });

  it('routes an inline code reference with a line range without invoking the OS', async () => {
    const path = 'src/code.rs#L10-L20';
    const { navigateWorkspace } = conversation(`Updated \`${path}\`.`);
    const chip = await screen.findByRole('button', { name: path });
    expect(chip.textContent).toBe('code.rs#L10-L20');
    expect(chip.title).toBe(path);
    fireEvent.click(chip);
    expect(navigateWorkspace).toHaveBeenCalledExactlyOnceWith({
      view: 'file',
      source: 'manual',
      artifact: { type: 'file', path },
    });
    expect(window.electronAPI.openFilePath).not.toHaveBeenCalled();
  });

  it.each([
    ['src/code.ts#L10-L20', 'src/code.ts#L10-L20'],
    ['file:///repo/New-cc/src/code.ts#L10-L20', '/repo/New-cc/src/code.ts#L10-L20'],
  ])('retains locations in a plain prose file reference (%s)', async (reference, path) => {
    const { navigateWorkspace } = conversation(`See ${reference}.`);
    const chip = await screen.findByRole('button', { name: path });
    expect(chip.textContent).toBe('code.ts#L10-L20');
    expect(chip.title).toBe(path);
    fireEvent.click(chip);
    expect(navigateWorkspace).toHaveBeenCalledExactlyOnceWith({
      view: 'file',
      source: 'manual',
      artifact: { type: 'file', path },
    });
  });

  it.each(['project', 'projectless'] as const)(
    'strips the source range from %s IPC reads and keeps it on the resolved preview',
    async (kind) => {
      const reveal = vi.fn();
      const input = {
        activeSessionId: 's',
        ownedSessionIds: ['s'],
        workspaceKindBySessionId: { s: kind },
        activeCwd: '/repo/New-cc',
        onMessageReaction: vi.fn(),
        onRevealSidebar: vi.fn(),
        onRevealChat: vi.fn(),
        onRevealWorkspace: reveal,
      };
      const { result } = renderHook(() => useOriaCoreDesktopSurface(input));
      expect(result.current.workspaceAvailable).toBe(true);
      await act(async () => {
        await result.current.openPreview('file:///repo/New-cc/src/code.ts#L10-L20');
      });
      expect(window.electronAPI.oriaCore.resolvePreviewTarget).toHaveBeenCalledWith({
        sessionId: 's',
        target: '/repo/New-cc/src/code.ts',
      });
      expect(result.current.state.previewTabs[0]?.target).toMatchObject({
        source: 'file:///repo/New-cc/src/code.ts#L10-L20',
      });
      expect(reveal).toHaveBeenCalledWith('preview');
    }
  );

  it('opens a projectless session file without a project cwd or workspace binding', async () => {
    const reveal = vi.fn();
    const { result, rerender } = renderHook(
      ({ activeSessionId }: { activeSessionId: string | null }) =>
        useOriaCoreDesktopSurface({
          activeSessionId,
          ownedSessionIds: ['s'],
          workspaceKindBySessionId: { s: 'projectless' },
          activeCwd: null,
          onMessageReaction: vi.fn(),
          onRevealSidebar: vi.fn(),
          onRevealChat: vi.fn(),
          onRevealWorkspace: reveal,
        }),
      { initialProps: { activeSessionId: 's' as string | null } }
    );
    expect(result.current.workspaceAvailable).toBe(true);
    await act(async () => {
      await result.current.openPreview('./report.md');
    });
    expect(result.current.state.previewTabs[0]?.target).toMatchObject({ kind: 'file' });
    expect(reveal).toHaveBeenCalledWith('preview');
    expect(window.electronAPI.oriaCore.activateWorkspace).not.toHaveBeenCalled();
    rerender({ activeSessionId: null });
    expect(result.current.workspaceAvailable).toBe(false);
  });

  it('reads path-backed proposals from disk and previews inline proposals without IPC', async () => {
    const reveal = vi.fn();
    const { result } = renderHook(() =>
      useOriaCoreDesktopSurface({
        activeSessionId: 's',
        ownedSessionIds: ['s'],
        workspaceKindBySessionId: { s: 'project' },
        activeCwd: '/repo/New-cc',
        onMessageReaction: vi.fn(),
        onRevealSidebar: vi.fn(),
        onRevealChat: vi.fn(),
        onRevealWorkspace: reveal,
      })
    );
    await act(async () => {
      await result.current.openProposalPreview({
        title: 'Plan',
        artifactPath: '/repo/New-cc/plan.md',
      });
    });
    expect(window.electronAPI.oriaCore.resolvePreviewTarget).toHaveBeenCalledWith({
      sessionId: 's',
      target: '/repo/New-cc/plan.md',
    });
    expect(result.current.state.previewTabs[0].target).toMatchObject({
      content: fileTarget.content,
    });
    vi.mocked(window.electronAPI.oriaCore.resolvePreviewTarget).mockClear();
    await act(async () => {
      await result.current.openProposalPreview({ title: 'Inline', content: '# Full plan' });
    });
    expect(window.electronAPI.oriaCore.resolvePreviewTarget).not.toHaveBeenCalled();
    expect(result.current.state.previewTabs.at(-1)?.target).toMatchObject({
      virtual: true,
      content: '# Full plan',
    });
    expect(reveal).toHaveBeenCalledWith('preview');
  });

  it('previews skill content already authorized by the skill bridge without a workspace read', async () => {
    const { result } = renderHook(() =>
      useOriaCoreDesktopSurface({
        activeSessionId: 's',
        ownedSessionIds: ['s'],
        workspaceKindBySessionId: { s: 'project' },
        activeCwd: '/repo/New-cc',
        onMessageReaction: vi.fn(),
        onRevealSidebar: vi.fn(),
        onRevealChat: vi.fn(),
        onRevealWorkspace: vi.fn(),
      })
    );
    await act(async () => {
      result.current.openSkillPreview({
        name: 'review-code',
        path: '/home/agent/.hermes/skills/review-code/SKILL.md',
        content: '# Review code',
      });
    });
    expect(window.electronAPI.oriaCore.resolvePreviewTarget).not.toHaveBeenCalled();
    expect(result.current.state.previewTabs.at(-1)?.target).toMatchObject({
      virtual: true,
      path: '/home/agent/.hermes/skills/review-code/SKILL.md',
      content: '# Review code',
    });
    expect(result.current.state.activeView).toBe('preview');
  });

  it.each([
    ['proposal', 'resolve'],
    ['proposal', 'reject'],
    ['skill', 'resolve'],
    ['skill', 'reject'],
  ] as const)(
    'keeps a newer virtual %s selected when an older disk read finishes with %s',
    async (kind, outcome) => {
      let resolve!: (target: typeof fileTarget) => void;
      let reject!: (error: Error) => void;
      vi.mocked(window.electronAPI.oriaCore.resolvePreviewTarget).mockImplementationOnce(
        () =>
          new Promise((ok, fail) => {
            resolve = ok;
            reject = fail;
          })
      );
      const { result } = renderHook(() =>
        useOriaCoreDesktopSurface({
          activeSessionId: 's',
          ownedSessionIds: ['s'],
          workspaceKindBySessionId: { s: 'project' },
          activeCwd: '/repo/New-cc',
          onMessageReaction: vi.fn(),
          onRevealSidebar: vi.fn(),
          onRevealChat: vi.fn(),
          onRevealWorkspace: vi.fn(),
        })
      );
      let older!: Promise<void>;
      act(() => {
        older = result.current.openPreview('/repo/New-cc/old.md');
      });
      act(() => {
        if (kind === 'proposal')
          result.current.openProposalPreview({ title: 'New document', content: '# New document' });
        else
          result.current.openSkillPreview({
            name: 'new',
            path: '/skills/new/SKILL.md',
            content: '# New document',
          });
      });
      await act(async () => {
        if (outcome === 'resolve') resolve(fileTarget);
        else reject(new Error('Old read failed'));
        await older;
      });
      const selected = result.current.state.previewTabs.find(
        (tab) => tab.id === result.current.state.activePreviewId
      );
      expect(selected?.target).toMatchObject({ content: '# New document', virtual: true });
      expect(result.current.surfaceError).toBeNull();
    }
  );

  it('shows breadcrumbs, copies the clean path, highlights and scrolls to the requested lines', async () => {
    const { container, rerender } = render(
      <FilePreview target={fileTarget} language="en" workspaceRoot="/repo/New-cc" />
    );
    const crumbs = screen.getByRole('navigation', { name: 'File path' });
    expect(crumbs.textContent).toBe('New-ccsrccode.ts');
    expect(container.querySelectorAll('[data-line-number]')).toHaveLength(30);
    expect(
      [...container.querySelectorAll('[data-line-highlighted]')].map((row) =>
        Number(row.getAttribute('data-line-number'))
      )
    ).toEqual(Array.from({ length: 11 }, (_, i) => i + 10));
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
    expect(scrollIntoView.mock.contexts[0]).toBe(
      container.querySelector('[data-line-number="10"]')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy path' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(fileTarget.path));
    rerender(<FilePreview target={{ ...fileTarget, source: 'src/code.ts#L3' }} language="en" />);
    expect(container.querySelectorAll('[data-line-highlighted]')).toHaveLength(1);
    expect(
      container.querySelector('[data-line-highlighted]')?.getAttribute('data-line-number')
    ).toBe('3');
  });

  it.each([true, false])(
    'renders a file preview inside its tab with workspace available=%s',
    async (workspaceAvailable) => {
      const id = `file:${fileTarget.path}`;
      const noop = () => undefined;
      const { container } = render(
        <OriaCoreDesktopWorkspace
          sessionId="s"
          workspaceAvailable={workspaceAvailable}
          workspaceReady={workspaceAvailable}
          cwd={workspaceAvailable ? '/repo/New-cc' : null}
          language="en"
          width={500}
          minWidth={300}
          maxWidth={800}
          closeThreshold={100}
          isFullWidth={false}
          state={{
            activeView: 'preview',
            previewTabs: [{ id, target: fileTarget, label: 'code.ts' }],
            activePreviewId: id,
            agentTerminals: [],
            activeTerminalId: null,
          }}
          tabs={[
            {
              id,
              kind: 'preview',
              title: 'code.ts',
              closable: true,
              pinned: false,
              source: 'manual',
              createdAt: 0,
              updatedAt: 0,
            },
          ]}
          activeTabId={id}
          stripPlacement="header"
          onWidthChange={noop}
          onRequestClose={noop}
          onActivateTab={noop}
          onCloseTab={noop}
          onSelectTerminal={noop}
          onCloseTerminal={noop}
          onOpenPreview={async () => undefined}
        />
      );
      await waitFor(() =>
        expect(container.querySelector('[data-oria-core-file-preview]')).toBeTruthy()
      );
      expect(container.querySelector('[data-oria-core-browser-tab]')).toBeNull();
    }
  );

  it('renders projectless Markdown and keeps its source available', async () => {
    render(
      <FilePreview
        language="en"
        sessionId="s"
        workspaceAvailable
        target={{
          ...fileTarget,
          path: '/session/work/report.md',
          source: './report.md',
          language: 'markdown',
          content: '# Session report\n\n**Ready**',
        }}
      />
    );
    expect(await screen.findByRole('heading', { name: 'Session report' })).toBeTruthy();
    expect(screen.getByText('Ready').tagName).toBe('STRONG');
    fireEvent.click(screen.getByRole('button', { name: 'Source' }));
    expect(screen.queryByRole('heading', { name: 'Session report' })).toBeNull();
    expect(document.querySelector('[data-oria-core-file-source]')?.textContent).toContain(
      '# Session report'
    );
  });

  it('opens projectless PDFs with the session-scoped built-in viewer', async () => {
    const readFileDataUrl = vi.fn(async () => ({
      ok: false,
      code: 'outside-workspace',
      error: 'refused',
    }));
    Object.assign(window.electronAPI, { filesystem: { readFileDataUrl } });
    const { container } = render(
      <FilePreview
        language="en"
        sessionId="s"
        workspaceAvailable
        target={{
          ...fileTarget,
          path: '/session/work/report.pdf',
          source: './report.pdf',
          previewKind: 'binary',
          language: 'text',
          content: '',
        }}
      />
    );
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('PDF preview failed: PDF read refused or oversize.');
    expect(container.querySelector('[data-pdf-preview]')).toBeTruthy();
    expect(readFileDataUrl).toHaveBeenCalledExactlyOnceWith('/session/work/report.pdf', 's');
    expect(container.querySelector('[data-pdf-preview-canvas]')).toBeTruthy();
  });

  it('keeps links and preview cards in rendered Markdown on the workspace opening path', async () => {
    const open = vi.fn();
    render(
      <FilePreview
        language="en"
        sessionId="markdown-navigation"
        onOpenPreview={open}
        target={{
          ...fileTarget,
          path: '/session/work/report.md',
          source: './report.md',
          language: 'markdown',
          content:
            '[Related](./other.md)\n\n::preview{file="./dashboard.html"}\n\n[Website](https://example.test)',
        }}
      />
    );
    await act(async () => {});
    const related = screen.getByRole('button', { name: 'Related' });
    expect(related.tagName).toBe('BUTTON');
    expect((related as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(related);
    expect(open).toHaveBeenLastCalledWith('/session/work/other.md');
    fireEvent.click(screen.getByRole('button', { name: /Preview dashboard.html/ }));
    expect(open).toHaveBeenLastCalledWith('/session/work/dashboard.html');
    fireEvent.click(screen.getByRole('link', { name: 'Website' }));
    expect(open).toHaveBeenLastCalledWith('https://example.test');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each(['src/a.ts#L0', 'src/a.ts#L20-L10', 'src/a.ts#L999999999999999999'])(
    'ignores an invalid source range (%s)',
    (path) => {
      expect(parseWorkspaceFileLink(path).lineStart).toBeUndefined();
    }
  );
});
