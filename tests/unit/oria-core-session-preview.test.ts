import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOriaCoreRuntimeService } from '@electron/modules/oria-engine/service';
import type { OriaCoreGatewayEvent } from '@electron/modules/oria-engine/protocol';
import { createPreviewSupervisor } from './helpers/oria-core-preview-supervisor';
import {
  accessSessionToolWrittenPath,
  resetSessionToolWrittenPathsForTests,
} from '@electron/modules/oria-engine/session-tool-written-paths';

const roots: string[] = [];
const previewIO = vi.hoisted(() => ({
  beforeRealpath: undefined as ((target: string) => Promise<void>) | undefined,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    async realpath(target: string) {
      await previewIO.beforeRealpath?.(target);
      return actual.realpath(target);
    },
  };
});

function pauseRealpath(file: string) {
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  previewIO.beforeRealpath = async (target) => {
    if (target !== file) return;
    previewIO.beforeRealpath = undefined;
    entered.resolve();
    await gate.promise;
  };
  return { entered: entered.promise, release: gate.resolve };
}

const binaryHandlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());
const previewHome = vi.hoisted(() => ({ root: null as string | null }));

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: () => previewHome.root ?? actual.homedir() };
});

vi.mock('electron', () => ({
  app: { getPath: () => '/unused-preview-test-user-data' },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      binaryHandlers.set(channel, handler);
    },
  },
}));

afterEach(async () => {
  previewHome.root = null;
  previewIO.beforeRealpath = undefined;
  resetSessionToolWrittenPathsForTests();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(managed = true, alias = false) {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), 'newcc-session-preview-')));
  roots.push(base);
  const sessionRoot = path.join(base, 'chat-session');
  const nativeRoot = alias ? path.join(base, 'native-alias') : sessionRoot;
  const cwd = path.join(nativeRoot, 'work');
  const outputs = path.join(nativeRoot, 'outputs');
  const scratch = path.join(base, 'cache', 'scratch');
  await Promise.all(
    [path.join(sessionRoot, 'work'), path.join(sessionRoot, 'outputs'), scratch].map((dir) =>
      mkdir(dir, { recursive: true })
    )
  );
  if (alias) await symlink(sessionRoot, nativeRoot);
  let listener: ((event: OriaCoreGatewayEvent) => void) | undefined;
  let count = 0;
  const response = (id: string) => ({
    session_id: id,
    stored_session_id: `stored-${id}`,
    workspace_kind: 'projectless',
    project_id: null,
    cwd: null,
    info: { cwd, ...(managed ? { projectless_output_directory: outputs } : {}) },
  });
  const request = vi.fn(async (method: string) => {
    if (method === 'session.create') return response(`s${++count}`);
    if (method === 'session.resume') return response('resumed');
    if (method === 'session.history') return { messages: [] };
    return { accepted: true };
  });
  const service = createOriaCoreRuntimeService(
    createPreviewSupervisor(request, (next) => {
      listener = next;
      return () => undefined;
    })
  );
  const { sessionId } = await service.createSession(41, { workspaceKind: 'projectless' });
  const written = (file: string, id = sessionId) =>
    listener?.({
      type: 'tool.complete',
      session_id: id,
      payload: { name: 'write_file', args: { path: file }, result: { path: file } },
    });
  return { base, cwd, outputs, scratch, service, sessionId, written };
}

async function historicalFixture() {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), 'newcc-history-preview-')));
  roots.push(base);
  vi.stubEnv('NEW_CC_PROJECTLESS_ROOT', base);
  const sessionId = 'stored-historical';
  const sessionRoot = path.join(base, '2026-11-29', `chat-${sessionId}`);
  const cwd = path.join(sessionRoot, 'work');
  const outputs = path.join(sessionRoot, 'outputs');
  await Promise.all([cwd, outputs].map((dir) => mkdir(dir, { recursive: true })));
  const historyMessages: unknown[] = [];
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'session.list') {
      return {
        sessions: [
          { session_id: sessionId, workspace_kind: 'projectless', project_id: null, cwd: null },
        ],
      };
    }
    if (method === 'session.resume') {
      return {
        session_id: `live-${params.session_id}`,
        workspace_kind: 'projectless',
        project_id: null,
        cwd: null,
        // Older history resumes retain cwd without the newer output metadata.
        info: { cwd },
      };
    }
    if (method === 'session.history') return { messages: historyMessages };
    return { accepted: true };
  });
  const service = createOriaCoreRuntimeService(createPreviewSupervisor(request));
  await service.listSessions(41);
  await service.activateSession(41, sessionId);
  await service.getHistory(41, sessionId);
  return { base, cwd, outputs, service, sessionId, historyMessages };
}

