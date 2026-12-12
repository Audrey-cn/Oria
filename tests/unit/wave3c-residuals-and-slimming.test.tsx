import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/widgets/terminal', () => ({ readActiveTerminal: vi.fn() }));
vi.mock('../../src/modules/chat-shell', () => ({
  parseWorkspaceFileLink: (path: string) => ({ path }),
}));

import { useOriaCoreDesktopSurface } from '../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface';
import type { OriaCoreHostEventView } from '../../src/modules/oria-shell/model/types';
import { PdfPreview } from '../../src/shared/ui/PdfPreview';

let onOriaCoreEvent: (event: OriaCoreHostEventView) => void;
const revealWorkspace = vi.fn();

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  Object.assign(window, {
    electronAPI: {
      oriaCore: {
        onEvent: vi.fn((listener) => {
          onOriaCoreEvent = listener;
          return vi.fn();
        }),
        resolvePreviewTarget: vi.fn(async ({ target }: { target: string }) => ({
          kind: 'url',
          source: target,
          label: target,
          url: new URL(target).href,
        })),
      },
      browserView: { close: vi.fn(async () => ({ ok: true })) },
    },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mountDesktop() {
  return renderHook(() =>
    useOriaCoreDesktopSurface({
      activeSessionId: 'session',
      ownedSessionIds: ['session', 'background'],
      workspaceKindBySessionId: { session: 'projectless', background: 'projectless' },
      activeCwd: null,
      onMessageReaction: vi.fn(),
      onRevealSidebar: vi.fn(),
      onRevealChat: vi.fn(),
      onRevealWorkspace: revealWorkspace,
    })
  );
}

async function browserEvent(type: string, payload: Record<string, unknown>) {
  await act(async () => {
    onOriaCoreEvent({ type, session_id: 'session', payload } as OriaCoreHostEventView);
  });
}

describe('Wave 3C browser preview identity', () => {
  it('auto-opens exactly one focused tab and payload before a browser exists', async () => {
    const { result } = mountDesktop();
    await browserEvent('tool.start', {
      name: 'browser_exec',
      args: { code: 'goto_url("https://example.com/first")' },
    });
    expect(result.current.tabs).toHaveLength(1);
    expect(result.current.state.previewTabs).toHaveLength(1);
    const id = result.current.tabs[0].id;
    expect(result.current.activeTabId).toBe(id);
    expect(result.current.state.activePreviewId).toBe(id);
    expect(revealWorkspace).toHaveBeenCalledWith('preview');

    await browserEvent('browser.progress', { url: 'https://example.com/redirected' });
    expect(result.current.tabs).toHaveLength(1);
    expect(result.current.state.previewTabs).toHaveLength(1);
    expect(result.current.activeTabId).toBe(id);
    expect(result.current.state.previewTabs[0].id).toBe(id);
    expect(result.current.previewUrl).toBe('https://example.com/redirected');
  });

  it('handles browser.progress as the very first event and closes both tab and payload', async () => {
    const { result } = mountDesktop();
    await browserEvent('browser.progress', { url: 'https://example.com/' });
    expect(result.current.tabs).toHaveLength(1);
    expect(result.current.state.previewTabs).toHaveLength(1);
    act(() => result.current.closeTab(result.current.activeTabId!));
    expect(result.current.tabs).toHaveLength(0);
    expect(result.current.state.previewTabs).toHaveLength(0);
  });

  it('navigates an existing empty browser without replacing its identity', async () => {
    const { result } = mountDesktop();
    act(() => result.current.ensurePreviewTab());
    const id = result.current.activeTabId;
    await browserEvent('browser.progress', { url: 'https://example.com/' });
    expect(result.current.tabs).toHaveLength(1);
    expect(result.current.state.previewTabs).toHaveLength(1);
    expect(result.current.activeTabId).toBe(id);
    expect(result.current.state.activePreviewId).toBe(id);
  });
});

const translationMocks = vi.hoisted(() => ({
  native: vi.fn(),
  settings: vi.fn(),
  runtimeConfig: vi.fn(),
  completion: vi.fn(),
}));
vi.mock('../../electron/modules/oria-engine/skill-description-runtime', () => ({
  translateSkillDescriptionsWithOriaCoreModel: translationMocks.native,
}));
vi.mock('../../electron/modules/model-settings', () => ({
  modelSettingsService: {
    get: translationMocks.settings,
    getRuntimeConfig: translationMocks.runtimeConfig,
  },
}));
vi.mock('../../electron/modules/provider-registry', () => ({
  providerRegistryService: { chatCompletionWithProvider: translationMocks.completion },
}));

import { translateSkillDescriptionsWithConfiguredModel } from '../../electron/modules/oria-engine/skill-description-localization';

describe('Wave 3C skill translation model authority', () => {
  const entries = [{ name: 'notes', description: 'Manage notes.' }];
  beforeEach(() => {
    Object.values(translationMocks).forEach((mock) => mock.mockReset());
  });

  it('uses the active Hermes route when legacy credentials are absent', async () => {
    translationMocks.native.mockResolvedValue('{"notes":"管理笔记","unknown":"ignored"}');
    translationMocks.settings.mockResolvedValue({ modelProvider: 'anthropic', modelName: 'stale' });
    translationMocks.runtimeConfig.mockResolvedValue({ providerId: 'anthropic', modelId: 'stale' });
    await expect(translateSkillDescriptionsWithConfiguredModel(entries)).resolves.toEqual({
      notes: '管理笔记',
    });
    expect(translationMocks.settings).not.toHaveBeenCalled();
    expect(translationMocks.completion).not.toHaveBeenCalled();
  });

  it('preserves valid legacy fallback when Hermes has no selected model', async () => {
    translationMocks.native.mockResolvedValue(null);
    translationMocks.settings.mockResolvedValue({ modelProvider: 'openai', modelName: 'legacy' });
    translationMocks.runtimeConfig.mockResolvedValue({
      providerId: 'openai',
      modelId: 'legacy',
      apiKey: 'fixture-key',
    });
    translationMocks.completion.mockResolvedValue({ content: '{"notes":"管理笔记"}' });
    await expect(translateSkillDescriptionsWithConfiguredModel(entries)).resolves.toEqual({
      notes: '管理笔记',
    });
    expect(translationMocks.runtimeConfig).toHaveBeenCalledWith('openai', 'legacy');
  });

  it('reports a selected Hermes route failure without switching to stale settings', async () => {
    translationMocks.native.mockRejectedValue(new Error('configured route failed'));
    await expect(translateSkillDescriptionsWithConfiguredModel(entries)).rejects.toThrow(
      'configured route failed'
    );
    expect(translationMocks.settings).not.toHaveBeenCalled();
    expect(translationMocks.completion).not.toHaveBeenCalled();
  });

  it('keeps unconfigured failures explicit and skips all model work for an empty batch', async () => {
    await expect(translateSkillDescriptionsWithConfiguredModel([])).resolves.toEqual({});
    expect(translationMocks.native).not.toHaveBeenCalled();
    translationMocks.native.mockResolvedValue(null);
    translationMocks.settings.mockResolvedValue({ modelProvider: 'anthropic', modelName: 'stale' });
    translationMocks.runtimeConfig.mockResolvedValue({ providerId: 'anthropic', modelId: 'stale' });
    await expect(translateSkillDescriptionsWithConfiguredModel(entries)).rejects.toThrow(
      'No configured model'
    );
    expect(translationMocks.completion).not.toHaveBeenCalled();
  });
});

const pdfMocks = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: pdfMocks.getDocument,
}));

