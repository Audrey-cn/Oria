// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderOriaCoreConversationSurface } from '../../src/modules/oria-shell/components/renderOriaCoreConversationSurface';
import {
  projectOriaCoreHistory,
  projectOriaCoreProductMessages,
} from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import type { ChatMessage } from '../../src/entities/session';

// Keep the actual conversation, message rows, Markdown and Quick Look. The
// composer is unrelated to file navigation and has its own native integrations.
vi.mock('../../src/widgets/composer', () => ({ InputArea: () => null }));
vi.mock('../../src/features/usage-tracking', () => ({ UsageWelcomeDashboard: () => null }));

HTMLElement.prototype.scrollTo ??= () => undefined;

function renderConversation(
  content: string,
  workspaceRoot?: string,
  role: 'assistant' | 'user' = 'assistant',
  messages?: ChatMessage[]
) {
  const openPreview = vi.fn(async () => undefined);
  const navigateWorkspace = vi.fn();
  const reportError = vi.fn();
  const editAndRegenerate = vi.fn(async () => true);
  const options = {
    isMac: true,
    activeSession: { id: 'workbench-files', messages: [], workspaceRoot },
    settings: { language: 'en', runMode: 'auto' },
    composerHeight: 100,
    progressContentInset: 0,
    projection: {
      status: { state: 'ready' },
      activeSessionId: 'workbench-files',
      activeTurnStatus: 'idle',
      streamingText: '',
      subagentActivity: { groups: [], open: [] },
    },
    chat: { error: null, reportError, editAndRegenerate },
    activityMessages: messages ?? [{ id: 'answer', role, content, timestamp: new Date(1) }],
    activity: {},
    desktop: { workspaceAvailable: Boolean(workspaceRoot), openPreview },
    revealSessionWorkspace: vi.fn(),
    openOriaCoreWorkspaceTarget: navigateWorkspace,
    activeApprovals: [],
    recoveredApprovals: [],
    newConversationStartUncertainty: null,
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
    planSteps: [],
  } as unknown as Parameters<typeof renderOriaCoreConversationSurface>[0];
  const view = render(renderOriaCoreConversationSurface(options));
  return { ...view, openPreview, navigateWorkspace, reportError, editAndRegenerate };
}