async function rebindFixture(history?: () => Promise<unknown>) {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), 'oria-preview-bind-')));
  roots.push(base);
  vi.stubEnv('NEW_CC_PROJECTLESS_ROOT', base);
  const sessionId = 'saved';
  const workspace = async (day: string) => {
    const root = path.join(base, day, `chat-${sessionId}`);
    const cwd = path.join(root, 'work');
    const outputs = path.join(root, 'outputs');
    await Promise.all([cwd, outputs].map((dir) => mkdir(dir, { recursive: true })));
    const file = path.join(cwd, 'report.md');
    await writeFile(file, day);
    return { cwd, projectless_output_directory: outputs, file };
  };
  const [old, current] = await Promise.all([workspace('2026-11-01'), workspace('replacement')]);
  let info: Partial<typeof old> = old;
  const supervisor = createPreviewSupervisor(async (method, params) => {
    if (method === 'session.history' && history) return history();
    if (method === 'session.resume' || method === 'session.create')
      return {
        session_id: params.session_id ?? sessionId,
        stored_session_id: params.session_id ?? sessionId,
        workspace_kind: 'projectless',
        project_id: null,
        cwd: null,
        info,
      };
    return {};
  });
  const listeners: Parameters<typeof supervisor.onStatus>[0][] = [];
  supervisor.onStatus = (listener) => {
    listeners.push(listener);
    return () => undefined;
  };
  const service = createOriaCoreRuntimeService(supervisor);
  const restart = () => {
    for (const listener of listeners) listener({ ...supervisor.getStatus(), state: 'restarting' });
    for (const listener of listeners) listener(supervisor.getStatus());
  };
  const activate = (next: Partial<typeof old>, id = sessionId) => {
    info = next;
    return service.activateSession(41, id);
  };
  const preview = (target: string, id = sessionId) =>
    service.resolvePreviewTarget(41, { sessionId: id, target });
  return { service, sessionId, old, current, restart, activate, preview };
}

