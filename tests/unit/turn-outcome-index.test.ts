import { describe, expect, it } from 'vitest';
import type { AgentRunEvent } from '../../src/entities/run';
import type { ArtifactRecord } from '../../src/modules/chat-shell/model/artifact-registry';
import { buildThreeStreamState } from '../../src/modules/chat-shell/model/turnItemTypes';
import { buildTurnOutcomeIndex, isTerminalTurnOutcome } from '../../src/entities/run';

const at = (seconds: number) => new Date(`2026-08-22T00:00:${String(seconds).padStart(2, '0')}Z`);

function event(
  input: Partial<AgentRunEvent> & Pick<AgentRunEvent, 'id' | 'kind' | 'title'>
): AgentRunEvent {
  return {
    sessionId: 'session-1',
    runId: 'run-1',
    status: 'complete',
    timestamp: at(1),
    ...input,
  };
}

describe('turn outcome index', () => {
  it('indexes target-only file and URL artifacts without reading prose', () => {
    const events: AgentRunEvent[] = [
      event({
        id: 'file-target',
        kind: 'artifact',
        title: 'Report',
        timestamp: at(1),
        turnItem: {
          itemId: 'item-file',
          type: 'artifact',
          phase: 'complete',
          status: 'complete',
          target: { type: 'file', value: '/tmp/report.pdf', title: 'Report' },
        },
      }),
      event({
        id: 'url-artifact',
        kind: 'artifact',
        title: 'Published site',
        timestamp: at(2),
        turnItem: {
          itemId: 'item-url',
          type: 'artifact',
          phase: 'complete',
          status: 'complete',
          artifacts: [
            {
              id: 'site-output',
              type: 'url',
              title: 'Published site',
              target: { type: 'url', value: 'https://example.test/site' },
            },
          ],
        },
      }),
      event({
        id: 'run-complete',
        eventType: 'run:complete',
        kind: 'complete',
        title: 'Completed',
        timestamp: at(3),
      }),
    ];

    const index = buildTurnOutcomeIndex({
      sessionId: 'session-1',
      events,
      turnItems: buildThreeStreamState([]),
      registeredArtifacts: [],
    });

    expect(index.latest?.outputs).toEqual([
      expect.objectContaining({
        id: 'item-file:target:0',
        kind: 'file',
        value: '/tmp/report.pdf',
        title: 'Report',
        source: 'structured',
      }),
      expect.objectContaining({
        id: 'site-output',
        kind: 'url',
        value: 'https://example.test/site',
        title: 'Published site',
        source: 'structured',
      }),
    ]);
    expect(index.latest?.status).toBe('complete');
    expect(isTerminalTurnOutcome(index.latest)).toBe(true);
  });

  it('dedupes lower-confidence prose when a structured artifact has the same identity', () => {
    const index = buildTurnOutcomeIndex({
      sessionId: 'session-1',
      events: [
        event({
          id: 'structured-file',
          kind: 'artifact',
          title: 'Report',
          turnItem: {
            itemId: 'item-file',
            type: 'artifact',
            target: { type: 'file', value: '/tmp/report.pdf', title: 'Report' },
          },
        }),
        event({
          id: 'run-complete',
          eventType: 'run:complete',
          kind: 'complete',
          title: 'Completed',
          timestamp: at(2),
        }),
      ],
      turnItems: buildThreeStreamState([]),
      registeredArtifacts: [],
      legacyContent: 'Saved: /tmp/report.pdf',
    });

    expect(index.latest?.outputs).toEqual([
      expect.objectContaining({
        kind: 'file',
        value: '/tmp/report.pdf',
        source: 'structured',
      }),
    ]);
  });

  it('records the latest diff summary as one change artifact', () => {
    const index = buildTurnOutcomeIndex({
      sessionId: 'session-1',
      events: [
        event({
          id: 'diff-step',
          eventType: 'run:diff',
          kind: 'diff',
          title: 'File changes',
          diffSummary: {
            fileCount: 2,
            additions: 12,
            deletions: 4,
            hasChanges: true,
            reviewRequired: true,
            reviewStatus: 'pending',
            files: [
              { path: 'src/A.ts', kind: 'modified', additions: 8, deletions: 4 },
              { path: 'src/B.ts', kind: 'added', additions: 4, deletions: 0 },
            ],
          },
        }),
        event({
          id: 'run-complete',
          eventType: 'run:complete',
          kind: 'complete',
          title: 'Completed',
          timestamp: at(2),
        }),
      ],
      turnItems: buildThreeStreamState([]),
      registeredArtifacts: [],
    });

    expect(index.latest?.changes).toMatchObject({
      fileCount: 2,
      additions: 12,
      deletions: 4,
      stepIds: ['diff-step'],
    });
  });

  it('projects registered code artifacts and terminal cancellation', () => {
    const registeredArtifact: ArtifactRecord = {
      createdAt: at(1).getTime(),
      id: 'session-1:demo',
      kind: 'html',
      language: 'html',
      sessionId: 'session-1',
      slug: 'demo',
      title: 'Demo page',
      updatedAt: at(2).getTime(),
      versions: [{ content: '<html></html>', createdAt: at(2).getTime(), hash: 'hash-1' }],
    };
    const index = buildTurnOutcomeIndex({
      sessionId: 'session-1',
      events: [
        event({
          id: 'run-start',
          eventType: 'run:start',
          kind: 'run',
          title: 'Started',
          status: 'running',
        }),
        event({
          id: 'run-cancelled',
          eventType: 'run:cancelled',
          kind: 'complete',
          title: 'Cancelled',
          executionStatus: 'interrupted',
          timestamp: at(3),
        }),
      ],
      turnItems: buildThreeStreamState([]),
      registeredArtifacts: [registeredArtifact],
      legacyContent: 'Generated artifact:\n```html\n<html></html>\n```',
    });

    expect(index.latest?.outputs).toContainEqual(
      expect.objectContaining({
        id: 'session-1:demo',
        kind: 'code',
        value: 'session-1:demo',
        source: 'registry',
      })
    );
    expect(index.latest?.status).toBe('cancelled');
    expect(isTerminalTurnOutcome(index.latest)).toBe(true);
  });

  it('does not attach a registered artifact from an older assistant turn', () => {
    const registeredArtifact: ArtifactRecord = {
      createdAt: at(1).getTime(),
      id: 'session-1:old-demo',
      kind: 'html',
      language: 'html',
      sessionId: 'session-1',
      slug: 'old-demo',
      title: 'Old demo',
      updatedAt: at(2).getTime(),
      versions: [
        { content: '<html>old artifact</html>', createdAt: at(2).getTime(), hash: 'old-hash' },
      ],
    };
    const index = buildTurnOutcomeIndex({
      sessionId: 'session-1',
      events: [
        event({
          id: 'run-complete',
          eventType: 'run:complete',
          kind: 'complete',
          title: 'Completed',
        }),
      ],
      turnItems: buildThreeStreamState([]),
      registeredArtifacts: [registeredArtifact],
      legacyContent: 'This turn generated only a report file.',
    });

    expect(index.latest?.outputs).not.toContainEqual(
      expect.objectContaining({ id: 'session-1:old-demo' })
    );
  });

  it('keeps explicit generated file and remote script parsing as legacy fallback', () => {
    const index = buildTurnOutcomeIndex({
      sessionId: 'session-1',
      events: [
        event({
          id: 'run-complete',
          eventType: 'run:complete',
          kind: 'complete',
          title: 'Completed',
        }),
      ],
      turnItems: buildThreeStreamState([]),
      registeredArtifacts: [],
      legacyContent:
        '文件位置：`/tmp/result.csv`\nGenerated script: https://downloads.example.test/setup.sh',
    });

    expect(index.latest?.outputs).toEqual([
      expect.objectContaining({ kind: 'file', value: '/tmp/result.csv', source: 'legacy-text' }),
      expect.objectContaining({
        kind: 'remote-file',
        value: 'https://downloads.example.test/setup.sh',
        source: 'legacy-text',
      }),
    ]);
  });

  it('uses the three-stream artifact index when an adapter exposes no target event', () => {
    const artifact = {
      id: 'artifact-report',
      sessionId: 'session-1',
      runId: 'run-1',
      type: 'artifact' as const,
      artifactType: 'file' as const,
      title: 'Report',
      value: '/tmp/three-stream-report.md',
      summary: 'Generated report',
      status: 'complete' as const,
      timestamp: at(1),
    };
    const index = buildTurnOutcomeIndex({
      sessionId: 'session-1',
      events: [
        event({
          id: 'run-complete',
          eventType: 'run:complete',
          kind: 'complete',
          title: 'Completed',
          timestamp: at(2),
        }),
      ],
      turnItems: buildThreeStreamState([artifact]),
      registeredArtifacts: [],
    });

    expect(index.latest?.outputs).toContainEqual({
      id: 'artifact-report',
      kind: 'file',
      value: '/tmp/three-stream-report.md',
      title: 'Report',
      summary: 'Generated report',
      source: 'structured',
    });
  });
});
