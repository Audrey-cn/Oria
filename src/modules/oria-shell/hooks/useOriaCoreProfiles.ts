import { useCallback, useEffect, useRef, useState } from 'react';

import {
  migrateBotAppearanceProfile,
  removeBotAppearanceProfile,
} from '../../../shared/lib/botAppearanceStorage';
import {
  migrateBotBackendProfile,
  removeBotBackendProfile,
} from '../../../shared/lib/botBackendStorage';
import type { SidebarAgentScope } from '../../../widgets/codex-shell';
import { oriaCoreInvalidationBus } from '../model/oriaCoreInvalidationBus';
import type {
  OriaCoreProfileCatalogEntry,
  OriaCoreProfileControllerErrorKind,
  OriaCoreProfileExportResult,
  OriaCoreProfileImportResult,
  OriaCoreProfileMutationState,
  OriaCoreProfilesController,
} from '../model/types';

interface OriaCoreProfileContextState {
  activeProfile: string | null;
  profiles: Array<{ name: string; profile: string | null; isDefault: boolean }>;
}

interface OriaCoreProfileCatalogState {
  activeProfile: string | null;
  profiles: OriaCoreProfileCatalogEntry[];
}

const canonicalNamedProfile = /^[a-z0-9][a-z0-9_-]{0,63}$/u;

const idleMutation = (): OriaCoreProfileMutationState => ({
  operation: null,
  profile: null,
  pending: false,
  error: null,
});

