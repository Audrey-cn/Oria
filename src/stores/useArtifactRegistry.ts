import { create } from 'zustand';
import { useMemo } from 'react';
import type { ArtifactDetection } from '../modules/chat-shell/model/artifact-detect';
import {
  artifactsForSession,
  findArtifact,
  resolveVersionIndex,
  selectArtifactVersion,
  upsertArtifact as pureUpsert,
  type ArtifactRecord,
  type ArtifactRegistry,
  type UpsertResult,
} from '../modules/chat-shell/model/artifact-registry';

interface ArtifactRegistryState {
  registry: ArtifactRegistry;
  /** Per-artifact selected version index; absent = newest. */
  versionSelections: Record<string, number>;
  upsert: (
    sessionId: string | null | undefined,
    detection: ArtifactDetection,
    content: string
  ) => UpsertResult | null;
  selectVersion: (artifactId: string, versionIndex: number) => void;
  clear: () => void;
}

export const useArtifactRegistry = create<ArtifactRegistryState>((set, get) => ({
  registry: {},
  versionSelections: {},
  upsert: (sessionId, detection, content) => {
    const outcome = pureUpsert(get().registry, sessionId, detection, content);
    if (outcome.result) set({ registry: outcome.registry });
    return outcome.result;
  },
  selectVersion: (artifactId, versionIndex) => {
    const { registry, versionSelections } = get();
    set({
      versionSelections: selectArtifactVersion(
        registry,
        versionSelections,
        artifactId,
        versionIndex
      ),
    });
  },
  clear: () => set({ registry: {}, versionSelections: {} }),
}));

const EMPTY_RECORDS: ArtifactRecord[] = [];

export function useArtifactsForSession(sessionId: string | null | undefined): ArtifactRecord[] {
  const id = sessionId?.trim();
  return useArtifactRegistry((state) =>
    id ? (state.registry[id] ?? EMPTY_RECORDS) : EMPTY_RECORDS
  );
}

/** All registered artifacts across sessions, newest first. */
export function useAllArtifacts(): ArtifactRecord[] {
  const registry = useArtifactRegistry((state) => state.registry);
  return useMemo(
    () =>
      Object.values(registry)
        .flat()
        .sort((left, right) => right.updatedAt - left.updatedAt),
    [registry]
  );
}

export function useArtifactRecord(artifactId: string | null | undefined): ArtifactRecord | null {
  const id = artifactId?.trim();
  return useArtifactRegistry((state) => (id ? findArtifact(state.registry, id) : null));
}

export function useArtifactVersionIndex(
  artifactId: string | null | undefined,
  versionCount: number
): number {
  const id = artifactId?.trim();
  return useArtifactRegistry((state) =>
    id
      ? resolveVersionIndex(state.versionSelections, id, versionCount)
      : Math.max(0, versionCount - 1)
  );
}

export function getArtifactRecord(artifactId: string): ArtifactRecord | null {
  return findArtifact(useArtifactRegistry.getState().registry, artifactId);
}

export function getArtifactsForSession(sessionId: string | null | undefined): ArtifactRecord[] {
  return artifactsForSession(useArtifactRegistry.getState().registry, sessionId);
}
