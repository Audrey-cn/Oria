import {
  artifactContentHash,
  artifactSlug,
  type ArtifactDetection,
  type ArtifactKind,
} from './artifact-detect';

/**
 * Pure artifact registry logic. One artifact = one (session, slug) pair with
 * ordered versions; the registry is memory-only because the transcript is the
 * durable copy. All functions are side-effect free so the store wrapper stays
 * thin and the caps/upsert rules are unit-testable.
 */

export interface ArtifactVersion {
  content: string;
  createdAt: number;
  hash: string;
}

export interface ArtifactRecord {
  createdAt: number;
  id: string;
  kind: ArtifactKind;
  language: string;
  sessionId: string;
  slug: string;
  title: string;
  updatedAt: number;
  /** Oldest → newest. The last entry is the current version. */
  versions: ArtifactVersion[];
}

export type ArtifactRegistry = Record<string, ArtifactRecord[]>;

const MAX_ARTIFACTS_PER_SESSION = 24;
const MAX_VERSIONS_PER_ARTIFACT = 20;
const MAX_SESSIONS = 40;

export function pruneRegistry(registry: ArtifactRegistry): ArtifactRegistry {
  const entries = Object.entries(registry)
    .map(([sessionId, records]) => {
      const trimmed = [...records]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_ARTIFACTS_PER_SESSION)
        .sort((a, b) => a.createdAt - b.createdAt);
      return [sessionId, trimmed] as const;
    })
    .filter(([, records]) => records.length > 0)
    .sort(([, a], [, b]) => {
      const latest = (records: readonly ArtifactRecord[]) =>
        Math.max(...records.map((record) => record.updatedAt));
      return latest(b) - latest(a);
    })
    .slice(0, MAX_SESSIONS);

  return Object.fromEntries(entries);
}

export function findArtifact(
  registry: ArtifactRegistry,
  artifactId: string
): ArtifactRecord | null {
  for (const records of Object.values(registry)) {
    const found = records.find((record) => record.id === artifactId);
    if (found) return found;
  }
  return null;
}

export function artifactsForSession(
  registry: ArtifactRegistry,
  sessionId: string | null | undefined
): ArtifactRecord[] {
  const id = sessionId?.trim();
  return id ? (registry[id] ?? []) : [];
}

export interface UpsertResult {
  artifactId: string;
  record: ArtifactRecord;
  /** True when this call appended a NEW version (vs. deduped/no-op). */
  versionAdded: boolean;
}

export interface UpsertOutcome {
  registry: ArtifactRegistry;
  result: UpsertResult | null;
}

/**
 * Register (or version) an artifact for a session. Same slug + same content
 * hash is a no-op (streaming remounts and transcript re-renders call this
 * repeatedly); same slug + new content appends a version.
 */
export function upsertArtifact(
  registry: ArtifactRegistry,
  sessionId: string | null | undefined,
  detection: ArtifactDetection,
  content: string,
  now = Date.now()
): UpsertOutcome {
  const id = sessionId?.trim();
  const trimmed = content.trim();
  if (!id || !trimmed) {
    return { registry, result: null };
  }

  const slug = artifactSlug(detection);
  const hash = artifactContentHash(trimmed);
  const records = registry[id] ?? [];
  const existing = records.find((record) => record.slug === slug);

  if (existing) {
    const known = existing.versions.some((version) => version.hash === hash);
    if (known) {
      return {
        registry,
        result: { artifactId: existing.id, record: existing, versionAdded: false },
      };
    }

    const versions = [...existing.versions, { content: trimmed, createdAt: now, hash }].slice(
      -MAX_VERSIONS_PER_ARTIFACT
    );
    const next: ArtifactRecord = {
      ...existing,
      // A regenerated artifact may carry a sharper title (html <title> arrives
      // late in the stream); prefer the newest non-generic one.
      title: detection.title || existing.title,
      updatedAt: now,
      versions,
    };
    const nextRegistry = pruneRegistry({
      ...registry,
      [id]: records.map((record) => (record.id === existing.id ? next : record)),
    });
    return {
      registry: nextRegistry,
      result: { artifactId: existing.id, record: next, versionAdded: true },
    };
  }

  const record: ArtifactRecord = {
    createdAt: now,
    id: `${id}:${slug}`,
    kind: detection.kind,
    language: detection.language,
    sessionId: id,
    slug,
    title: detection.title,
    updatedAt: now,
    versions: [{ content: trimmed, createdAt: now, hash }],
  };
  const nextRegistry = pruneRegistry({ ...registry, [id]: [...records, record] });
  return { registry: nextRegistry, result: { artifactId: record.id, record, versionAdded: true } };
}

/** Absent selection = newest version. */
export function resolveVersionIndex(
  selection: Readonly<Record<string, number>>,
  artifactId: string,
  versionCount: number
): number {
  const pinned = selection[artifactId];
  if (pinned === undefined) return Math.max(0, versionCount - 1);
  return Math.max(0, Math.min(versionCount - 1, pinned));
}

export function selectArtifactVersion(
  registry: ArtifactRegistry,
  selection: Readonly<Record<string, number>>,
  artifactId: string,
  versionIndex: number
): Record<string, number> {
  const record = findArtifact(registry, artifactId);
  if (!record) return { ...selection };
  const clamped = Math.max(0, Math.min(record.versions.length - 1, versionIndex));
  if (clamped === record.versions.length - 1) {
    if (!(artifactId in selection)) return { ...selection };
    const next = { ...selection };
    delete next[artifactId];
    return next;
  }
  return { ...selection, [artifactId]: clamped };
}