describe('shared PDF viewer', () => {
  let pdf: { numPages: number; getPage: ReturnType<typeof vi.fn> };
  let page: {
    getViewport: ReturnType<typeof vi.fn>;
    render: ReturnType<typeof vi.fn>;
    cleanup: ReturnType<typeof vi.fn>;
  };
  let destroy: ReturnType<typeof vi.fn>;
  let readFileDataUrl: ReturnType<typeof vi.fn>;
  let cancel: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    cancel = vi.fn();
    page = {
      getViewport: vi.fn(({ scale }: { scale: number }) => ({
        width: 600 * scale,
        height: 800 * scale,
      })),
      render: vi.fn(() => ({ promise: Promise.resolve(), cancel })),
      cleanup: vi.fn(),
    };
    pdf = { numPages: 3, getPage: vi.fn(async () => page) };
    destroy = vi.fn(async () => undefined);
    pdfMocks.getDocument.mockReset().mockReturnValue({ promise: Promise.resolve(pdf), destroy });
    readFileDataUrl = vi.fn(async () => ({
      ok: true,
      dataUrl: 'data:application/pdf;base64,JVBERg==',
    }));
    vi.stubGlobal('electronAPI', { filesystem: { readFileDataUrl } });
    vi.stubGlobal('devicePixelRatio', 2);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      {} as CanvasRenderingContext2D
    );
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('reads session-scoped PDF bytes and navigates all pages within bounds', async () => {
    render(<PdfPreview path="/work/report.pdf" sessionId="session" language="en" />);
    await screen.findByText('Page 1 / 3');
    await waitFor(() => expect(page.render).toHaveBeenCalled());
    expect(readFileDataUrl).toHaveBeenCalledWith('/work/report.pdf', 'session');
    expect(
      (screen.getByRole('button', { name: 'Previous page' }) as HTMLButtonElement).disabled
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await screen.findByText('Page 2 / 3');
    await waitFor(() => expect(pdf.getPage).toHaveBeenLastCalledWith(2));
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await screen.findByText('Page 3 / 3');
    expect((screen.getByRole('button', { name: 'Next page' }) as HTMLButtonElement).disabled).toBe(
      true
    );
    fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
    await waitFor(() => expect(pdf.getPage).toHaveBeenLastCalledWith(2));
  });

  it('uses DPR backing pixels while zoom controls change CSS dimensions and reset to 100%', async () => {
    const { container } = render(<PdfPreview path="/work/report.pdf" language="en" />);
    await waitFor(() => expect(page.render).toHaveBeenCalled());
    const canvas = () => container.querySelector('[data-pdf-preview-canvas]') as HTMLCanvasElement;
    expect(canvas().width).toBe(1200);
    expect(canvas().height).toBe(1600);
    expect(canvas().style.width).toBe('600px');
    const renderOptions = page.render.mock.calls.at(-1)?.[0];
    expect(renderOptions.canvas).toBe(canvas());
    expect(renderOptions.transform).toEqual([2, 0, 0, 2, 0, 0]);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    await waitFor(() => expect(canvas().style.width).toBe('750px'));
    expect(canvas().width).toBe(1500);
    expect(screen.getByRole('button', { name: 'Actual size (100%)' }).textContent).toBe('125%');
    fireEvent.click(screen.getByRole('button', { name: 'Actual size (100%)' }));
    await waitFor(() => expect(canvas().style.width).toBe('600px'));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    await waitFor(() => expect(canvas().style.width).toBe('450px'));
    expect(readFileDataUrl).toHaveBeenCalledTimes(1);
    expect(pdfMocks.getDocument).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending render and destroys its PDF loading task on unmount', async () => {
    let rejectRender!: (error: Error) => void;
    const promise = new Promise<void>((_resolve, reject) => {
      rejectRender = reject;
    });
    cancel.mockImplementation(() => rejectRender(new Error('Rendering cancelled')));
    page.render.mockReturnValue({ promise, cancel });
    const { unmount } = render(<PdfPreview path="/work/report.pdf" language="en" />);
    await waitFor(() => expect(page.render).toHaveBeenCalled());
    await act(async () => unmount());
    expect(cancel).toHaveBeenCalledOnce();
    expect(destroy).toHaveBeenCalledOnce();
    expect(page.cleanup).toHaveBeenCalledOnce();
  });

  it('reports a refused read and does not invoke PDF.js', async () => {
    readFileDataUrl.mockResolvedValueOnce({ ok: false });
    render(<PdfPreview path="/work/refused.pdf" language="en" />);
    expect((await screen.findByRole('alert')).textContent).toContain('PDF read refused');
    expect(pdfMocks.getDocument).not.toHaveBeenCalled();
  });

  it('recovers a closed read channel once without changing the PDF scope', async () => {
    readFileDataUrl.mockRejectedValueOnce(new Error('ERR_IPC_CHANNEL_CLOSED'));
    render(<PdfPreview path="/work/report.pdf" sessionId="session" language="en" />);
    await screen.findByText('Page 1 / 3');
    expect(readFileDataUrl.mock.calls).toEqual([
      ['/work/report.pdf', 'session'],
      ['/work/report.pdf', 'session'],
    ]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(pdfMocks.getDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        standardFontDataUrl: expect.stringMatching(/pdfjs-dist\/standard_fonts\/$/),
        cMapUrl: expect.stringMatching(/pdfjs-dist\/cmaps\/$/),
      })
    );
  });

  it.each(['read', 'render'])('does not expose a private path on PDF %s failure', async (stage) => {
    const cause = new Error('EACCES: /Users/example/secret.pdf');
    if (stage === 'read') readFileDataUrl.mockRejectedValueOnce(cause);
    else pdf.getPage.mockRejectedValueOnce(cause);
    render(<PdfPreview path="/work/report.pdf" sessionId="session" language="en" />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toMatch(/EACCES|private|secret/);
    expect(readFileDataUrl).toHaveBeenCalledOnce();
  });

  it('resets page and zoom when switching paths', async () => {
    const { rerender } = render(<PdfPreview path="/work/first.pdf" language="en" />);
    await screen.findByText('Page 1 / 3');
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    rerender(<PdfPreview path="/work/second.pdf" language="en" />);
    await waitFor(() =>
      expect(readFileDataUrl).toHaveBeenCalledWith('/work/second.pdf', undefined)
    );
    await screen.findByText('Page 1 / 3');
    expect(screen.getByRole('button', { name: 'Actual size (100%)' }).textContent).toBe('100%');
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});

import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const filesystemHarness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  authorized: true,
}));
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/newcc-wave3c-filesystem' },
  dialog: {},
  ipcMain: {
    handle: (channel: string, handler: (...args: any[]) => any) =>
      filesystemHarness.handlers.set(channel, handler),
  },
}));
vi.mock('../../electron/modules/window-registry', () => ({
  windowRegistryService: { isSessionAuthorized: () => filesystemHarness.authorized },
}));

