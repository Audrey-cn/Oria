import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcRenderer } from 'electron';
import { createMemoryVaultApi } from '../../electron/preload-api/memory-vault';
import {
  classifyMemoryCandidate,
  deleteVaultNote,
  getVaultConfig,
  listVaultNotes,
  openVaultInFinder,
  saveVaultNote,
  setVaultPath,
} from '../../electron/modules/memory/vault';
import {
  botShellPromptWithContext,
  botShellVisiblePrompt,
} from '../../src/modules/bot-shell/hooks/useBotShellPromptContext';
import { stripUserMessageContext } from '../../src/shared/utils/userMessageDisplayText';

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;

const desktop = vi.hoisted(() => ({
  getPath: vi.fn(),
  openPath: vi.fn(),
  handlers: new Map<string, IpcHandler>(),
}));

vi.mock('electron', () => ({
  app: { getPath: desktop.getPath },
  shell: { openPath: desktop.openPath },
  ipcMain: {
    handle: (channel: string, handler: IpcHandler) => desktop.handlers.set(channel, handler),
    on: vi.fn(),
  },
}));
vi.mock('@electron/modules/agent-bridge', () => ({ agentBridgeService: {} }));
vi.mock('@electron/modules/quick-window', () => ({ toggleQuickWindow: vi.fn() }));
vi.mock('@electron/app/main-window', () => ({
  createThreadWindow: vi.fn(),
  restorePrimaryWindow: vi.fn(),
}));
vi.mock('@electron/modules/oria-engine/session-tool-written-paths', () => ({
  ensureSessionToolWrittenHydrated: vi.fn(),
}));
vi.mock('@electron/modules/oria-engine/session-cwd-resolver', () => ({
  resolveOriaCoreSessionCwd: vi.fn(),
}));
vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: (id: number) => ({ type: id === 1 ? 'main' : 'thread' }),
  },
}));

describe('memory vault classifier', () => {
  it.each([
    ['I prefer concise status updates.', 'preference'],
    ['The user prefers basic explanations when onboarding.', 'preference'],
    ['以后默认用中文回复。', 'preference'],
    ['We decided to use SQLite for local persistence.', 'project'],
    ['The project uses Electron for desktop distribution.', 'project'],
    ['产品决定把记忆星图放在左侧边栏。', 'project'],
    ['Release checklist: build, verify, then sign the package.', 'workflow'],
    ['发布流程：构建、签名、验证安装包。', 'workflow'],
  ])('accepts %s as %s', (body, category) => {
    const candidate = { body };
    const classification = classifyMemoryCandidate(candidate);
    expect(classification).toMatchObject({ accepted: true, category });
    expect(classification.ruleId).toBeTruthy();
    expect(classification.confidence).toBeGreaterThan(0.5);
    expect(classification.reason).toBeTruthy();
    expect(classifyMemoryCandidate(candidate)).toEqual(classification);
  });

  it('requires verification and a reference for an artifact', () => {
    const candidate = {
      body: 'Signed release installer.',
      category: 'artifact' as const,
      artifact_refs: ['release/Oria.dmg'],
    };
    expect(classifyMemoryCandidate(candidate).accepted).toBe(false);
    expect(
      classifyMemoryCandidate({ ...candidate, artifactVerified: true, artifact_refs: [] }).accepted
    ).toBe(false);
    expect(classifyMemoryCandidate({ ...candidate, artifactVerified: true })).toMatchObject({
      accepted: true,
      category: 'artifact',
    });
  });

  it.each([
    'Hello, how are you?',
    'Good morning!',
    '好的，谢谢！',
    'Please fix this today.',
    'Do you think we decided to switch to SQLite?',
    'Try this just for now: I prefer concise summaries.',
    '[DEBUG] I prefer logging this retry for now.',
    'TypeError: connection closed\n    at retry (/project/index.js:4:12)',
    'Traceback (most recent call last):\n  File "/tmp/main.py", line 1',
  ])('rejects transient input %s even when tagged as a preference', (body) => {
    expect(classifyMemoryCandidate({ body, category: 'preference' }).accepted).toBe(false);
  });

  it.each([
    'sk-example123',
    ['ghp', 'example123'].join('_'),
    'Bearer sample',
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    'password: "short passphrase"',
    'const clientSecret = "tiny"',
    'https://user:pass@example.test',
  ])('rejects credential pattern %s before any acceptance rule', (credential) => {
    expect(
      classifyMemoryCandidate({
        body: 'I prefer concise updates.',
        thread_refs: [credential],
      })
    ).toMatchObject({ accepted: false, ruleId: 'reject-secret' });
  });
});

