import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const electronMock = vi.hoisted(() => ({
  userDataPath: `/tmp/new-cc-context-engine-test-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2)}`,
}));

vi.mock('electron', () => ({
  app: {
    getPath: () => electronMock.userDataPath,
    whenReady: () => Promise.resolve(),
  },
}));

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function buf(length: number, patches: Record<number, number[]>): Uint8Array {
  const b = new Uint8Array(length);
  for (const [offset, bytes] of Object.entries(patches)) {
    b.set(bytes, Number(offset));
  }
  return b;
}

const PNG = buf(24, {
  0: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  12: [0x49, 0x48, 0x44, 0x52],
  16: [0x00, 0x00, 0x03, 0x20],
  20: [0x00, 0x00, 0x02, 0x58],
});

async function tempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'newcc-context-attachment-'));
  tempDirs.push(dir);
  return dir;
}

describe('ContextEngineService', () => {
  it('places complete budgeted vault records and desktop capabilities in Bucket 2', async () => {
    const { contextEngineService, estimateContextTokens } =
      await import('../../electron/modules/context-engine/service');
    const { listVaultNotes, saveVaultNote } = await import('../../electron/modules/memory/vault');
    const vault = join(electronMock.userDataPath, 'memory-vault');
    tempDirs.push(vault);
    const note = await saveVaultNote(vault, {
      title: 'Project Alpha',
      body: 'Keep the scope manageable. [[Project Beta]]',
      category: 'project',
      userCreated: true,
    });

    const request = {
      sessionId: 'workbench-desktop-context',
      userMessage: 'Tell me about my project.',
      includeSessionHistory: false,
      budgetTokens: 12000,
    };
    const pack = await contextEngineService.buildContextPack(request);
    const index = pack.items.find((item) => item.id === 'memory:vault-index')!;
    expect(JSON.parse(index.content)).toMatchObject({
      id: note.id,
      type: 'project',
      text: expect.stringContaining('Keep the scope manageable.'),
      links: ['Project Beta'],
    });
    expect(estimateContextTokens(index.content)).toBeLessThanOrEqual(1200);
    expect(pack.items.find((item) => item.kind === 'active-request')?.content).toBe(
      request.userMessage
    );
    const rendered = contextEngineService.renderContextPack(pack);
    expect(rendered).toMatch(/^<oria-context-pack>\n/);
    expect(rendered).toMatch(/\n<\/oria-context-pack>$/);
    const bucket = rendered.slice(
      rendered.indexOf('Current timestamp:'),
      rendered.indexOf(request.userMessage)
    );
    expect(bucket).toContain('Engines & Routing');
    expect(bucket).toContain(index.content);
    await contextEngineService.recordMemoryInjection(pack, { sessionId: request.sessionId });
    expect((await listVaultNotes(vault)).injections?.[note.id]?.payload).toBe(index.content);

    const gateway = await contextEngineService.prepareWorkbenchContextForGateway();
    expect(gateway.text).toContain(index.content);
    expect(gateway.text.length).toBeLessThanOrEqual(2400);

    const disabled = await contextEngineService.buildContextPack({
      ...request,
      memoryPolicy: 'disabled',
    });
    const disabledPrompt = contextEngineService.renderContextPack(disabled);
    expect(disabledPrompt).toContain('Engines & Routing');
    expect(disabledPrompt).not.toContain(index.content);
  });

  it('injects canonical workspace memory with a file citation only when memory is enabled', async () => {
    const { contextEngineService } = await import('../../electron/modules/context-engine/service');
    const root = await tempRoot();
    const memoryPath = join(root, '.newcc', 'memory.md');
    await mkdir(join(root, '.newcc'), { recursive: true });
    await writeFile(memoryPath, '# Project memory\n\nPrefer focused Vitest checks.');

    const enabled = await contextEngineService.buildContextPack({
      sessionId: 'workspace-memory-enabled',
      userMessage: 'How should I verify this?',
      projectContext: { name: 'demo', rootPath: root },
      memoryPolicy: 'proposal',
    });
    const recalled = enabled.items.find((item) => item.kind === 'memory');
    expect(recalled).toMatchObject({
      id: 'project-instruction:.newcc/memory.md',
      source: memoryPath,
      target: { type: 'file', path: memoryPath, relativePath: '.newcc/memory.md' },
    });
    expect(recalled?.content).toContain('Prefer focused Vitest checks.');

    const disabled = await contextEngineService.buildContextPack({
      sessionId: 'workspace-memory-disabled',
      userMessage: 'How should I verify this?',
      projectContext: { name: 'demo', rootPath: root },
      memoryPolicy: 'disabled',
    });
    expect(disabled.items.some((item) => item.kind === 'memory')).toBe(false);
  });

  it('selects one rules directory independently of memory and cites its files', async () => {
    const { contextEngineService } = await import('../../electron/modules/context-engine/service');
    const root = await tempRoot();
    await mkdir(join(root, '.oria'));
    await writeFile(join(root, '.oria', 'memory.md'), 'Primary memory');
    await mkdir(join(root, '.newcc', 'rules'), { recursive: true });
    await writeFile(join(root, '.newcc', 'rules', 'legacy.md'), 'Legacy rule');
    const loadRules = async () => {
      const pack = await contextEngineService.buildContextPack({
        sessionId: 'workspace-rules',
        userMessage: 'Read project instructions.',
        projectContext: { name: 'demo', rootPath: root },
      });
      return pack.items.filter((item) => item.id.startsWith('project-rule:'));
    };
    expect(await loadRules()).toMatchObject([
      { content: 'Legacy rule', source: join(root, '.newcc', 'rules', 'legacy.md') },
    ]);
    await mkdir(join(root, '.oria', 'rules'));
    expect(await loadRules()).toEqual([]);
    await writeFile(join(root, '.oria', 'rules', 'primary.md'), 'Primary rule');
    expect(await loadRules()).toMatchObject([
      { content: 'Primary rule', source: join(root, '.oria', 'rules', 'primary.md') },
    ]);
  });

  it('uses legacy userData memory only as a gated one-way migration input', async () => {
    const { contextEngineService } = await import('../../electron/modules/context-engine/service');
    const root = await tempRoot();
    const legacyPath = join(electronMock.userDataPath, 'memory', 'memories.json');
    tempDirs.push(join(electronMock.userDataPath, 'memory'));
    await mkdir(join(electronMock.userDataPath, 'memory'), { recursive: true });
    await writeFile(
      legacyPath,
      JSON.stringify({
        version: 3,
        items: [
          {
            id: 'legacy-context-item',
            scope: 'project',
            projectId: root,
            kind: 'convention',
            text: 'Legacy memory migrates exactly once.',
            source: 'extracted',
            salience: 0.9,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      })
    );

    const disabled = await contextEngineService.buildContextPack({
      sessionId: 'legacy-memory-disabled',
      userMessage: 'Do not recall memory.',
      projectContext: { name: 'demo', rootPath: root },
      memoryPolicy: 'disabled',
    });
    expect(disabled.items.some((item) => item.kind === 'memory')).toBe(false);
    await expect(readFile(legacyPath, 'utf-8')).resolves.toContain('legacy-context-item');

    const enabled = await contextEngineService.buildContextPack({
      sessionId: 'legacy-memory-enabled',
      userMessage: 'Recall memory.',
      projectContext: { name: 'demo', rootPath: root },
      memoryPolicy: 'proposal',
    });
    expect(enabled.items.find((item) => item.kind === 'memory')).toMatchObject({
      content: expect.stringContaining('Legacy memory migrates exactly once.'),
      source: join(root, '.oria', 'memory.md'),
    });
    await expect(readFile(legacyPath, 'utf-8')).rejects.toThrow();
  });

  it('omits session-derived context when Agent Core owns canonical history', async () => {
    const { databaseService } = await import('../../electron/services/database');
    const { contextEngineService } = await import('../../electron/modules/context-engine/service');

    await databaseService.createSession({
      id: 'native-history-owner',
      title: 'Native history owner',
      description: '',
      mode: 'code',
    });
    await databaseService.createMessage({
      id: 'native-history-message',
      session_id: 'native-history-owner',
      role: 'user',
      content: 'This persisted message belongs to Agent Core.',
      created_at: new Date().toISOString(),
    });

    const pack = await contextEngineService.buildContextPack({
      sessionId: 'native-history-owner',
      userMessage: 'Current request is passed as the model user message.',
      includeSessionHistory: false,
      includeActiveRequest: false,
    });

    expect(pack.items.some((item) => item.kind === 'history')).toBe(false);
    expect(pack.items.some((item) => item.kind === 'compact-summary')).toBe(false);
    expect(pack.items.some((item) => item.kind === 'tool-digest')).toBe(false);
    expect(pack.items.some((item) => item.kind === 'active-request')).toBe(false);
  });

  it('binds each context snapshot to the runtime model used for that run', async () => {
    const { contextEngineService } = await import('../../electron/modules/context-engine/service');

    const pack = await contextEngineService.buildContextPack({
      sessionId: 'deepseek-runtime-context',
      userMessage: 'Use the active model context.',
      model: {
        providerId: 'deepseek',
        modelId: 'deepseek-v4-flash',
        contextWindowTokens: 1_000_000,
        contextWindowSource: 'built-in-catalog',
      },
    });

    expect(pack.model).toEqual({
      providerId: 'deepseek',
      modelId: 'deepseek-v4-flash',
      contextWindowTokens: 1_000_000,
      contextWindowSource: 'built-in-catalog',
    });
    expect(pack.budget.budgetTokens).toBe(950_000);
  });

  it('builds side-chat context from the parent session while keeping the active request scoped to the side chat', async () => {
    const { databaseService } = await import('../../electron/services/database');
    const { contextEngineService } = await import('../../electron/modules/context-engine/service');

    await databaseService.createSession({
      id: 'parent-session',
      title: 'Parent',
      description: '',
      mode: 'code',
    });
    await databaseService.createSession({
      id: 'side-session',
      title: 'Side',
      description: '',
      mode: 'side-chat',
    });
    await databaseService.createMessage({
      id: 'parent-user',
      session_id: 'parent-session',
      role: 'user',
      content: 'Parent asks about external gateway terminal handling.',
    });
    await databaseService.createMessage({
      id: 'parent-assistant',
      session_id: 'parent-session',
      role: 'assistant',
      content: 'Parent answer mentions terminal/output and terminal/kill.',
    });
    await databaseService.createMessage({
      id: 'side-stale',
      session_id: 'side-session',
      role: 'user',
      content: 'This older side-chat text should not become inherited context.',
    });
    await databaseService.createToolDigest({
      id: 'digest-parent',
      session_id: 'parent-session',
      run_id: 'run-parent',
      step_id: 'step-terminal',
      tool_name: 'shell.run',
      status: 'complete',
      digest: 'Tool: shell.run\nStatus: complete\nResult: terminal kill verified',
    });

    const pack = await contextEngineService.buildContextPack({
      sessionId: 'side-session',
      parentSessionId: 'parent-session',
      parentTitle: 'Parent thread',
      mode: 'side-chat',
      userMessage: 'Side question: summarize the parent terminal behavior.',
      budgetTokens: 12000,
    });

    const boundary = pack.items.find((item) => item.id === 'system:side-chat-boundary');
    const history = pack.items.find((item) => item.id === 'history:recent');
    const digest = pack.items.find((item) => item.id === 'tool-digest:digest-parent');
    const activeRequest = pack.items.find((item) => item.id === 'active:user-request');

    expect(boundary?.content).toContain(
      'Only the active side-chat question is a live instruction.'
    );
    expect(boundary?.target).toMatchObject({ type: 'session', sessionId: 'parent-session' });
    expect(history?.content).toContain('Parent asks about external gateway terminal handling.');
    expect(history?.content).not.toContain(
      'This older side-chat text should not become inherited context.'
    );
    expect(digest?.target).toMatchObject({
      type: 'tool',
      sessionId: 'parent-session',
      toolDigestId: 'digest-parent',
      runId: 'run-parent',
      stepId: 'step-terminal',
    });
    expect(activeRequest?.content).toBe('Side question: summarize the parent terminal behavior.');
    expect(activeRequest?.target).toMatchObject({
      type: 'current-turn',
      sessionId: 'side-session',
    });
  });

  it('keeps excluded non-locked items excluded after threshold compaction rebuilds the context pack', async () => {
    const { databaseService } = await import('../../electron/services/database');
    const { contextEngineService } = await import('../../electron/modules/context-engine/service');

    await databaseService.createSession({
      id: 'controlled-session',
      title: 'Controlled',
      description: '',
      mode: 'code',
    });

    for (let index = 0; index < 14; index += 1) {
      await databaseService.createMessage({
        id: `controlled-message-${index}`,
        session_id: 'controlled-session',
        role: index % 2 === 0 ? 'user' : 'assistant',
        content: `Long context message ${index}: ${'budget pressure '.repeat(60)}`,
      });
    }

    const pack = await contextEngineService.buildContextPack({
      sessionId: 'controlled-session',
      userMessage: 'Use the remaining context.',
      budgetTokens: 800,
      contextControls: {
        excludedItemIds: ['history:recent'],
      },
    });

    expect(pack.compaction?.status).toMatch(/created|existing/);
    expect(pack.items.find((item) => item.id === 'history:recent')).toBeUndefined();
    expect(pack.items.find((item) => item.id === 'system:context-policy')).toBeDefined();
    expect(pack.items.find((item) => item.id === 'active:user-request')).toBeDefined();
  });

  it('records concise tool digests and injects them into the next context pack with jump metadata', async () => {
    const { databaseService } = await import('../../electron/services/database');
    const { contextEngineService } = await import('../../electron/modules/context-engine/service');

    await databaseService.createSession({
      id: 'tool-digest-session',
      title: 'Tool digest',
      description: '',
      mode: 'code',
    });

    const rawResult = [
      'updated src/App.tsx',
      '+10 insertions',
      '-2 deletions',
      'success: filesystem write completed',
      'raw-noise '.repeat(1200),
      'RAW_TAIL_SHOULD_NOT_ENTER_CONTEXT',
    ].join('\n');

    const digest = await contextEngineService.recordToolDigest({
      sessionId: 'tool-digest-session',
      runId: 'run-tool-digest',
      stepId: 'step-write',
      toolName: 'filesystem.write',
      status: 'complete',
      input: { path: 'src/App.tsx', content: 'export function App() {}' },
      rawResult,
    });

    const pack = await contextEngineService.buildContextPack({
      sessionId: 'tool-digest-session',
      userMessage: 'Continue from the last file write.',
      budgetTokens: 12000,
    });

    const item = pack.items.find((candidate) => candidate.id === `tool-digest:${digest?.id}`);

    expect(digest?.digest).toContain('Tool: filesystem.write');
    expect(digest?.digest).toContain('Status: complete');
    expect(digest?.digest).toContain('Target: src/App.tsx');
    expect(item).toBeDefined();
    expect(item?.kind).toBe('tool-digest');
    expect(item?.content).toContain('Tool: filesystem.write');
    expect(item?.content).toContain('Important lines:');
    expect(item?.content).toContain('updated src/App.tsx');
    expect(item?.content).not.toContain('RAW_TAIL_SHOULD_NOT_ENTER_CONTEXT');
    expect(item?.target).toMatchObject({
      type: 'tool',
      sessionId: 'tool-digest-session',
      toolDigestId: digest?.id,
      runId: 'run-tool-digest',
      stepId: 'step-write',
    });
    expect(item?.estimatedTokens).toBeLessThan(900);
  });

  it('adds a safe metadata placeholder for non-text attachments', async () => {
    const { contextEngineService } = await import('../../electron/modules/context-engine/service');
    const root = await tempRoot();
    const attachmentPath = join(root, 'capture.png');
    await writeFile(attachmentPath, PNG);

    const pack = await contextEngineService.buildContextPack({
      sessionId: 'attachment-context-session',
      userMessage: 'What is in the attached screenshot?',
      attachmentPaths: [attachmentPath],
      budgetTokens: 12000,
    });

    const item = pack.items.find(
      (candidate) => candidate.id === `file:attachment:${attachmentPath}`
    );

    expect(item?.title).toBe('Attached file: capture.png');
    expect(item?.content).toContain(`Attached file path: ${attachmentPath}`);
    expect(item?.content).toContain('[image attachment: capture.png, 800×600, image/png, 24 B]');
    expect(item?.content).not.toContain('IHDR');
  });

  it('resolves store-backed attachment ids without requiring a filesystem path', async () => {
    const { contextEngineService } = await import('../../electron/modules/context-engine/service');
    const { getLocalAttachmentStore, resetLocalAttachmentStoreForTests } =
      await import('../../electron/modules/attachments');
    resetLocalAttachmentStoreForTests();
    await rm(join(electronMock.userDataPath, 'attachments'), { recursive: true, force: true });
    const ref = await getLocalAttachmentStore().put(PNG, 'stored-capture.png');

    const pack = await contextEngineService.buildContextPack({
      sessionId: 'stored-attachment-context-session',
      userMessage: 'Use the attached screenshot.',
      attachmentPaths: [ref.id],
      budgetTokens: 12000,
    });

    const item = pack.items.find((candidate) => candidate.id === `attachment:stored:${ref.id}`);

    expect(item?.title).toBe('Attached file: stored-capture.png');
    expect(item?.source).toBe(ref.id);
    expect(item?.content).toContain(`Stored attachment id: ${ref.id}`);
    expect(item?.content).toContain(
      '[image attachment: stored-capture.png, 800×600, image/png, 24 B]'
    );
    expect(item?.content).not.toContain('Attached file path:');
  });
});
