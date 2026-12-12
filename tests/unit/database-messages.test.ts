import { describe, expect, it, vi } from 'vitest';
import type { ChatMessageDB } from '@electron/services/database-types';
import { normalizeLegacyMessageRows } from '@electron/services/message-normalization';
import {
  normalizeCanonicalAssistantText,
  persistCanonicalAssistantMessage,
} from '@electron/modules/agent-bridge/canonical-assistant-response';

const databaseTestState = vi.hoisted(() => ({
  userDataPath: `/tmp/new-cc-messages-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
}));

vi.mock('electron', () => ({
  app: {
    getPath: () => databaseTestState.userDataPath,
    whenReady: () => Promise.resolve(),
  },
}));

function row(overrides: Partial<ChatMessageDB>): ChatMessageDB {
  return {
    id: overrides.id ?? 'message-1',
    session_id: overrides.session_id ?? 'session-1',
    role: overrides.role ?? 'user',
    content: overrides.content ?? 'same prompt',
    timestamp: overrides.timestamp ?? '2026-07-22T12:00:00.000Z',
    tool_call: overrides.tool_call,
    plan_steps: overrides.plan_steps,
    source: overrides.source,
  };
}

describe('DatabaseService messages', () => {
  it('treats an identical message id replay as idempotent and rejects conflicts', async () => {
    const { databaseService } = await import('@electron/services/database');
    await databaseService.createSession({
      id: 'idempotent-session',
      title: 'Idempotent messages',
      description: '',
      mode: 'chat',
    });
    const message = {
      id: 'canonical-message',
      session_id: 'idempotent-session',
      role: 'user' as const,
      content: 'one canonical prompt',
    };

    await databaseService.createMessage(message);
    await databaseService.createMessage(message);

    expect(await databaseService.getMessagesBySessionId('idempotent-session')).toHaveLength(1);
    await expect(
      databaseService.createMessage({ ...message, content: 'conflicting replay' })
    ).rejects.toThrow(/conflicting message id/i);
  });

  it('persists response-policy output as the one canonical assistant row', async () => {
    const { databaseService } = await import('@electron/services/database');
    await databaseService.createSession({
      id: 'canonical-response-session',
      title: 'Canonical response',
      description: '',
      mode: 'plan',
    });
    const raw = JSON.stringify({
      kind: 'plan',
      summary: 'Fix the stream',
      steps: [{ description: 'Inspect events' }, { description: 'Verify persistence' }],
    });
    const canonical = normalizeCanonicalAssistantText(raw, 'plan');
    const message = {
      id: 'assistant-policy',
      session_id: 'canonical-response-session',
      role: 'assistant' as const,
      content: canonical.content,
      source: 'newcc-native',
    };

    await databaseService.createMessage(message);
    await databaseService.createMessage(message);

    const rows = await databaseService.getMessagesBySessionId('canonical-response-session');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'assistant-policy', content: canonical.content });
    expect(rows[0].content).not.toBe(raw);
    expect(rows[0].content).toContain('Inspect events');
  });

  it('bounds assistant persistence retries without reclassifying the run', async () => {
    const createMessage = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('database busy'))
      .mockResolvedValueOnce();
    const wait = vi.fn(async () => undefined);

    await expect(
      persistCanonicalAssistantMessage(
        { createMessage },
        {
          id: 'assistant-retry',
          session_id: 'session-1',
          role: 'assistant',
          content: 'Completed response',
        },
        wait
      )
    ).resolves.toBe(true);
    expect(createMessage).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledWith(25);
  });
});

describe('normalizeLegacyMessageRows', () => {
  it('maps the legacy Cline source to the native New CC source during hydration', () => {
    const [message] = normalizeLegacyMessageRows([
      row({
        id: 'legacy-assistant',
        role: 'assistant',
        content: 'Persisted response',
        source: 'cline-sdk',
      }),
    ]);

    expect(message?.source).toBe('newcc-native');
  });

  it('collapses only a known item/non-item dual-writer pair and keeps richer metadata', () => {
    const normalized = normalizeLegacyMessageRows([
      row({ id: 'renderer-user', timestamp: '2026-07-22T12:00:00.000Z' }),
      row({ id: 'item_core-user', timestamp: '2026-07-22T12:00:00.400Z' }),
      row({
        id: 'item_core-assistant',
        role: 'assistant',
        content: 'same answer',
        timestamp: '2026-07-22T12:00:03.000Z',
      }),
      row({
        id: 'renderer-assistant',
        role: 'assistant',
        content: 'same answer',
        timestamp: '2026-07-22T12:00:03.100Z',
        source: 'newcc-native',
      }),
    ]);

    expect(normalized.map((message) => message.id)).toEqual([
      'renderer-user',
      'renderer-assistant',
    ]);
    expect(normalized[1].source).toBe('newcc-native');
  });

  it('preserves legitimate repeated prompts with ordinary ids or a wider time gap', () => {
    const normalized = normalizeLegacyMessageRows([
      row({ id: 'ordinary-1', timestamp: '2026-07-22T12:00:00.000Z' }),
      row({ id: 'ordinary-2', timestamp: '2026-07-22T12:00:00.100Z' }),
      row({ id: 'renderer-later', timestamp: '2026-07-22T12:00:04.000Z' }),
      row({ id: 'item_core-later', timestamp: '2026-07-22T12:00:07.000Z' }),
    ]);

    expect(normalized).toHaveLength(4);
  });

  it('collapses interleaved legacy pairs within each role and content sequence', () => {
    const normalized = normalizeLegacyMessageRows([
      row({ id: 'renderer-user', content: 'prompt' }),
      row({ id: 'renderer-assistant', role: 'assistant', content: 'answer' }),
      row({ id: 'item_core-user', content: 'prompt', timestamp: '2026-07-22T12:00:00.300Z' }),
      row({
        id: 'item_core-assistant',
        role: 'assistant',
        content: 'answer',
        timestamp: '2026-07-22T12:00:00.400Z',
      }),
    ]);

    expect(normalized.map((message) => message.id)).toEqual([
      'renderer-user',
      'renderer-assistant',
    ]);
  });

  it('collapses a known legacy pair that differs only by response-policy whitespace', () => {
    const normalized = normalizeLegacyMessageRows([
      row({
        id: 'item_core-assistant',
        role: 'assistant',
        content: 'Result:\n\n**1. Inspect**  Details here.',
      }),
      row({
        id: 'renderer-assistant',
        role: 'assistant',
        content: 'Result:\n\n**1. Inspect** Details here.',
        timestamp: '2026-07-22T12:00:00.200Z',
        source: 'newcc-native',
      }),
    ]);

    expect(normalized).toEqual([
      expect.objectContaining({ id: 'renderer-assistant', source: 'newcc-native' }),
    ]);
  });
});
