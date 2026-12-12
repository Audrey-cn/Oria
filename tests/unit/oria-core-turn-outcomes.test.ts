import { describe, expect, it } from 'vitest';

import type { AgentRunEvent } from '../../src/entities/run';
import { buildOriaCoreTurnOutcomeIndex } from '../../src/modules/oria-shell/model/oriaCoreTurnOutcomes';
import {
  buildOriaCoreActivitySnapshot,
  projectOriaCoreToolHistory,
} from '../../src/modules/oria-shell/model/oriaCoreActivityAdapter';

const structuredEvent: AgentRunEvent = {
  id: 'oria-core-tool:publish',
  sessionId: 'session-1',
  runId: 'oria-core:session-1',
  stepId: 'publish',
  eventType: 'run:step:complete',
  kind: 'tool',
  title: 'publish',
  status: 'complete',
  timestamp: new Date('2026-08-22T00:00:00.000Z'),
  turnItem: {
    itemId: 'publish-result',
    type: 'artifact',
    phase: 'complete',
    title: 'Published outputs',
    targets: [
      { type: 'file', value: '/tmp/hermes-report.md', title: 'Hermes report' },
      { type: 'url', value: 'https://example.com/hermes-report', title: 'Published report' },
    ],
  },
  diffSummary: {
    fileCount: 1,
    additions: 3,
    deletions: 1,
    hasChanges: true,
    files: [{ path: 'src/hermes.ts', kind: 'modified', additions: 3, deletions: 1 }],
  },
};

const messages = [
  {
    role: 'assistant' as const,
    content: 'Structured activity complete',
    timestamp: new Date('2026-08-22T00:00:01.000Z'),
  },
];