import { registerFilesystemIpcHandlers } from '../../electron/ipc/filesystem.ipc';
import { createOriaCoreRuntimeService } from '../../electron/modules/oria-engine/service';
import { createPreviewSupervisor } from './helpers/oria-core-preview-supervisor';
import { registerOriaCoreSessionCwdResolver } from '../../electron/modules/oria-engine/session-cwd-resolver';
import {
  rememberSessionToolWrittenPaths,
  resetSessionToolWrittenPathsForTests,
} from '../../electron/modules/oria-engine/session-tool-written-paths';

const filesystemScratchDirs: string[] = [];
afterEach(async () => {
  registerOriaCoreSessionCwdResolver(() => null);
  resetSessionToolWrittenPathsForTests();
  filesystemHarness.handlers.clear();
  filesystemHarness.authorized = true;
  vi.unstubAllEnvs();
  await Promise.all(
    filesystemScratchDirs.splice(0).map((root) => rm(root, { recursive: true, force: true }))
  );
});

async function createManagedSaveFixture(managed = true) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'newcc-wave3c-write-')));
  filesystemScratchDirs.push(root);
  vi.stubEnv('NEW_CC_PROJECTLESS_ROOT', root);
  const sessionRoot = managed
    ? path.join(root, '2026-11-30', 'chat-stored')
    : path.join(root, 'legacy');
  const cwd = path.join(sessionRoot, 'work');
  const outputs = path.join(sessionRoot, 'outputs');
  await Promise.all([cwd, outputs].map((dir) => mkdir(dir, { recursive: true })));
  const service = createOriaCoreRuntimeService(
    createPreviewSupervisor(async (method) =>
      method === 'session.create'
        ? {
            session_id: 'live',
            stored_session_id: 'stored',
            workspace_kind: 'projectless',
            project_id: null,
            cwd: null,
            info: { cwd, ...(managed ? { projectless_output_directory: outputs } : {}) },
          }
        : method === 'session.history'
          ? { messages: [] }
          : { accepted: true }
    )
  );
  const { sessionId } = await service.createSession(41, { workspaceKind: 'projectless' });
  registerOriaCoreSessionCwdResolver((ownerId, id) => service.getOwnedSessionCwd(ownerId, id));
  registerFilesystemIpcHandlers();
  const sender = { sender: { id: 41, isDestroyed: () => false, once: vi.fn() } };
  const save = (file: string, content: string, id = sessionId, owner = sender) =>
    filesystemHarness.handlers.get('filesystem:writeFile')!(owner, file, content, id);
  return { root, cwd, outputs, service, sessionId, sender, save };
}