function messageFrom(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function validNamedProfile(value: unknown): value is string {
  return typeof value === 'string' && value !== 'default' && canonicalNamedProfile.test(value);
}

function validProfileIdentity(value: unknown): value is string | null {
  return value === null || validNamedProfile(value);
}

function validContextState(value: OriaCoreProfileContextState): OriaCoreProfileContextState {
  const identities = new Set<string | null>();
  for (const profile of value.profiles) {
    if (
      !profile.name ||
      !validProfileIdentity(profile.profile) ||
      identities.has(profile.profile) ||
      profile.isDefault !== (profile.profile === null)
    ) {
      throw new Error('Oria Core returned malformed Profile context');
    }
    identities.add(profile.profile);
  }
  if (!validProfileIdentity(value.activeProfile) || !identities.has(value.activeProfile)) {
    throw new Error('Oria Core returned active Profile outside the catalog');
  }
  return value;
}

function validCatalogEntry(value: OriaCoreProfileCatalogEntry): OriaCoreProfileCatalogEntry {
  if (
    !value ||
    typeof value !== 'object' ||
    !value.name ||
    !validProfileIdentity(value.profile) ||
    value.isDefault !== (value.profile === null) ||
    typeof value.path !== 'string' ||
    value.path.length === 0 ||
    typeof value.gatewayRunning !== 'boolean' ||
    (value.model !== null && typeof value.model !== 'string') ||
    (value.provider !== null && typeof value.provider !== 'string') ||
    !Number.isInteger(value.skillCount) ||
    value.skillCount < 0 ||
    typeof value.description !== 'string' ||
    typeof value.descriptionAuto !== 'boolean'
  ) {
    throw new Error('Oria Core returned malformed Profile catalog');
  }
  return value;
}

function validCatalogState(value: OriaCoreProfileCatalogState): OriaCoreProfileCatalogState {
  const identities = new Set<string | null>();
  for (const profile of value.profiles) {
    validCatalogEntry(profile);
    if (identities.has(profile.profile)) {
      throw new Error('Oria Core returned malformed Profile catalog');
    }
    identities.add(profile.profile);
  }
  if (!validProfileIdentity(value.activeProfile) || !identities.has(value.activeProfile)) {
    throw new Error('Oria Core returned active Profile outside the catalog');
  }
  return value;
}

export function useOriaCoreProfiles(): OriaCoreProfilesController {
  const catalogGenerationRef = useRef(0);
  const scopeGenerationRef = useRef(0);
  const switchGenerationRef = useRef(0);
  const mutationGenerationRef = useRef(0);
  const soulGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const profilesRef = useRef<OriaCoreProfileCatalogEntry[]>([]);
  const activeProfileRef = useRef<string | null>(null);
  const scopeRef = useRef<SidebarAgentScope>({ kind: 'all' });
  const switchingRef = useRef(false);
  const mutationRef = useRef<OriaCoreProfileMutationState>(idleMutation());
  const [profiles, setProfiles] = useState<OriaCoreProfileCatalogEntry[]>([]);
  const [activeProfile, setActiveProfile] = useState<string | null>(null);
  const [scope, setScope] = useState<SidebarAgentScope>({ kind: 'all' });
  const [loading, setLoading] = useState(true);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<OriaCoreProfileControllerErrorKind | null>(null);
  const [mutation, setMutation] = useState<OriaCoreProfileMutationState>(mutationRef.current);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      catalogGenerationRef.current += 1;
      switchGenerationRef.current += 1;
      mutationGenerationRef.current += 1;
      soulGenerationRef.current += 1;
    };
  }, []);

  const publishProfiles = useCallback((next: OriaCoreProfileCatalogEntry[]) => {
    profilesRef.current = next;
    setProfiles(next);
  }, []);

  const publishActiveProfile = useCallback((next: string | null) => {
    activeProfileRef.current = next;
    setActiveProfile(next);
  }, []);

  const publishScope = useCallback((next: SidebarAgentScope) => {
    scopeRef.current = next;
    setScope(next);
  }, []);

  const publishMutation = useCallback((next: OriaCoreProfileMutationState) => {
    mutationRef.current = next;
    if (mountedRef.current) setMutation(next);
  }, []);

  const commitCatalog = useCallback(
    (state: OriaCoreProfileCatalogState) => {
      const parsed = validCatalogState(state);
      publishProfiles(parsed.profiles);
      publishActiveProfile(parsed.activeProfile);
      setError(null);
      setErrorKind(null);
    },
    [publishActiveProfile, publishProfiles]
  );

  const refresh = useCallback(async () => {
    const generation = ++catalogGenerationRef.current;
    setLoading(true);
    try {
      const state = await window.electronAPI.oriaCore.getProfileCatalog();
      if (!mountedRef.current || catalogGenerationRef.current !== generation) return false;
      commitCatalog(state);
      return true;
    } catch (cause) {
      if (mountedRef.current && catalogGenerationRef.current === generation) {
        setError(messageFrom(cause));
        setErrorKind('catalog');
      }
      return false;
    } finally {
      if (mountedRef.current && catalogGenerationRef.current === generation) {
        setLoading(false);
      }
    }
  }, [commitCatalog]);

  const selectScope = useCallback(
    async (nextScope: SidebarAgentScope) => {
      if (nextScope.kind === 'all') {
        scopeGenerationRef.current += 1;
        publishScope(nextScope);
        return true;
      }
      if (mutationRef.current.pending) return false;
      const catalogGeneration = ++catalogGenerationRef.current;
      const switchGeneration = ++switchGenerationRef.current;
      const scopeGeneration = ++scopeGenerationRef.current;
      switchingRef.current = true;
      setSwitching(true);
      try {
        const state = validContextState(
          await window.electronAPI.oriaCore.setActiveProfile({ profile: nextScope.profile })
        );
        if (!mountedRef.current || switchGenerationRef.current !== switchGeneration) {
          return false;
        }
        if (state.activeProfile !== nextScope.profile) {
          throw new Error('Oria Core returned mismatched Profile acknowledgement');
        }
        publishActiveProfile(state.activeProfile);
        setError(null);
        setErrorKind(null);
        if (scopeGenerationRef.current === scopeGeneration) publishScope(nextScope);
        return true;
      } catch (cause) {
        if (mountedRef.current && switchGenerationRef.current === switchGeneration) {
          setError(messageFrom(cause));
          setErrorKind('switch');
        }
        return false;
      } finally {
        if (mountedRef.current && switchGenerationRef.current === switchGeneration) {
          switchingRef.current = false;
          setSwitching(false);
          setLoading(false);
          // Re-read after the acknowledgement so overlapping background snapshots
          // cannot cancel selection or restore an older active Profile afterward.
          if (catalogGenerationRef.current !== catalogGeneration) void refresh();
        }
      }
    },
    [publishActiveProfile, publishScope, refresh]
  );

  const select = useCallback(
    (profile: string | null) => selectScope({ kind: 'profile', profile }),
    [selectScope]
  );

  const beginMutation = useCallback(
    (
      operation: Exclude<OriaCoreProfileMutationState['operation'], null>,
      profile: string | null,
      invalidateSoul = false
    ) => {
      if (switchingRef.current || mutationRef.current.pending) return null;
      const generation = ++mutationGenerationRef.current;
      catalogGenerationRef.current += 1;
      setLoading(false);
      if (invalidateSoul) soulGenerationRef.current += 1;
      publishMutation({ operation, profile, pending: true, error: null });
      return generation;
    },
    [publishMutation]
  );

  const mutationIsCurrent = useCallback(
    (generation: number) => mountedRef.current && mutationGenerationRef.current === generation,
    []
  );

  const finishMutation = useCallback(
    (generation: number) => {
      if (!mutationIsCurrent(generation)) return false;
      publishMutation(idleMutation());
      return true;
    },
    [mutationIsCurrent, publishMutation]
  );

  const failMutation = useCallback(
    (generation: number, cause: unknown) => {
      if (!mutationIsCurrent(generation)) return;
      publishMutation({ ...mutationRef.current, pending: false, error: messageFrom(cause) });
    },
    [mutationIsCurrent, publishMutation]
  );

  const create = useCallback<OriaCoreProfilesController['create']>(
    async (input) => {
      const generation = beginMutation('create', input.name);
      if (generation === null) return null;
      try {
        const created = validCatalogEntry(await window.electronAPI.oriaCore.createProfile(input));
        if (!mutationIsCurrent(generation)) return null;
        if (created.profile !== input.name || created.isDefault) {
          throw new Error('Oria Core returned a mismatched Profile create acknowledgement');
        }
        publishProfiles([
          ...profilesRef.current.filter((profile) => profile.profile !== created.profile),
          created,
        ]);
        await refresh();
        if (!finishMutation(generation)) return null;
        return created;
      } catch (cause) {
        failMutation(generation, cause);
        return null;
      }
    },
    [beginMutation, failMutation, finishMutation, mutationIsCurrent, publishProfiles, refresh]
  );

  const rename = useCallback<OriaCoreProfilesController['rename']>(
    async (input) => {
      const generation = beginMutation('rename', input.profile, true);
      if (generation === null) return null;
      try {
        const renamed = validCatalogEntry(await window.electronAPI.oriaCore.renameProfile(input));
        if (renamed.profile !== input.newName || renamed.isDefault) {
          throw new Error('Oria Core returned a mismatched Profile rename acknowledgement');
        }
        migrateBotAppearanceProfile(input.profile, renamed.profile);
        migrateBotBackendProfile(input.profile, renamed.profile);
        if (!mutationIsCurrent(generation)) return null;
        publishProfiles(
          profilesRef.current.map((profile) =>
            profile.profile === input.profile ? renamed : profile
          )
        );
        if (activeProfileRef.current === input.profile) {
          publishActiveProfile(renamed.profile);
        }
        if (scopeRef.current.kind === 'profile' && scopeRef.current.profile === input.profile) {
          publishScope({ kind: 'profile', profile: renamed.profile });
        }
        await refresh();
        if (!finishMutation(generation)) return null;
        return renamed;
      } catch (cause) {
        failMutation(generation, cause);
        return null;
      }
    },
    [
      beginMutation,
      failMutation,
      finishMutation,
      mutationIsCurrent,
      publishActiveProfile,
      publishProfiles,
      publishScope,
      refresh,
    ]
  );

  const deleteProfile = useCallback<OriaCoreProfilesController['delete']>(
    async (profile) => {
      const generation = beginMutation('delete', profile, true);
      if (generation === null) return false;
      try {
        if (activeProfileRef.current === profile) {
          const state = validContextState(
            await window.electronAPI.oriaCore.setActiveProfile({ profile: null })
          );
          if (!mutationIsCurrent(generation)) return false;
          if (state.activeProfile !== null) {
            throw new Error('Oria Core returned mismatched Profile acknowledgement');
          }
          publishActiveProfile(null);
          if (scopeRef.current.kind === 'profile' && scopeRef.current.profile === profile) {
            publishScope({ kind: 'profile', profile: null });
          }
        }
        const receipt = await window.electronAPI.oriaCore.deleteProfile({ profile });
        if (receipt.deletedProfile !== profile) {
          throw new Error('Oria Core returned a mismatched Profile delete acknowledgement');
        }
        removeBotAppearanceProfile(profile);
        removeBotBackendProfile(profile);
        if (!mutationIsCurrent(generation)) return false;
        publishProfiles(profilesRef.current.filter((candidate) => candidate.profile !== profile));
        if (scopeRef.current.kind === 'profile' && scopeRef.current.profile === profile) {
          publishScope({ kind: 'profile', profile: activeProfileRef.current });
        }
        await refresh();
        return finishMutation(generation);
      } catch (cause) {
        failMutation(generation, cause);
        return false;
      }
    },
    [
      beginMutation,
      failMutation,
      finishMutation,
      mutationIsCurrent,
      publishActiveProfile,
      publishProfiles,
      publishScope,
      refresh,
    ]
  );

  const getSoul = useCallback<OriaCoreProfilesController['getSoul']>(async (profile) => {
    const generation = ++soulGenerationRef.current;
    try {
      const result = await window.electronAPI.oriaCore.getProfileSoul({ profile });
      if (!mountedRef.current || soulGenerationRef.current !== generation) return null;
      if (!result || typeof result.content !== 'string' || typeof result.exists !== 'boolean') {
        throw new Error('Oria Core returned malformed Agent identity');
      }
      setError(null);
      setErrorKind(null);
      return result;
    } catch (cause) {
      if (mountedRef.current && soulGenerationRef.current === generation) {
        setError(messageFrom(cause));
        setErrorKind('soul');
      }
      return null;
    }
  }, []);

  const setSoul = useCallback<OriaCoreProfilesController['setSoul']>(
    async (profile, content) => {
      soulGenerationRef.current += 1;
      const generation = beginMutation('soul', profile);
      if (generation === null) return false;
      try {
        const result = await window.electronAPI.oriaCore.setProfileSoul({ profile, content });
        if (!mutationIsCurrent(generation)) return false;
        if (!result || result.ok !== true) {
          throw new Error('Oria Core returned a mismatched Agent identity acknowledgement');
        }
        return finishMutation(generation);
      } catch (cause) {
        failMutation(generation, cause);
        return false;
      }
    },
    [beginMutation, failMutation, finishMutation, mutationIsCurrent]
  );

  const importProfile = useCallback<OriaCoreProfilesController['importProfile']>(async () => {
    const failed: OriaCoreProfileImportResult = { cancelled: false, profile: null };
    const generation = beginMutation('import', null);
    if (generation === null) return failed;
    try {
      const result = await window.electronAPI.oriaCore.importProfile();
      if (!mutationIsCurrent(generation)) return failed;
      if (result.cancelled) {
        if (result.profile !== null) {
          throw new Error('Oria Core returned malformed Agent import cancellation');
        }
        finishMutation(generation);
        return { cancelled: true, profile: null };
      }
      if (result.profile === null) {
        throw new Error('Oria Core returned malformed Agent import acknowledgement');
      }
      const imported = validCatalogEntry(result.profile);
      publishProfiles([
        ...profilesRef.current.filter((profile) => profile.profile !== imported.profile),
        imported,
      ]);
      await refresh();
      if (!finishMutation(generation)) return failed;
      return { cancelled: false, profile: imported };
    } catch (cause) {
      failMutation(generation, cause);
      return failed;
    }
  }, [beginMutation, failMutation, finishMutation, mutationIsCurrent, publishProfiles, refresh]);

  const exportProfile = useCallback<OriaCoreProfilesController['exportProfile']>(
    async (profile) => {
      const failed: OriaCoreProfileExportResult = { cancelled: false, filePath: null };
      const generation = beginMutation('export', profile);
      if (generation === null) return failed;
      try {
        const result = await window.electronAPI.oriaCore.exportProfile({ profile });
        if (!mutationIsCurrent(generation)) return failed;
        if (result.cancelled) {
          if (result.filePath !== null) {
            throw new Error('Oria Core returned malformed Agent export cancellation');
          }
          finishMutation(generation);
          return { cancelled: true, filePath: null };
        }
        if (typeof result.filePath !== 'string' || result.filePath.length === 0) {
          throw new Error('Oria Core returned malformed Agent export acknowledgement');
        }
        if (!finishMutation(generation)) return failed;
        return { cancelled: false, filePath: result.filePath };
      } catch (cause) {
        failMutation(generation, cause);
        return failed;
      }
    },
    [beginMutation, failMutation, finishMutation, mutationIsCurrent]
  );

  useEffect(() => {
    void refresh();
    return oriaCoreInvalidationBus.subscribe(['profiles'], () => {
      void refresh();
    });
  }, [refresh]);

  return {
    profiles,
    activeProfile,
    scope,
    loading,
    switching,
    error,
    errorKind,
    mutation,
    refresh,
    select,
    selectScope,
    create,
    rename,
    delete: deleteProfile,
    getSoul,
    setSoul,
    importProfile,
    exportProfile,
  };
}