describe('native Markdown vault', () => {
  let userData: string;
  let vaultPath: string;

  beforeEach(async () => {
    userData = await mkdtemp(join(tmpdir(), 'oria-vault-test-'));
    vaultPath = join(userData, 'memory-vault');
    desktop.getPath.mockReturnValue(userData);
    desktop.openPath.mockResolvedValue('');
  });

  afterEach(async () => {
    await rm(userData, { recursive: true, force: true });
  });

  it('writes real YAML and Markdown, preserves creation and references on update, and hashes the body', async () => {
    const original = await saveVaultNote(vaultPath, {
      title: 'Release: "macOS" 📦',
      body: 'Release checklist: build, verify, then sign. [[Release Design]]',
      tags: ['release'],
      thread_refs: ['thread-123'],
    });
    const updated = await saveVaultNote(vaultPath, {
      id: original.id,
      body: 'Release checklist: build, sign, then verify. [[Release Design|ADR]]',
    });
    const raw = await readFile(join(vaultPath, original.relativePath), 'utf8');
    const [, header, body] = raw.match(/^---\n([\s\S]+?)\n---\n([\s\S]*)$/)!;
    expect(parse(header)).toEqual({
      id: original.id,
      title: original.title,
      category: 'workflow',
      source: original.source,
      confidence: updated.confidence,
      tags: ['release'],
      links: ['Release Design'],
      artifact_refs: [],
      thread_refs: ['thread-123'],
      classifier_rule: updated.classifier_rule,
      created_at: original.created_at,
      updated_at: updated.updated_at,
      content_hash: createHash('sha256').update(body).digest('hex'),
    });
    expect(updated.body).toBe(body);
    expect(updated.content_hash).not.toBe(original.content_hash);
    expect((await readdir(vaultPath)).filter((name) => name !== 'index.md')).toEqual([
      original.relativePath,
    ]);
  });

  it('builds backlinks from live Markdown edits and resolves titles, IDs, and nested Obsidian paths', async () => {
    const destination = await saveVaultNote(vaultPath, {
      title: 'Release Design',
      body: 'We decided to sign installers.',
    });
    const source = await saveVaultNote(vaultPath, {
      title: 'Release Checklist',
      body: 'Release checklist: sign installers.',
    });
    await mkdir(join(vaultPath, 'notes'));
    await writeFile(join(vaultPath, 'notes', 'External.md'), '# External\n\nHuman-authored note.');
    const sourceFile = join(vaultPath, source.relativePath);
    await writeFile(
      sourceFile,
      (await readFile(sourceFile, 'utf8')) +
        '\n[[Release Design#Details|ADR]] [[' +
        destination.id +
        ']] [[notes/External]] [[Missing]]' +
        '\n\n`[[Inline code]]`\n\n```md\n[[Fenced code]]\n```\n'
    );
    const result = await listVaultNotes(vaultPath);
    const external = result.notes.find((note) => note.title === 'External')!;
    expect(result.nodes).toHaveLength(3);
    expect(result.edges).toEqual([
      { source: source.id, target: destination.id },
      { source: source.id, target: external.id },
    ]);
    expect(result.notes.find((note) => note.id === destination.id)?.backlinks).toEqual([source.id]);
    expect(result.notes.find((note) => note.id === source.id)).toMatchObject({
      links: ['Release Design', destination.id, 'notes/External', 'Missing'],
      tokenEstimate: expect.any(Number),
    });
    expect(result.notes.find((note) => note.id === source.id)?.content_hash).not.toBe(
      source.content_hash
    );
  });

  it('lets people author Markdown directly while keeping credentials out of files and errors', async () => {
    await expect(saveVaultNote(vaultPath, { body: 'Unstructured Markdown.' })).rejects.toThrow();
    await expect(
      saveVaultNote(vaultPath, {
        body: 'Unstructured Markdown.',
        title: 'API key: short',
        userCreated: true,
      })
    ).rejects.toThrow(/credential/i);
    expect(await readdir(vaultPath)).toEqual([]);
    expect(
      await saveVaultNote(vaultPath, {
        body: 'Unstructured Markdown.',
        category: 'conversation',
        userCreated: true,
      })
    ).toMatchObject({ category: 'conversation', classifier_rule: 'user-created' });
    await writeFile(join(vaultPath, 'external.md'), 'password: unsafe');
    expect((await listVaultNotes(vaultPath)).notes).toHaveLength(1);
  });

  it('seeds once from existing Oria and Hermes Markdown while filtering credentials and logs', async () => {
    const memories = join(userData, 'oria-core', 'memories');
    await mkdir(memories, { recursive: true });
    await writeFile(
      join(userData, 'USER.md'),
      '# Profile\n\n- I prefer concise updates.\n- Password: hiddensecret'
    );
    await writeFile(
      join(memories, 'MEMORY.md'),
      '# Decisions\n\n- We decided to use SQLite.\n- [DEBUG] retrying'
    );
    const first = await listVaultNotes(vaultPath);
    expect(first.notes.map((note) => note.category).sort()).toEqual(['preference', 'project']);
    expect(JSON.stringify(first)).not.toMatch(/hiddensecret|retrying/);
    expect((await listVaultNotes(vaultPath)).notes.map(({ id }) => id)).toEqual(
      first.notes.map(({ id }) => id)
    );

    await Promise.all(first.notes.map(({ id }) => deleteVaultNote(vaultPath, id)));
    expect(await listVaultNotes(vaultPath)).toMatchObject({ notes: [], nodes: [], edges: [] });
    const deleted = await readFile(join(vaultPath, first.notes[0].relativePath), 'utf8');
    expect(deleted).toContain('deleted_at:');
    expect(deleted).not.toContain(first.notes[0].body.trim());
    await expect(
      saveVaultNote(vaultPath, {
        id: first.notes[0].id,
        body: 'I prefer concise updates.',
        userCreated: true,
      })
    ).rejects.toThrow(/deleted/i);
  });

  it('handles ordinary YAML, malformed frontmatter, unsafe IDs, and symlink escapes', async () => {
    await mkdir(vaultPath);
    const outside = join(userData, 'outside.md');
    await writeFile(outside, '# Outside\n\nPrivate file.');
    await symlink(outside, join(vaultPath, 'escape.md'));
    await writeFile(join(vaultPath, 'broken.md'), '---\ntitle: [\n---\nBroken.');
    await writeFile(
      join(vaultPath, 'linked.md'),
      '---\ntitle: Linked note\ntags: [one, two]\n---\nContents.'
    );
    expect((await listVaultNotes(vaultPath)).notes).toMatchObject([
      { title: 'Linked note', tags: ['one', 'two'] },
    ]);
    await expect(deleteVaultNote(vaultPath, '../outside')).rejects.toThrow(/id/i);
    await expect(
      saveVaultNote(vaultPath, {
        id: '../outside',
        body: 'I prefer concise updates.',
      })
    ).rejects.toThrow(/id/i);
    expect(await readFile(outside, 'utf8')).toContain('Private file.');
  });

  it('seeds a new vault even when the first operation saves a note', async () => {
    await writeFile(
      join(userData, 'USER.md'),
      'Prefers concise replies.\n§\nLikes clear filenames.'
    );
    await saveVaultNote(vaultPath, { body: 'Release checklist: sign installers.' });
    const { notes } = await listVaultNotes(vaultPath);
    expect(notes.filter(({ source }) => source === 'USER.md')).toHaveLength(2);
    expect(notes).toHaveLength(3);
  });

  it('keeps a tombstone authoritative when sync leaves a second copy of an older note', async () => {
    const original = await saveVaultNote(vaultPath, { body: 'I prefer concise replies.' });
    const raw = await readFile(join(vaultPath, original.relativePath), 'utf8');
    await writeFile(join(vaultPath, 'Sync conflict.md'), raw);
    expect((await listVaultNotes(vaultPath)).notes).toHaveLength(1);
    await deleteVaultNote(vaultPath, original.id);
    expect((await listVaultNotes(vaultPath)).notes).toEqual([]);
  });

  it('routes all five preload calls through the registered main-window handlers', async () => {
    const { registerAppIpcHandlers, requireMemoryVaultAccess } =
      await import('@electron/ipc/app.ipc');
    const { registerKnowledgeIpcHandlers } = await import('@electron/ipc/knowledge.ipc');
    registerAppIpcHandlers();
    registerKnowledgeIpcHandlers(requireMemoryVaultAccess);
    const frame = {};
    let event = { sender: { id: 1, mainFrame: frame }, senderFrame: frame };
    const invoke = async (channel: string, ...args: unknown[]) =>
      desktop.handlers.get(channel)!(event, ...args);
    const api = createMemoryVaultApi({ invoke } as unknown as IpcRenderer);

    const custom = join(userData, 'cloud');
    await expect(api.setPath(custom)).resolves.toMatchObject({ vaultPath: custom });
    const note = await api.save({ title: 'Preference', body: 'I prefer concise updates.' });
    await expect(api.list()).resolves.toMatchObject({
      vaultPath: custom,
      notes: [{ id: note.id }],
    });
    await expect(api.openFolder()).resolves.toMatchObject({ ok: true, vaultPath: custom });
    await expect(api.delete(note.id)).resolves.toEqual({ ok: true });
    await expect(api.list()).resolves.toMatchObject({ notes: [] });

    event = { ...event, senderFrame: {} };
    await expect(api.list()).rejects.toThrow('Main window access required.');
    event = { sender: { id: 2, mainFrame: frame }, senderFrame: frame };
    await expect(api.setPath(null)).rejects.toThrow('Main window access required.');
    expect((await getVaultConfig()).vaultPath).toBe(custom);
  });

  it('persists a validated custom path, opens it, and can reset to the default', async () => {
    expect(await getVaultConfig()).toEqual({ vaultPath, customPath: null });
    const custom = join(userData, 'cloud', 'Memory Vault');
    await expect(setVaultPath(custom)).resolves.toEqual({ vaultPath: custom, customPath: custom });
    await expect(getVaultConfig()).resolves.toEqual({ vaultPath: custom, customPath: custom });
    expect((await listVaultNotes(custom)).vaultPath).toBe(custom);
    await expect(setVaultPath('relative/path')).rejects.toThrow(/absolute/i);
    await writeFile(join(userData, 'file'), 'A regular file.');
    await expect(setVaultPath(join(userData, 'file'))).rejects.toThrow();
    expect((await getVaultConfig()).vaultPath).toBe(custom);
    await expect(openVaultInFinder(custom)).resolves.toMatchObject({ ok: true, vaultPath: custom });
    expect(desktop.openPath).toHaveBeenCalledWith(custom);
    await expect(setVaultPath(null)).resolves.toEqual({ vaultPath, customPath: null });
  });
});

