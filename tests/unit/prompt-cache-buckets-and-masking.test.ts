import { encodingForModel } from 'js-tiktoken';
import { describe, expect, it, vi } from 'vitest';
import {
  buildMemoryStarmapManifest,
  buildPromptCacheBuckets,
  freezePromptPrefix,
  maskStaleToolObservations,
} from '../../electron/modules/context-engine/promptCacheBuckets';
import { classifyUserFacingError } from '../../src/shared/lib/guidedErrorRecovery';

const database = vi.hoisted(() => ({
  getMessagesBySessionId: vi.fn(),
  getToolDigestsBySessionId: vi.fn(),
  getContextSummariesBySessionId: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../electron/services/database', () => ({ databaseService: database }));
vi.mock('electron', () => ({ app: {} }));

describe('context-engine integration', () => {
  it('renders the dynamic pointer and metadata immediately before the active request', async () => {
    const { contextEngineService } = await import('../../electron/modules/context-engine/service');
    const pack = await contextEngineService.buildContextPack({
      sessionId: 'lane-3',
      userMessage: 'Continue from here.',
      includeSessionHistory: false,
      budgetTokens: 12000,
      promptContext: {
        session: { projectSummary: 'Session project summary' },
        activeRpeStep: 'verify',
        memoryNotes: [{ id: 'n-1', title: 'Lane 3 note', links: [] }],
      },
    });
    const rendered = contextEngineService.renderContextPack(pack);
    const stableAt = rendered.indexOf('Session project summary');
    const liveAt = rendered.indexOf('Current timestamp:');
    const requestAt = rendered.indexOf('Continue from here.');
    expect(stableAt).toBeGreaterThan(rendered.indexOf('Use this context pack'));
    expect(liveAt).toBeGreaterThan(stableAt);
    expect(requestAt).toBeGreaterThan(liveAt);
    expect(rendered.slice(liveAt, requestAt)).toContain('Active RPE step: verify');
    expect(rendered.slice(liveAt, requestAt)).toContain('Lane 3 note');
  });

  it('ages stored digests by user turns and preserves the recent stored digest', async () => {
    const { contextEngineService } = await import('../../electron/modules/context-engine/service');
    database.getMessagesBySessionId.mockResolvedValue(
      Array.from({ length: 5 }, (_, index) => ({
        role: 'user',
        content: `Past request ${index + 1}`,
        timestamp: `2026-12-04T00:0${index + 1}:00.000Z`,
      }))
    );
    const stored = {
      session_id: 'lane-3',
      tool_name: 'shell',
      status: 'error',
      input_json: '{"path":"src/app.ts"}',
      raw_result: 'Booting\n' + 'verbose line\n'.repeat(100) + 'Tests failed: 2\nExit code: 7',
      digest: 'Previously persisted digest',
    };
    database.getToolDigestsBySessionId.mockResolvedValue([
      { ...stored, id: 'recent', created_at: '2026-12-04T00:02:30.000Z' },
      { ...stored, id: 'old', created_at: '2026-12-04T00:01:30.000Z' },
    ]);
    const pack = await contextEngineService.buildContextPack({
      sessionId: 'lane-3',
      userMessage: 'Continue from here.',
      budgetTokens: 12000,
    });
    expect(pack.items.find((item) => item.id === 'tool-digest:recent')?.content).toBe(
      stored.digest
    );
    expect(pack.items.find((item) => item.id === 'tool-digest:old')?.content).toBe(
      'Tool: shell\nFile: src/app.ts | Exit status: 7\nOutcome: Tests failed: 2'
    );
  });
});

describe('prompt cache buckets', () => {
  it('freezes an independent prefix with canonical tool and schema ordering', () => {
    const write = {
      name: 'write',
      description: 'Write a file',
      inputSchema: { type: 'object', properties: { z: { type: 'string' }, a: { type: 'number' } } },
    };
    const read = { name: 'read', description: 'Read a file', inputSchema: { type: 'object' } };
    const prefix = freezePromptPrefix('Core rules', [write, read]);
    const reordered = freezePromptPrefix('Core rules', [
      read,
      {
        ...write,
        inputSchema: {
          properties: { a: { type: 'number' }, z: { type: 'string' } },
          type: 'object',
        },
      },
    ]);

    expect(prefix.tools.map((tool) => tool.name)).toEqual(['read', 'write']);
    expect(JSON.stringify(prefix)).toBe(JSON.stringify(reordered));
    write.inputSchema.properties.z.type = 'integer';
    expect(JSON.stringify(prefix)).toBe(JSON.stringify(reordered));
    expect(Object.isFrozen(prefix.tools[1].inputSchema.properties)).toBe(true);
  });

  it('keeps the two leading buckets stable across changes in live context', () => {
    const prefix = freezePromptPrefix('Core rules', []);
    const session = {
      persona: 'Engineering companion',
      durablePreferences: 'Use focused tests',
      projectSummary: 'Desktop workbench',
    };
    const before = buildPromptCacheBuckets(prefix, session, {
      timestamp: '2026-12-04T00:00:00Z',
      gitStatus: ' M src/app.ts',
      activeRpeStep: 'step-1',
    });
    const after = buildPromptCacheBuckets(prefix, session, {
      timestamp: '2026-12-04T00:01:00Z',
      gitStatus: 'Clean',
      activeRpeStep: 'step-2',
      memoryNotes: [{ id: 'note-1', title: 'Workspace conventions', links: ['note-2'] }],
    });

    expect(after.bucket0).toBe(before.bucket0);
    expect(after.bucket1).toBe(before.bucket1);
    expect(after.bucket1).toContain('Engineering companion');
    expect(after.bucket1).toContain('Use focused tests');
    expect(after.bucket1).toContain('Desktop workbench');
    expect(after.bucket2).toContain('2026-12-04T00:01:00Z');
    expect(after.bucket2).toContain('Clean');
    expect(after.bucket2).toContain('step-2');
    expect(after.bucket2).toContain('Workspace conventions');
    expect(before.bucket2).not.toEqual(after.bucket2);
  });

  it('fits complete index rows into 300 model tokens, including multilingual metadata', () => {
    const notes = Array.from({ length: 80 }, (_, index) => ({
      id: `note-${index}`,
      title: `缓存规则 🧭 プロジェクト ${index}`,
      links: ['related-1', 'related-2'],
      body: 'Private full note',
    }));
    const manifest = buildMemoryStarmapManifest([
      { id: 'oversized', title: '😀'.repeat(1200), links: [] },
      ...notes,
    ]);
    const count = encodingForModel('gpt-4o').encode(manifest, [], []).length;

    expect(count).toBeGreaterThan(250);
    expect(count).toBeLessThanOrEqual(300);
    expect(manifest).not.toContain('Private full note');
    expect(manifest).not.toContain('oversized');
    const rows = manifest
      .split('\n')
      .slice(1)
      .map((row) => JSON.parse(row));
    expect(rows[0]).toEqual({ id: 'note-0', title: notes[0].title, links: notes[0].links });
    expect(rows.length).toBeLessThan(notes.length);
  });
});

describe('tool observation masking', () => {
  it('masks only oversized results more than four user turns old', () => {
    const longOutput = 'Booting\r\n' + 'verbose log entry\n'.repeat(90) + 'Tests failed: 2';
    const observations = [
      { turn: 1, toolName: 'shell', filePath: 'src/app.ts', exitCode: 1, output: longOutput },
      { turn: 1, toolName: 'read', output: 'x'.repeat(800) },
      { turn: 2, toolName: 'shell', output: longOutput },
      { turn: 6, toolName: 'read', output: longOutput },
    ];

    const masked = maskStaleToolObservations(observations, 6);
    expect(masked[0].output.split('\n')).toEqual([
      'Tool: shell',
      'File: src/app.ts | Exit status: 1',
      'Outcome: Tests failed: 2',
    ]);
    expect(masked.slice(1)).toEqual(observations.slice(1));
    expect(masked[2]).toBe(observations[2]);
    expect(observations[0].output).toBe(longOutput);
  });

  it('honors an explicit age threshold and preserves attached metadata', () => {
    const image = { id: 'attachment' };
    const recent = { turn: 2, toolName: 'read', output: 'dump '.repeat(200), image };
    const [masked] = maskStaleToolObservations([recent], 3, 0);
    expect(masked.image).toBe(image);
    expect(masked.output.split('\n')).toHaveLength(3);
    expect(masked.output.length).toBeLessThan(recent.output.length);
  });
});

describe('guided error recovery', () => {
  it.each<unknown>([
    'OriaCoreRestError: Hermes REST request /api/skills timed out after 30000ms',
    { code: 'CACHE_MISS', message: 'Background hub fetch returned no cached entry' },
    'Background hub fetch miss',
    'Gateway reconnecting',
  ])('uses cached data silently for %j', (error) => {
    expect(classifyUserFacingError(error, 'en')).toEqual({
      severity: 'silent',
      fallback: 'use_cache',
    });
  });

  it.each([
    [
      { status: 401, message: 'OriaCoreRestError: timeout\n at /private/app.ts:1' },
      'open_model_settings',
    ],
    [{ code: 'invalid_api_key' }, 'open_model_settings'],
    [new Error('fetch failed', { cause: { code: 'ECONNREFUSED' } }), 'check_network'],
    [{ statusCode: 403, message: 'permission denied' }, 'open_permissions'],
    ['OriaCoreRestError: Hermes REST request /api/models failed (429)', 'retry'],
    ['Unexpected exception\n    at fn (/private/app.ts:1)', 'retry'],
  ])('returns clean actionable copy for %j', (error, action) => {
    const result = classifyUserFacingError(error, 'en');
    expect(result).toMatchObject({
      severity: 'guided_action',
      action,
      message: expect.any(String),
    });
    if (result.severity !== 'guided_action') throw new Error('Expected guided recovery');
    expect(result.message).not.toMatch(/\n|OriaCoreRestError|ECONNREFUSED|\/private\/|\/api\//);
  });

  it('uses Chinese recovery copy for regional Chinese locales', () => {
    expect(classifyUserFacingError('missing permission', 'zh-CN')).toEqual({
      severity: 'guided_action',
      message: '此操作需要额外权限。请在权限设置中授权后重试。',
      action: 'open_permissions',
    });
  });
});
