import { describe, expect, it } from 'vitest';
import type { ArtifactRecord } from '../../src/modules/chat-shell/model/artifact-registry';
import type { TurnOutcomeIndex } from '../../src/entities/run';
import { buildSessionOverviewArtifacts } from '../../src/modules/oria-shell/model/sessionOverviewArtifacts';

const record = (
  id: string,
  kind: ArtifactRecord['kind'],
  language: string,
  title: string
): ArtifactRecord => ({
  id,
  kind,
  language,
  title,
  sessionId: 's',
  slug: id,
  createdAt: 1,
  updatedAt: 3,
  versions: [],
});
const outcome = (paths: string[], sessionId = 's'): TurnOutcomeIndex => ({
  byRunId: {},
  all: [
    {
      id: 'run',
      sessionId,
      status: 'complete',
      startedAt: new Date(1),
      updatedAt: new Date(4),
      outputs: paths.map((value) => ({
        id: value,
        kind: 'file',
        value,
        title: value.split('/').at(-1)!,
        source: 'structured',
      })),
    },
  ],
});

describe('Overview high-value deliverables', () => {
  it('includes supported documents, graphics and data, excluding source and unknown files', () => {
    const paths = [
      'report.md',
      'site.html',
      'report.pdf',
      'diagram.svg',
      'image.png',
      'data.csv',
      'book.xlsx',
      'draft.docx',
      'slides.pptx',
      'export.ZIP',
      'recording.webm',
      'episode.mp3',
      'raw.py',
      'raw.ts',
      'raw.js',
      'raw.json',
      'styles.css',
      'no-extension',
    ];
    const items = buildSessionOverviewArtifacts('s', [], outcome(paths));
    expect(items.map((item) => item.title)).toEqual(paths.slice(0, 12));
    expect(items[0].target).toEqual({
      view: 'file',
      artifact: { type: 'file', path: 'report.md' },
      source: 'task-outcome',
    });
  });

  it('includes HTML/SVG registry deliverables without exposing raw code disguised by its title', () => {
    const records = [
      record('html', 'html', 'html', 'Interactive report'),
      record('svg', 'svg', 'svg', 'Diagram'),
      record('py', 'code', 'python', 'report.md'),
      record('json', 'code', 'json', 'data.json'),
    ];
    const items = buildSessionOverviewArtifacts('s', records);
    expect(items.map((item) => item.id)).toEqual(['html', 'svg']);
    expect(items[0].target).toEqual({
      view: 'artifact',
      artifact: { type: 'artifact', artifactId: 'html' },
      source: 'task-outcome',
    });
  });

  it('deduplicates paths and excludes other sessions', () => {
    const items = buildSessionOverviewArtifacts(
      's',
      [{ ...record('foreign', 'html', 'html', 'Other'), sessionId: 'other' }],
      outcome(['report.md', 'report.md'])
    );
    expect(items).toHaveLength(1);
    expect(buildSessionOverviewArtifacts('s', [], outcome(['report.md'], 'other'))).toEqual([]);
  });
});
