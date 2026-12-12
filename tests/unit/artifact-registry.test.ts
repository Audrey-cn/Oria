import { describe, expect, it } from 'vitest';
import type { ArtifactDetection } from '../../src/modules/chat-shell/model/artifact-detect';
import {
  artifactsForSession,
  findArtifact,
  pruneRegistry,
  resolveVersionIndex,
  selectArtifactVersion,
  upsertArtifact,
  type ArtifactRegistry,
} from '../../src/modules/chat-shell/model/artifact-registry';

const HTML_DETECTION: ArtifactDetection = {
  kind: 'html',
  language: 'html',
  title: 'Pomodoro Timer',
};

function emptyRegistry(): ArtifactRegistry {
  return {};
}

describe('artifact registry upsert', () => {
  it('registers a new artifact with one version', () => {
    const outcome = upsertArtifact(emptyRegistry(), 'session-1', HTML_DETECTION, '<html>v1</html>');
    expect(outcome.result?.versionAdded).toBe(true);
    expect(artifactsForSession(outcome.registry, 'session-1')).toHaveLength(1);
    expect(findArtifact(outcome.registry, outcome.result!.artifactId)?.versions).toHaveLength(1);
  });

  it('dedupes identical content by hash (streaming replays are no-ops)', () => {
    const first = upsertArtifact(emptyRegistry(), 'session-1', HTML_DETECTION, '<html>v1</html>');
    const replay = upsertArtifact(first.registry, 'session-1', HTML_DETECTION, '<html>v1</html>');
    expect(replay.result?.versionAdded).toBe(false);
    expect(replay.result?.artifactId).toBe(first.result?.artifactId);
    expect(findArtifact(replay.registry, first.result!.artifactId)?.versions).toHaveLength(1);
  });

  it('appends a version when the same artifact regenerates with new content', () => {
    const first = upsertArtifact(emptyRegistry(), 'session-1', HTML_DETECTION, '<html>v1</html>');
    const second = upsertArtifact(first.registry, 'session-1', HTML_DETECTION, '<html>v2</html>');
    expect(second.result?.versionAdded).toBe(true);
    expect(second.result?.artifactId).toBe(first.result?.artifactId);
    const record = findArtifact(second.registry, first.result!.artifactId);
    expect(record?.versions).toHaveLength(2);
    expect(record?.versions.at(-1)?.content).toBe('<html>v2</html>');
    expect(artifactsForSession(second.registry, 'session-1')).toHaveLength(1);
  });

  it('keeps different titles as separate artifacts', () => {
    const first = upsertArtifact(
      emptyRegistry(),
      'session-1',
      HTML_DETECTION,
      '<html>timer</html>'
    );
    const second = upsertArtifact(
      first.registry,
      'session-1',
      { ...HTML_DETECTION, title: 'Budget Dashboard' },
      '<html>budget</html>'
    );
    expect(artifactsForSession(second.registry, 'session-1')).toHaveLength(2);
  });

  it('scopes artifacts per session', () => {
    const first = upsertArtifact(emptyRegistry(), 'session-1', HTML_DETECTION, '<html>a</html>');
    const second = upsertArtifact(first.registry, 'session-2', HTML_DETECTION, '<html>b</html>');
    expect(artifactsForSession(second.registry, 'session-1')).toHaveLength(1);
    expect(artifactsForSession(second.registry, 'session-2')).toHaveLength(1);
  });

  it('rejects empty sessions and empty content', () => {
    expect(upsertArtifact(emptyRegistry(), '', HTML_DETECTION, '<html>x</html>').result).toBeNull();
    expect(upsertArtifact(emptyRegistry(), 'session-1', HTML_DETECTION, '   ').result).toBeNull();
  });
});

describe('artifact registry caps', () => {
  it('caps versions per artifact at 20', () => {
    let state = emptyRegistry();
    for (let i = 0; i < 25; i += 1) {
      state = upsertArtifact(state, 'session-1', HTML_DETECTION, `<html>v${i}</html>`, i).registry;
    }
    const record = artifactsForSession(state, 'session-1')[0];
    expect(record.versions).toHaveLength(20);
    expect(record.versions.at(-1)?.content).toBe('<html>v24</html>');
  });

  it('caps artifacts per session at 24', () => {
    let state = emptyRegistry();
    for (let i = 0; i < 26; i += 1) {
      state = upsertArtifact(
        state,
        'session-1',
        { ...HTML_DETECTION, title: `Artifact ${i}` },
        `<html>a${i}</html>`,
        i
      ).registry;
    }
    expect(artifactsForSession(state, 'session-1')).toHaveLength(24);
  });

  it('caps sessions at 40', () => {
    let state = emptyRegistry();
    for (let i = 0; i < 42; i += 1) {
      state = upsertArtifact(
        state,
        `session-${i}`,
        HTML_DETECTION,
        `<html>s${i}</html>`,
        i
      ).registry;
    }
    expect(Object.keys(state)).toHaveLength(40);
  });

  it('pruneRegistry drops empty sessions and keeps the newest sessions', () => {
    const pruned = pruneRegistry({
      stale: [],
      newish: [
        {
          createdAt: 1,
          id: 'newish:a',
          kind: 'html' as const,
          language: 'html',
          sessionId: 'newish',
          slug: 'a',
          title: 'A',
          updatedAt: 10,
          versions: [{ content: 'x', createdAt: 1, hash: 'h' }],
        },
      ],
    });
    expect(pruned.stale).toBeUndefined();
    expect(pruned.newish).toHaveLength(1);
  });
});

describe('artifact version selection', () => {
  it('resolves absent selection to the newest version', () => {
    expect(resolveVersionIndex({}, 'a', 3)).toBe(2);
    expect(resolveVersionIndex({ a: 0 }, 'a', 3)).toBe(0);
    expect(resolveVersionIndex({ a: 99 }, 'a', 3)).toBe(2);
  });

  it('selecting the newest version clears the pin', () => {
    let state = emptyRegistry();
    state = upsertArtifact(state, 'session-1', HTML_DETECTION, '<html>v1</html>', 1).registry;
    state = upsertArtifact(state, 'session-1', HTML_DETECTION, '<html>v2</html>', 2).registry;
    state = upsertArtifact(state, 'session-1', HTML_DETECTION, '<html>v3</html>', 3).registry;
    const artifactId = artifactsForSession(state, 'session-1')[0].id;

    const pinned = selectArtifactVersion(state, {}, artifactId, 0);
    expect(pinned[artifactId]).toBe(0);
    const latest = selectArtifactVersion(state, pinned, artifactId, 2);
    expect(artifactId in latest).toBe(false);
    const clamped = selectArtifactVersion(state, {}, artifactId, -5);
    expect(clamped[artifactId]).toBe(0);
  });
});
