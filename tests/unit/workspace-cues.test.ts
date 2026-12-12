import { describe, expect, it } from 'vitest';
import type { AgentRunEvent } from '../../src/entities/run';
import { buildWorkspaceCues } from '../../src/modules/chat-shell/model/workspaceCues';
import type { ThreeStreamState } from '../../src/modules/chat-shell/model/turnItemTypes';
import {
  suggestAllPreviewUrls,
  suggestPreviewUrlFromWorkspace,
} from '../../src/modules/chat-shell/components/ChatShell.utils';
import type { TurnOutcomeIndex } from '../../src/entities/run';

const baseEvent = {
  id: 'event-1',
  sessionId: 'session-1',
  runId: 'run-1',
  stepId: 'step-1',
  order: 1,
  timestamp: new Date('2026-06-01T00:00:00Z'),
  status: 'complete',
} as const;

describe('workspace cues', () => {
  it('projects canonical outcomes before adapter-specific fallbacks', () => {
    const latest = {
      id: 'run-1',
      sessionId: 'session-1',
      runId: 'run-1',
      status: 'complete' as const,
      startedAt: new Date('2026-08-22T00:00:00Z'),
      updatedAt: new Date('2026-08-22T00:00:01Z'),
      outputs: [
        {
          id: 'file-1',
          kind: 'file' as const,
          value: '/tmp/report.pdf',
          title: 'Report',
          source: 'structured' as const,
        },
        {
          id: 'site-1',
          kind: 'url' as const,
          value: 'https://example.test/site',
          title: 'Published site',
          source: 'structured' as const,
        },
        {
          id: 'code-1',
          kind: 'code' as const,
          value: 'session-1:demo',
          title: 'Demo artifact',
          source: 'registry' as const,
        },
        {
          id: 'terminal-1',
          kind: 'terminal' as const,
          value: 'npm run build',
          title: 'Build',
          source: 'structured' as const,
        },
      ],
      changes: {
        fileCount: 1,
        additions: 4,
        deletions: 1,
        hasChanges: true,
        files: [{ path: 'src/App.tsx', kind: 'modified' as const, additions: 4, deletions: 1 }],
      },
    };
    const outcomeIndex: TurnOutcomeIndex = {
      all: [latest],
      byRunId: { 'run-1': latest },
      latest,
    };

    const cues = buildWorkspaceCues({
      outcomeIndex,
      fallbackUrls: ['https://example.test/site'],
      maxItems: 8,
    });

    expect(cues.map((cue) => `${cue.kind}:${cue.value}`)).toEqual([
      'file:/tmp/report.pdf',
      'url:https://example.test/site',
      'artifact:session-1:demo',
      'terminal:npm run build',
      'changes:run-1',
    ]);
    expect(cues.every((cue) => cue.source === 'outcome')).toBe(true);
  });

  it('never suggests the Electron renderer file as a user preview', () => {
    const rendererUrl =
      'file:///Applications/New CC.app/Contents/Resources/app.asar/out/renderer/index.html';

    expect(suggestPreviewUrlFromWorkspace({ fallbackUrl: rendererUrl })).toBe('');
    expect(suggestAllPreviewUrls({ fallbackUrl: rendererUrl })).toEqual([]);
  });

  it('prefers structured artifacts and falls back to detected URLs', () => {
    const turnItems: ThreeStreamState = {
      taskSop: [],
      mainOutput: [],
      artifactIndex: [
        {
          id: 'artifact-report',
          sessionId: 'session-1',
          type: 'artifact',
          artifactType: 'file',
          title: 'Report',
          value: 'docs/report.md',
          summary: 'Generated report',
          status: 'complete',
          timestamp: new Date('2026-06-01T00:00:01Z'),
        },
        {
          id: 'artifact-preview',
          sessionId: 'session-1',
          type: 'artifact',
          artifactType: 'preview',
          title: 'Local preview',
          value: 'http://localhost:4188',
          status: 'complete',
          timestamp: new Date('2026-06-01T00:00:02Z'),
        },
      ],
      all: [],
    };

    const runEvents = [
      {
        ...baseEvent,
        id: 'event-artifacts',
        kind: 'artifact',
        title: 'Build artifacts',
        turnItem: {
          itemId: 'item-1',
          type: 'artifact',
          phase: 'complete',
          status: 'complete',
          artifacts: [
            {
              id: 'terminal-output',
              type: 'terminal',
              title: 'npm run build',
              target: { type: 'terminal', value: 'npm run build' },
              summary: 'Build completed',
            },
          ],
          targets: [{ type: 'file', value: 'src/App.tsx', title: 'App source' }],
        },
      },
    ] as AgentRunEvent[];

    const cues = buildWorkspaceCues({
      turnItems,
      runEvents,
      fallbackUrls: ['http://localhost:4188', 'https://example.com/docs'],
      changedFileCount: 2,
      terminalSessionCount: 1,
      terminalCwd: '/workspace',
      maxItems: 8,
    });

    expect(cues.map((cue) => `${cue.kind}:${cue.value}`)).toEqual([
      'file:docs/report.md',
      'preview:http://localhost:4188',
      'terminal:npm run build',
      'file:src/App.tsx',
      'changes:2',
      'terminal:/workspace',
      'url:https://example.com/docs',
    ]);
    expect(cues[0]).toMatchObject({
      title: 'Report',
      description: 'docs/report.md',
      summary: 'Generated report',
      source: 'artifact',
    });
  });

  it('uses readable titles while keeping URLs and paths as the secondary line', () => {
    const turnItems: ThreeStreamState = {
      taskSop: [],
      mainOutput: [],
      artifactIndex: [
        {
          id: 'artifact-preview',
          sessionId: 'session-1',
          type: 'artifact',
          artifactType: 'preview',
          title: '新 CC 控制台',
          value: 'http://127.0.0.1:4188/dashboard',
          summary: '已生成页面预览',
          status: 'complete',
          timestamp: new Date('2026-06-01T00:00:02Z'),
        },
      ],
      all: [],
    };

    const cues = buildWorkspaceCues({
      turnItems,
      fallbackUrls: ['http://localhost:4188'],
      workspaceTitle: 'New CC',
      maxItems: 4,
    });

    expect(cues[0]).toMatchObject({
      title: '新 CC 控制台',
      description: 'http://127.0.0.1:4188/dashboard',
      summary: '已生成页面预览',
    });
    expect(cues[1]).toMatchObject({
      title: 'New CC',
      description: 'http://localhost:4188',
      source: 'fallback',
    });
  });
});