beforeEach(() => {
  vi.stubGlobal('electronAPI', {
    oriaCore: { resolvePreviewTarget: vi.fn(async () => null) },
    filesystem: {
      readFile: vi.fn(async () => ({ success: false })),
      readFileDataUrl: vi.fn(async () => ({
        ok: true,
        dataUrl: 'data:text/plain;base64,PGgxPlNjcmF0Y2ggcHJldmlldzwvaDE+',
      })),
    },
    openFilePath: vi.fn(async () => ({ ok: true })),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Workbench inline file navigation', () => {
  it('keeps the latest plain answer and its actions visible after an earlier historical process turn', async () => {
    const history = projectOriaCoreHistory(
      [
        { role: 'user', content: 'Read file', rowId: 1 },
        { role: 'assistant', content: 'Inspecting', reasoning: 'Check contents', rowId: 2 },
        { role: 'tool', tool_call_id: 'read', toolName: 'read_file', content: 'contents' },
        { role: 'assistant', content: 'Earlier result', rowId: 4 },
        { role: 'user', content: 'Say hello', rowId: 5 },
        { role: 'assistant', content: 'Final plain answer', rowId: 6 },
      ],
      'workbench-files'
    );
    renderConversation(
      '',
      undefined,
      'assistant',
      projectOriaCoreProductMessages(history.messages, new Date(0))
    );
    const final = await screen.findByText('Final plain answer', {}, { timeout: 5000 });
    const actions = within(final.closest('article')!);
    expect(actions.getByRole('button', { name: 'Copy' })).toBeTruthy();
    expect(actions.queryByRole('button', { name: 'Retry' })).toBeNull();
  });
  it('wires the user inline editor through the Workbench surface to native edit and resend', async () => {
    const { editAndRegenerate } = renderConversation(
      'Original question\n\n<system-reminder>internal</system-reminder>',
      undefined,
      'user'
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const editor = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(editor.value).toBe('Original question');
    fireEvent.change(editor, { target: { value: 'Edited question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Resend' }));
    await waitFor(() =>
      expect(editAndRegenerate).toHaveBeenCalledWith('answer', 'Edited question')
    );
  });
  it.each([
    ['/tmp/scratch.html', undefined],
    ['/repo/app-other/scratch.md', '/repo/app'],
    ['../scratch.md', '/repo/app'],
    ['\\\\server\\share\\scratch.md', '/repo/app'],
  ])('routes scratch files into the right workspace panel (%s)', async (path, root) => {
    const { navigateWorkspace } = renderConversation(`Created \`${path}\`.`, root);
    fireEvent.click(await screen.findByRole('button', { name: path }));
    expect(navigateWorkspace).toHaveBeenCalledWith({
      view: 'file',
      source: 'manual',
      artifact: { type: 'file', path },
    });
    expect(screen.queryByRole('dialog', { name: 'Quick Look' })).toBeNull();
  });

  it('preserves HTTP preview navigation with a bound project', async () => {
    const { navigateWorkspace } = renderConversation(
      'Visit [the preview](https://example.test/prototype.html).',
      '/repo/app'
    );
    fireEvent.click(await screen.findByRole('link', { name: 'the preview' }));
    expect(navigateWorkspace).toHaveBeenCalledWith({
      view: 'preview',
      previewUrl: 'https://example.test/prototype.html',
      placement: 'right',
      source: 'manual',
    });
    expect(screen.queryByRole('dialog', { name: 'Quick Look' })).toBeNull();
  });

  it.each(['src/demo.ts', '/repo/app/src/demo.ts', '/repo/app/./src/demo.ts'])(
    'preserves workspace rail navigation for an in-project file (%s)',
    async (path) => {
      const { navigateWorkspace } = renderConversation(`Updated \`${path}\`.`, '/repo/app');
      fireEvent.click(await screen.findByRole('button', { name: path }));
      expect(navigateWorkspace).toHaveBeenCalledWith({
        view: 'file',
        source: 'manual',
        artifact: { type: 'file', path },
      });
      expect(screen.queryByRole('dialog', { name: 'Quick Look' })).toBeNull();
    }
  );

  it.each([
    ['md', 'markdown'],
    ['ts', 'code'],
    ['png', 'image'],
    ['svg', 'image'],
    ['pdf', 'pdf'],
  ])('opens a built-in preview for projectless %s files', async (extension) => {
    const path = `/tmp/scratch.${extension}`;
    const { navigateWorkspace } = renderConversation(`Created \`${path}\`.`);
    fireEvent.click(await screen.findByRole('button', { name: path }));
    expect(navigateWorkspace).toHaveBeenCalledWith({
      view: 'file',
      source: 'manual',
      artifact: { type: 'file', path },
    });
    expect(screen.queryByRole('dialog', { name: 'Quick Look' })).toBeNull();
  });

  it('opens an unsupported inline file with the default app using its session', async () => {
    const { navigateWorkspace } = renderConversation('Created `/tmp/report.docx`.');
    fireEvent.click(await screen.findByRole('button', { name: '/tmp/report.docx' }));
    await waitFor(() =>
      expect(window.electronAPI.openFilePath).toHaveBeenCalledWith(
        '/tmp/report.docx',
        'workbench-files'
      )
    );
    expect(navigateWorkspace).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Quick Look' })).toBeNull();
  });

  it('reports a refused default-app open instead of dropping the click', async () => {
    vi.mocked(window.electronAPI.openFilePath).mockResolvedValue({
      ok: false,
      code: 'missing',
      error: 'missing',
    });
    const { reportError } = renderConversation('Created `/tmp/report.docx`.');
    fireEvent.click(await screen.findByRole('button', { name: '/tmp/report.docx' }));
    await waitFor(() => expect(reportError).toHaveBeenCalledWith('File is missing or was moved.'));
  });

  it('opens unsupported in-workspace files with the default app too', async () => {
    const { navigateWorkspace } = renderConversation('Created `./report.docx`.', '/repo/app');
    fireEvent.click(await screen.findByRole('button', { name: './report.docx' }));
    await waitFor(() =>
      expect(window.electronAPI.openFilePath).toHaveBeenCalledWith(
        '/repo/app/report.docx',
        'workbench-files'
      )
    );
    expect(navigateWorkspace).not.toHaveBeenCalled();
  });

  it('reports thrown default-app launch failures', async () => {
    vi.mocked(window.electronAPI.openFilePath).mockRejectedValue(
      new Error('Cannot launch application')
    );
    const { reportError } = renderConversation('Created `/tmp/report.docx`.');
    fireEvent.click(await screen.findByRole('button', { name: '/tmp/report.docx' }));
    await waitFor(() => expect(reportError).toHaveBeenCalledWith('Cannot launch application'));
  });
});