describe('session-owned projectless previews', () => {
  it.each(['close', 'restart'])(
    'discards a late history response after %s and keeps the new session’s grants',
    async (transition) => {
      const started = Promise.withResolvers<void>();
      const oldResponse = Promise.withResolvers<unknown>();
      const result = (file: string) => ({
        messages: [{ role: 'tool', name: 'write_file', status: 'complete', args: { path: file } }],
      });
      let currentProduct: string | undefined;
      const { service, sessionId, old, current, restart, activate, preview } = await rebindFixture(
        async () => {
          if (currentProduct) return result(currentProduct);
          started.resolve();
          return oldResponse.promise;
        }
      );
      const oldProduct = path.join(path.dirname(old.cwd), 'prior.md');
      const newProduct = path.join(path.dirname(current.cwd), 'new.md');
      await Promise.all([writeFile(oldProduct, 'old'), writeFile(newProduct, 'new')]);
      await activate(old);
      const stale = preview(oldProduct);
      await started.promise;
      if (transition === 'close') await service.closeSession(41, sessionId);
      else restart();
      currentProduct = newProduct;
      await activate(current);
      await expect(preview(newProduct)).resolves.toMatchObject({ content: 'new' });
      oldResponse.resolve(result(oldProduct));
      await expect(stale).rejects.toThrow(/changed/i);
      expect(accessSessionToolWrittenPath(sessionId, oldProduct)).toEqual({ status: 'denied' });
      await expect(preview(oldProduct)).rejects.toThrow(/outside|not authorized/i);
      await expect(preview(newProduct)).resolves.toMatchObject({ content: 'new' });
    }
  );

  it('does not let an old connection overwrite a reopened session’s preview roots', async () => {
    const { old, current, restart, activate, preview } = await rebindFixture();
    const gate = pauseRealpath(old.cwd);
    const stale = activate(old);
    await gate.entered;
    restart();
    await activate(current);
    await activate(old, 'independent');
    gate.release();
    await expect(stale).rejects.toThrow(/changed while resuming/i);
    await expect(preview(old.file)).rejects.toThrow(/outside|not authorized/i);
    await expect(preview(current.file)).resolves.toMatchObject({ path: current.file });
    await expect(preview(old.file, 'independent')).resolves.toMatchObject({ path: old.file });
  });

  it('rejects a delayed create after a new connection has taken the same id', async () => {
    const { service, old, current, restart, activate, preview } = await rebindFixture();
    const gate = pauseRealpath(old.cwd);
    const stale = service.createSession(41, { workspaceKind: 'projectless' });
    await gate.entered;
    restart();
    await activate(current);
    gate.release();
    await expect(stale).rejects.toThrow(/changed while creating/i);
    await expect(preview(old.file)).rejects.toThrow(/outside|not authorized/i);
    await expect(preview(current.file)).resolves.toMatchObject({ path: current.file });
  });

  it('requires fresh authorization even if an id and cwd are both reused', async () => {
    const { service, sessionId, old, activate, preview } = await rebindFixture();
    await activate(old);
    const gate = pauseRealpath(old.file);
    const stale = preview(old.file);
    await gate.entered;
    await service.closeSession(41, sessionId);
    await activate(old);
    gate.release();
    await expect(stale).rejects.toThrow(/changed/i);
    expect(accessSessionToolWrittenPath(sessionId, old.file)).toEqual({ status: 'denied' });
    await expect(preview(old.file)).resolves.toMatchObject({ path: old.file });
  });

  it('does not reuse a previous connection’s cwd or exact preview grant on incomplete resume', async () => {
    const { old, restart, activate, preview } = await rebindFixture();
    await activate(old);
    await expect(preview(old.file)).resolves.toMatchObject({ path: old.file });
    restart();
    await activate({});
    await expect(preview(old.file)).rejects.toThrow(/no native cwd|outside|not authorized/i);
  });

  it('does not carry exact-file preview grants to a different workspace on reconnect', async () => {
    const { old, current, restart, activate, preview } = await rebindFixture();
    await activate(old);
    await expect(preview(old.file)).resolves.toMatchObject({ path: old.file });
    restart();
    await activate(current);
    await expect(preview(old.file)).rejects.toThrow(/outside|not authorized/i);
    await expect(preview(current.file)).resolves.toMatchObject({ path: current.file });
  });

  it.each(['history', 'root', 'file'])(
    'rejects stale %s validation without revoking the reopened session',
    async (phase) => {
      const { service, sessionId, old, current, activate, preview } = await rebindFixture();
      await activate(phase === 'file' ? old : { cwd: old.cwd });
      const gate = pauseRealpath(
        phase === 'history' ? path.dirname(old.cwd) : phase === 'root' ? old.cwd : old.file
      );
      const stale = preview(old.file);
      await gate.entered;
      await service.closeSession(41, sessionId);
      await activate(current);
      gate.release();
      await expect(stale).rejects.toThrow(/changed/i);
      expect(accessSessionToolWrittenPath(sessionId, old.file)).toEqual({ status: 'denied' });
      await expect(preview(current.file)).resolves.toMatchObject({ path: current.file });
      await expect(preview(old.file)).rejects.toThrow(/outside|not authorized/i);
    }
  );

  it('expands leading ~/ before checking the owned work boundary and preserves the source link', async () => {
    const { service, sessionId, cwd, base } = await fixture();
    previewHome.root = base;
    await writeFile(path.join(cwd, 'home.md'), '# Home');
    await expect(
      service.resolvePreviewTarget(41, { sessionId, target: '~/chat-session/work/home.md' })
    ).resolves.toMatchObject({
      path: path.join(cwd, 'home.md'),
      content: '# Home',
      source: '~/chat-session/work/home.md',
    });
  });

  it('does not authorize home siblings, traversal or symlink escapes through ~/ expansion', async () => {
    const { service, sessionId, cwd, base } = await fixture();
    previewHome.root = base;
    const privateFile = path.join(base, 'private.md');
    await writeFile(privateFile, 'private');
    await symlink(privateFile, path.join(cwd, 'escape.md'));
    for (const target of [
      '~/private.md',
      '~/chat-session/work/../../private.md',
      '~/chat-session/work/escape.md',
    ]) {
      await expect(service.resolvePreviewTarget(41, { sessionId, target })).rejects.toThrow(
        /outside|not authorized/i
      );
    }
    await expect(
      service.resolvePreviewTarget(42, { sessionId, target: '~/chat-session/work/escape.md' })
    ).rejects.toThrow(/does not own/i);
  });

  it('rebuilds exact managed work and output roots when opening history after a service restart', async () => {
    const { service, sessionId, cwd, outputs } = await historicalFixture();
    await writeFile(path.join(cwd, 'report.md'), '# restored work');
    await writeFile(path.join(outputs, 'report.html'), '<h1>restored output</h1>');
    await expect(
      service.resolvePreviewTarget(41, { sessionId, target: './report.md' })
    ).resolves.toMatchObject({ path: path.join(cwd, 'report.md'), content: '# restored work' });
    await expect(
      service.resolvePreviewTarget(41, { sessionId, target: '../outputs/report.html' })
    ).resolves.toMatchObject({
      path: path.join(outputs, 'report.html'),
      content: '<h1>restored output</h1>',
    });
    expect(() => service.getOwnedProjectSessionCwd(41, sessionId)).toThrow(/project workspace/i);
  });

  it('keeps hydrated historical roots isolated from traversal, symlinks, other sessions and owners', async () => {
    const { service, sessionId, cwd, outputs, base } = await historicalFixture();
    const unrelated = path.join(base, 'private.md');
    const otherOutput = path.join(base, '2026-11-29', 'chat-other', 'outputs', 'private.md');
    await mkdir(path.dirname(otherOutput), { recursive: true });
    await writeFile(unrelated, 'private');
    await writeFile(otherOutput, 'other session');
    await symlink(unrelated, path.join(cwd, 'escape.md'));
    await symlink(otherOutput, path.join(outputs, 'escape.md'));
    for (const target of [
      unrelated,
      otherOutput,
      '../../../private.md',
      './escape.md',
      '../outputs/escape.md',
    ]) {
      await expect(service.resolvePreviewTarget(41, { sessionId, target })).rejects.toThrow(
        /outside|not authorized/i
      );
    }
    await writeFile(path.join(cwd, 'owned.md'), '# owned');
    await expect(
      service.resolvePreviewTarget(42, { sessionId, target: './owned.md' })
    ).rejects.toThrow(/does not own/i);
    await service.activateSession(41, 'other');
    await expect(
      service.resolvePreviewTarget(41, { sessionId: 'other', target: './owned.md' })
    ).rejects.toThrow(/outside|not authorized/i);
  });

  it('does not hydrate a historical managed conversation directory replaced by a symlink', async () => {
    const { service, sessionId, cwd } = await historicalFixture();
    await writeFile(path.join(cwd, 'private.md'), 'private');
    const sessionRoot = path.dirname(cwd);
    await rename(sessionRoot, `${sessionRoot}-original`);
    await symlink(`${sessionRoot}-original`, sessionRoot);
    await expect(
      service.resolvePreviewTarget(41, { sessionId, target: './private.md' })
    ).rejects.toThrow(/outside|not authorized/i);
  });

  it('still hydrates exact persisted products outside the historical managed directories', async () => {
    const { service, sessionId, base, historyMessages } = await historicalFixture();
    const scratch = path.join(base, 'scratch');
    await mkdir(scratch);
    const product = path.join(scratch, 'product.md');
    const unrelated = path.join(scratch, 'private.md');
    await writeFile(product, '# persisted product');
    await writeFile(unrelated, 'private');
    historyMessages.push({
      role: 'tool',
      name: 'write_file',
      status: 'complete',
      args: { path: product },
      result: { path: product },
    });
    await expect(
      service.resolvePreviewTarget(41, { sessionId, target: product })
    ).resolves.toMatchObject({ path: product, content: '# persisted product' });
    await expect(
      service.resolvePreviewTarget(41, { sessionId, target: unrelated })
    ).rejects.toThrow(/outside|not authorized/i);
  });

  it('reads HTML, Markdown and code from the backend managed cwd without granting project access', async () => {
    const { service, sessionId, cwd } = await fixture();
    for (const [name, language, content] of [
      ['report.html', 'html', '<h1>Result</h1>'],
      ['report.md', 'markdown', '# Result'],
      ['example.ts', 'typescript', 'const result = 1;'],
    ]) {
      await writeFile(path.join(cwd, name), content);
      await expect(
        service.resolvePreviewTarget(41, { sessionId, target: `./${name}` })
      ).resolves.toMatchObject({ kind: 'file', path: path.join(cwd, name), language, content });
    }
    expect(() => service.getOwnedProjectSessionCwd(41, sessionId)).toThrow(/project workspace/i);
  });

  it('makes a verified output image available to the existing session binary transport', async () => {
    const { service, sessionId, outputs } = await fixture();
    const image = path.join(outputs, 'result.png');
    await writeFile(image, Buffer.from([137, 80, 78, 71, 0, 1]));
    await expect(
      service.resolvePreviewTarget(41, { sessionId, target: image })
    ).resolves.toMatchObject({ kind: 'file', path: image, previewKind: 'binary' });
    expect(accessSessionToolWrittenPath(sessionId, image)).toEqual({
      status: 'allowed',
      path: image,
    });
    expect(accessSessionToolWrittenPath('unrelated', image)).toEqual({ status: 'denied' });
    const { registerOriaCoreSessionCwdResolver } =
      await import('@electron/modules/oria-engine/session-cwd-resolver');
    const { windowRegistryService } = await import('@electron/modules/window-registry');
    const { registerBinaryReadIpc, setBinaryReadMaxStoreForTesting } =
      await import('@electron/modules/binary-read/ipc');
    registerOriaCoreSessionCwdResolver((owner, id) => service.getOwnedSessionCwd(owner, id));
    vi.spyOn(windowRegistryService, 'isSessionAuthorized').mockImplementation(
      (owner, id) => owner === 41 && id === sessionId
    );
    setBinaryReadMaxStoreForTesting(null);
    registerBinaryReadIpc();
    const readImage = binaryHandlers.get('filesystem:readFileDataUrl')!;
    await expect(
      readImage({ sender: { id: 41, isDestroyed: () => false } }, image, sessionId)
    ).resolves.toMatchObject({ ok: true, dataUrl: 'data:image/png;base64,iVBORwAB' });
    await expect(
      readImage({ sender: { id: 42, isDestroyed: () => false } }, image, sessionId)
    ).resolves.toMatchObject({ ok: false, code: 'outside-workspace' });
  });

  it('uses exact successful tool artifacts for scratch files without authorizing their parent directory', async () => {
    const { service, sessionId, scratch, written } = await fixture(false);
    const html = path.join(scratch, 'result.html');
    const other = path.join(scratch, 'private.md');
    await writeFile(html, '<h1>Scratch</h1>');
    await writeFile(other, 'not produced by this session');
    written(html);
    await expect(
      service.resolvePreviewTarget(41, { sessionId, target: html })
    ).resolves.toMatchObject({ content: '<h1>Scratch</h1>', path: html });
    await expect(service.resolvePreviewTarget(41, { sessionId, target: other })).rejects.toThrow(
      /outside|not authorized/i
    );
    await expect(service.resolvePreviewTarget(42, { sessionId, target: html })).rejects.toThrow(
      /does not own/i
    );
    const second = await service.createSession(41, { workspaceKind: 'projectless' });
    await expect(
      service.resolvePreviewTarget(41, { sessionId: second.sessionId, target: html })
    ).rejects.toThrow(/outside|not authorized/i);
  });

  it('rejects traversal and symlink escapes from managed work and output directories', async () => {
    const { service, sessionId, cwd, base, outputs } = await fixture();
    const outside = path.join(base, 'private.md');
    await writeFile(outside, 'private');
    await symlink(outside, path.join(cwd, 'escape.md'));
    await symlink(outside, path.join(outputs, 'escape.md'));
    for (const target of ['../../private.md', './escape.md', path.join(outputs, 'escape.md')]) {
      await expect(service.resolvePreviewTarget(41, { sessionId, target })).rejects.toThrow(
        /outside|not authorized/i
      );
    }
  });

  it('does not treat a legacy native cwd as an authorized projectless directory', async () => {
    const { service, sessionId, cwd } = await fixture(false);
    await writeFile(path.join(cwd, 'private.md'), 'private');
    await expect(
      service.resolvePreviewTarget(41, { sessionId, target: './private.md' })
    ).rejects.toThrow(/outside|not authorized/i);
  });

  it('accepts the canonical file path when a native parent directory has a stable OS alias', async () => {
    const { service, sessionId, cwd } = await fixture(true, true);
    const target = path.join(cwd, 'aliased.md');
    await writeFile(target, '# aliased');
    await expect(
      service.resolvePreviewTarget(41, { sessionId, target: await realpath(target) })
    ).resolves.toMatchObject({ content: '# aliased' });
  });

  it('rejects a managed root that was replaced with a symlink after native registration', async () => {
    const { service, sessionId, cwd, base } = await fixture();
    const replacement = path.join(base, 'replacement');
    await mkdir(replacement);
    await writeFile(path.join(replacement, 'private.md'), 'private');
    await rename(cwd, `${cwd}-original`);
    await symlink(replacement, cwd);
    await expect(
      service.resolvePreviewTarget(41, { sessionId, target: './private.md' })
    ).rejects.toThrow(/identity|outside/i);
  });

  it('distinguishes missing files from unsupported targets and keeps missing errors retryable', async () => {
    const { service, sessionId, cwd, scratch, written } = await fixture();
    await expect(
      service.resolvePreviewTarget(41, { sessionId, target: './missing.md' })
    ).rejects.toThrow(/not found|missing|moved/i);
    await expect(
      service.resolvePreviewTarget(41, { sessionId, target: 'javascript:alert(1)' })
    ).rejects.toThrow(/unsupported.*protocol/i);
    const missingArtifact = path.join(scratch, 'gone.html');
    written(missingArtifact);
    await expect(
      service.resolvePreviewTarget(41, { sessionId, target: missingArtifact })
    ).rejects.toThrow(/not found|missing|moved/i);
    await writeFile(path.join(cwd, 'missing.md'), '# now ready');
    await expect(
      service.resolvePreviewTarget(41, { sessionId, target: './missing.md' })
    ).resolves.toMatchObject({ content: '# now ready' });
  });

  it('restores backend-managed preview authority on resume and removes it on close', async () => {
    const { service, cwd } = await fixture();
    await writeFile(path.join(cwd, 'resumed.md'), '# resumed');
    await service.activateSession(41, 'stored-resumed');
    await expect(
      service.resolvePreviewTarget(41, { sessionId: 'stored-resumed', target: './resumed.md' })
    ).resolves.toMatchObject({ content: '# resumed' });
    await service.closeSession(41, 'stored-resumed');
    await expect(
      service.resolvePreviewTarget(41, { sessionId: 'stored-resumed', target: './resumed.md' })
    ).rejects.toThrow(/does not own/i);
  });
});