describe('Hermes turn outcomes', () => {
  it.each(['running', 'idle', 'complete'] as const)(
    'does not attach old structured or legacy HTML outputs after a new user message (%s)',
    (turnStatus) => {
      const index = buildOriaCoreTurnOutcomeIndex({
        sessionId: 'session-1',
        events: [structuredEvent],
        turnStatus,
        messages: [
          { role: 'user', content: 'Build trending', timestamp: new Date('2026-08-21T23:59:59Z') },
          {
            role: 'assistant',
            content: 'Created /tmp/trending.html',
            timestamp: new Date('2026-08-22T00:00:01Z'),
          },
          {
            role: 'user',
            content: 'What time is it?',
            timestamp: new Date('2026-08-22T00:00:02Z'),
          },
        ],
        streamingText: '',
        registeredArtifacts: [
          {
            id: 'old-html',
            sessionId: 'session-1',
            title: 'trending.html',
            versions: [{ content: 'Created /tmp/trending.html' }],
          },
        ],
      });
      expect(index.latest).toBeUndefined();
    }
  );

  it('keeps only current-turn events and gives successive user turns different outcome identities', () => {
    const firstUser = {
      role: 'user' as const,
      content: 'Publish',
      timestamp: new Date('2026-08-21T23:59:59Z'),
    };
    const nextUser = {
      role: 'user' as const,
      content: 'New output',
      timestamp: new Date('2026-08-22T00:00:02Z'),
    };
    const first = buildOriaCoreTurnOutcomeIndex({
      sessionId: 'session-1',
      events: [structuredEvent],
      turnStatus: 'complete',
      messages: [firstUser, ...messages],
      streamingText: '',
      registeredArtifacts: [],
    });
    const currentEvent = {
      ...structuredEvent,
      id: 'new-output',
      timestamp: new Date('2026-08-22T00:00:03Z'),
      turnItem: {
        itemId: 'new-output',
        type: 'artifact' as const,
        target: { type: 'file' as const, value: '/tmp/new.md' },
      },
    };
    const second = buildOriaCoreTurnOutcomeIndex({
      sessionId: 'session-1',
      events: [structuredEvent, currentEvent],
      turnStatus: 'running',
      messages: [firstUser, ...messages, nextUser],
      streamingText: '',
      registeredArtifacts: [],
    });
    expect(second.latest?.outputs.map((output) => output.value)).toEqual(['/tmp/new.md']);
    expect(second.latest?.runId).not.toBe(first.latest?.runId);
  });

  it('excludes tools already owned by an earlier assistant when their timestamp equals the new user timestamp', () => {
    const index = buildOriaCoreTurnOutcomeIndex({
      sessionId: 'session-1',
      events: [structuredEvent],
      turnStatus: 'running',
      messages: [
        { ...messages[0], runBlocks: [{ id: 'publish' }] },
        { role: 'user', content: 'New task', timestamp: structuredEvent.timestamp },
      ],
      streamingText: '',
      registeredArtifacts: [],
    });
    expect(index.latest).toBeUndefined();
  });

  it('keeps a current tool at the same timestamp as the user message', () => {
    const index = buildOriaCoreTurnOutcomeIndex({
      sessionId: 'session-1',
      events: [structuredEvent],
      turnStatus: 'running',
      messages: [{ role: 'user', content: 'Publish', timestamp: structuredEvent.timestamp }],
      streamingText: '',
      registeredArtifacts: [],
    });
    expect(index.latest?.outputs).toHaveLength(2);
  });

  it('uses existing turn ownership after older history is prepended and local history ordinals change', () => {
    const index = buildOriaCoreTurnOutcomeIndex({
      sessionId: 'session-1',
      events: [
        { ...structuredEvent, runId: 'oria-core:session-1:history-turn:1', timestamp: new Date(1) },
      ],
      turnStatus: 'idle',
      messages: [
        { role: 'user', content: 'Older loaded turn', timestamp: new Date(0) },
        { role: 'assistant', content: 'Earlier reply', timestamp: new Date(0) },
        { role: 'user', content: 'Publish', timestamp: new Date(2) },
        { ...messages[0], runBlocks: [{ id: 'publish' }] },
      ],
      streamingText: '',
      registeredArtifacts: [],
    });
    expect(index.latest?.outputs).toHaveLength(2);
  });

  it.each([true, false])(
    'scopes hydrated tools to their user turn even with missing timestamps (%s)',
    (withTimestamps) => {
      const stamp = withTimestamps ? { timestamp: '2026-08-22T00:00:00Z' } : {};
      const tools = projectOriaCoreToolHistory([
        { role: 'user', content: 'Build trending', ...stamp },
        {
          role: 'tool',
          content: '',
          toolId: 'old',
          toolName: 'write_file',
          toolArgs: { path: '/tmp/trending.html' },
          toolStatus: 'complete',
          ...stamp,
        },
        { role: 'assistant', content: 'Done', ...stamp },
        { role: 'user', content: 'Write a note', ...stamp },
        {
          role: 'tool',
          content: '',
          toolId: 'new',
          toolName: 'write_file',
          toolArgs: { path: '/tmp/note.md' },
          toolStatus: 'complete',
          ...stamp,
        },
        { role: 'assistant', content: 'Done', ...stamp },
      ]);
      const index = buildOriaCoreTurnOutcomeIndex({
        sessionId: 'session-1',
        events: buildOriaCoreActivitySnapshot('session-1', tools, []).events,
        turnStatus: 'idle',
        messages: [
          { role: 'user', content: 'Build trending', timestamp: new Date('2026-08-22T00:00:00Z') },
          { role: 'assistant', content: 'Done', timestamp: new Date('2026-08-22T00:00:00Z') },
          { role: 'user', content: 'Write a note', timestamp: new Date('2026-08-22T00:00:00Z') },
          { role: 'assistant', content: 'Done', timestamp: new Date('2026-08-22T00:00:00Z') },
        ],
        streamingText: '',
        registeredArtifacts: [],
      });
      expect(index.latest?.outputs.map((output) => output.value)).toEqual(['/tmp/note.md']);
    }
  );

  it('keeps structured outputs non-terminal while the turn is streaming', () => {
    const index = buildOriaCoreTurnOutcomeIndex({
      sessionId: 'session-1',
      events: [structuredEvent],
      turnStatus: 'running',
      messages,
      streamingText: 'Structured activity',
      registeredArtifacts: [],
    });

    expect(index.latest).toMatchObject({ status: 'running' });
    expect(index.latest?.outputs).toHaveLength(2);
    expect(index.latest?.changes?.hasChanges).toBe(true);
  });

  it.each(['complete', 'idle'] as const)(
    'marks outputs terminal for %s turns, including hydrated history',
    (turnStatus) => {
      const index = buildOriaCoreTurnOutcomeIndex({
        sessionId: 'session-1',
        events: [structuredEvent],
        turnStatus,
        messages,
        streamingText: '',
        registeredArtifacts: [],
      });

      expect(index.latest).toMatchObject({ status: 'complete' });
      expect(index.latest?.outputs.map(({ value }) => value)).toEqual([
        '/tmp/hermes-report.md',
        'https://example.com/hermes-report',
      ]);
    }
  );
});