describe('Wave 3C projectless preview save authorization', () => {
  it('saves an existing UTF-8 work file after real managed preview authorization', async () => {
    const { cwd, service, sessionId, save } = await createManagedSaveFixture();
    const file = path.join(cwd, 'draft.md');
    await writeFile(file, '# Original');
    await service.resolvePreviewTarget(41, { sessionId, target: file });
    await expect(save(file, '# Saved')).resolves.toEqual({ success: true });
    expect(await readFile(file, 'utf8')).toBe('# Saved');
  });

  it('denies traversal, symlink escape, outside products and unrelated sessions', async () => {
    const { root, cwd, service, sessionId, save, sender } = await createManagedSaveFixture();
    const file = path.join(cwd, 'draft.md');
    const outside = path.join(root, 'private.md');
    await writeFile(file, '# Original');
    await writeFile(outside, 'private');
    await symlink(outside, path.join(cwd, 'escape.md'));
    await symlink(root, path.join(cwd, 'escape-dir'));
    await service.resolvePreviewTarget(41, { sessionId, target: file });
    rememberSessionToolWrittenPaths(sessionId, [outside]);
    for (const target of [
      outside,
      '../../private.md',
      path.join(cwd, 'escape.md'),
      path.join(cwd, 'escape-dir', 'private.md'),
    ]) {
      await expect(save(target, 'bad')).resolves.toMatchObject({ success: false });
    }
    await expect(save(file, 'bad', 'another-session')).resolves.toMatchObject({ success: false });
    await expect(
      save(file, 'bad', sessionId, { sender: { ...sender.sender, id: 42 } })
    ).resolves.toMatchObject({ success: false });
    filesystemHarness.authorized = false;
    await expect(save(file, 'bad')).resolves.toMatchObject({ success: false });
    expect(await readFile(outside, 'utf8')).toBe('private');
    expect(await readFile(file, 'utf8')).toBe('# Original');
  });

  it('rejects parent traversal syntax even when normalization stays inside work', async () => {
    const { cwd, service, sessionId, save } = await createManagedSaveFixture();
    await mkdir(path.join(cwd, 'nested'));
    const file = path.join(cwd, 'draft.md');
    await writeFile(file, '# Original');
    await service.resolvePreviewTarget(41, { sessionId, target: file });
    await expect(save('nested/../draft.md', 'bad')).resolves.toMatchObject({ success: false });
    expect(await readFile(file, 'utf8')).toBe('# Original');
  });

  it('denies a managed root replaced after preview even if its new target is a recorded product', async () => {
    const { root, cwd, service, sessionId, save } = await createManagedSaveFixture();
    const file = path.join(cwd, 'draft.md');
    const outsideRoot = path.join(root, 'outside');
    await mkdir(outsideRoot);
    const outside = path.join(outsideRoot, 'draft.md');
    await writeFile(file, '# Original');
    await writeFile(outside, 'private');
    await service.resolvePreviewTarget(41, { sessionId, target: file });
    rememberSessionToolWrittenPaths(sessionId, [outside]);
    await rename(cwd, `${cwd}-original`);
    await symlink(outsideRoot, cwd);
    await expect(save(file, 'bad')).resolves.toMatchObject({ success: false });
    expect(await readFile(outside, 'utf8')).toBe('private');
  });

  it.each(['base', 'date', 'session'] as const)(
    'denies replacing the managed %s ancestor with a symlink',
    async (level) => {
      const { root, cwd, service, sessionId, save } = await createManagedSaveFixture();
      const file = path.join(cwd, 'draft.md');
      await writeFile(file, '# Original');
      await service.resolvePreviewTarget(41, { sessionId, target: file });
      const replaced =
        level === 'base'
          ? root
          : level === 'date'
            ? path.dirname(path.dirname(cwd))
            : path.dirname(cwd);
      const replacement = await realpath(
        await mkdtemp(path.join(tmpdir(), 'newcc-wave3c-replacement-'))
      );
      filesystemScratchDirs.push(replacement);
      const outside = path.join(replacement, path.relative(replaced, cwd), 'draft.md');
      await mkdir(path.dirname(outside), { recursive: true });
      await writeFile(outside, 'private');
      rememberSessionToolWrittenPaths(sessionId, [outside]);
      await rename(replaced, `${replaced}-original`);
      if (level === 'base') filesystemScratchDirs.push(`${replaced}-original`);
      await symlink(replacement, replaced);
      await expect(save(file, 'bad')).resolves.toMatchObject({ success: false });
      expect(await readFile(outside, 'utf8')).toBe('private');
    }
  );

  it('denies a legacy cwd file without preview authority', async () => {
    const { cwd, save } = await createManagedSaveFixture(false);
    const file = path.join(cwd, 'legacy.md');
    await writeFile(file, '# Original');
    rememberSessionToolWrittenPaths('live', [file]);
    await expect(save(file, 'bad')).resolves.toMatchObject({ success: false });
    expect(await readFile(file, 'utf8')).toBe('# Original');
  });
});

describe('Wave 3C preview bundle boundaries', () => {
  it('keeps the canonical PDF entry light and removes the duplicate chat entry', () => {
    const entry = readFileSync('src/shared/ui/PdfPreview.tsx', 'utf8');
    expect(entry).toMatch(/lazy\(\(\) =>\s*import\('\.\/PdfDocumentPreview'\)/);
    expect(entry).toContain('<Suspense');
    expect(entry).not.toContain('pdfjs-dist');
    expect(existsSync('src/modules/chat-shell/components/PdfPreview.tsx')).toBe(false);
  });

  it('defers Mermaid components at both chat and proposal entry points', () => {
    for (const file of [
      'src/modules/chat-shell/components/MarkdownRenderer.tsx',
      'src/shared/ui/ProposalPreviewModal.tsx',
    ]) {
      const source = readFileSync(file, 'utf8');
      expect(source).toMatch(/lazy\(\(\) =>\s*import\('[^']*MermaidDiagram'\)/);
      expect(source).toContain('<Suspense');
      expect(source).not.toMatch(/^import\s+.*from\s+['"][^'"]*MermaidDiagram['"]/m);
    }
  });
});