describe('memory vault integration surfaces', () => {
  it('exposes all five narrowly scoped preload calls', async () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    const api = createMemoryVaultApi({ invoke } as unknown as IpcRenderer);
    const input = { body: 'I prefer concise updates.' };
    await api.list();
    await api.save(input);
    await api.delete('note-id');
    await api.openFolder();
    await api.setPath('/my/vault');
    expect(invoke.mock.calls).toEqual([
      ['memory:vault-list'],
      ['memory:vault-save', input],
      ['memory:vault-delete', 'note-id'],
      ['memory:vault-open-folder'],
      ['memory:vault-set-path', '/my/vault'],
    ]);
  });

  it('adds native Memory Starmap awareness even without a roster and keeps it out of visible history', () => {
    const oldApi = window.electronAPI;
    window.electronAPI = { memoryVault: {} } as ElectronAPI;
    try {
      const text = 'How do you remember things?';
      const wire = botShellPromptWithContext(text, null, true, []);
      expect(wire).toContain('Memory Starmap');
      expect(wire).toContain('[[wiki-links]]');
      // ZH copy says 左侧栏, EN copy says sidebar — both pin the same UI location.
      expect(wire).toMatch(/左侧栏|sidebar/);
      expect(wire).toContain('Human/AI');
      expect(botShellVisiblePrompt(wire)).toBe(text);
      expect(stripUserMessageContext(wire)).toBe(text);
      expect(botShellPromptWithContext('/status', null, true, [])).toBe('/status');
      const helper = botShellPromptWithContext(text, 'helper', true, []);
      expect(helper).toContain('"guidance":');
      expect(helper).not.toContain('"memoryStarmap":');
      expect(botShellVisiblePrompt(helper)).toBe(text);
      expect(stripUserMessageContext(helper)).toBe(text);
      expect(botShellPromptWithContext(text, null, false, [])).toBe(text);
    } finally {
      window.electronAPI = oldApi;
    }
  });
});
