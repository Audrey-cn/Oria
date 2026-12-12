import { useCallback, useEffect, useRef, useState } from 'react';

import type {
  OriaCoreMessagingCatalog,
  OriaCoreMessagingController,
  OriaCoreMessagingPairingCatalog,
  OriaCoreMessagingSecretSubmission,
  OriaCorePairingRequest,
} from './types';

// Keep only the secret-free inventory across tab mounts. Pairing requests
// and their action identifiers are fetched afresh each time.
const catalogs = new WeakMap<object, Map<string | null, OriaCoreMessagingCatalog>>();

function messageFrom(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function samePairing(left: OriaCorePairingRequest, right: OriaCorePairingRequest): boolean {
  return (
    left.profile === right.profile &&
    left.platform === right.platform &&
    left.requestId === right.requestId &&
    left.userId === right.userId &&
    left.userName === right.userName
  );
}

export function useOriaCoreMessaging(profile: string | null): OriaCoreMessagingController {
  const api = typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCore;
  const cachedCatalog = api ? (catalogs.get(api)?.get(profile) ?? null) : null;
  const authorityKey = JSON.stringify([profile]);
  const refreshGenerationRef = useRef(0);
  const mutationGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const currentAuthorityKeyRef = useRef(authorityKey);
  const [stateAuthorityKey, setStateAuthorityKey] = useState(authorityKey);
  const [catalog, setCatalog] = useState(cachedCatalog);
  const [pairings, setPairings] = useState<OriaCoreMessagingPairingCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [mutating, setMutating] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  currentAuthorityKeyRef.current = authorityKey;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      refreshGenerationRef.current += 1;
      mutationGenerationRef.current += 1;
    };
  }, []);

  const isCurrentMutation = useCallback(
    (generation: number) =>
      mountedRef.current &&
      mutationGenerationRef.current === generation &&
      currentAuthorityKeyRef.current === authorityKey,
    [authorityKey]
  );

  const refresh = useCallback(async () => {
    if (!mountedRef.current || currentAuthorityKeyRef.current !== authorityKey) return false;
    const generation = ++refreshGenerationRef.current;
    setLoading(true);
    try {
      if (!api) throw new Error('Agent channels are unavailable.');
      const [nextCatalog, nextPairings] = await Promise.all([
        api.listMessagingPlatforms({ profile }),
        api.listMessagingPairings({ profile }),
      ]);
      if (
        !mountedRef.current ||
        refreshGenerationRef.current !== generation ||
        currentAuthorityKeyRef.current !== authorityKey ||
        nextCatalog.profile !== profile ||
        nextPairings.profile !== profile
      ) {
        return false;
      }
      const profileCatalogs =
        catalogs.get(api) ?? new Map<string | null, OriaCoreMessagingCatalog>();
      profileCatalogs.set(profile, nextCatalog);
      catalogs.set(api, profileCatalogs);
      setCatalog(nextCatalog);
      setPairings(nextPairings);
      setError(null);
      return true;
    } catch (cause) {
      if (
        mountedRef.current &&
        refreshGenerationRef.current === generation &&
        currentAuthorityKeyRef.current === authorityKey
      ) {
        setError(messageFrom(cause));
      }
      return false;
    } finally {
      if (
        mountedRef.current &&
        refreshGenerationRef.current === generation &&
        currentAuthorityKeyRef.current === authorityKey
      ) {
        setLoading(false);
      }
    }
  }, [api, authorityKey, profile]);

  useEffect(() => {
    refreshGenerationRef.current += 1;
    mutationGenerationRef.current += 1;
    setStateAuthorityKey(authorityKey);
    setCatalog(api ? (catalogs.get(api)?.get(profile) ?? null) : null);
    setPairings(null);
    setError(null);
    setMutationError(null);
    setLoading(true);
    setMutating(false);
    setInstalling(false);
    void refresh();
    return () => {
      refreshGenerationRef.current += 1;
      mutationGenerationRef.current += 1;
    };
  }, [api, authorityKey, profile, refresh]);

  const mutatePlatform = useCallback(
    async (submission: OriaCoreMessagingSecretSubmission, installDependencies = false) => {
      const generation =
        mountedRef.current && currentAuthorityKeyRef.current === authorityKey
          ? ++mutationGenerationRef.current
          : mutationGenerationRef.current;
      if (isCurrentMutation(generation)) {
        setMutating(true);
        setInstalling(installDependencies);
        setMutationError(null);
      }
      try {
        if (!isCurrentMutation(generation)) return false;
        const input = { ...submission.take() };
        if (installDependencies) {
          input.enabled = true;
          input.installDependencies = true;
        } else {
          delete input.installDependencies;
        }
        if (input.profile !== profile) throw new Error('Invalid Agent channel Profile');
        const receipt = await window.electronAPI.oriaCore.updateMessagingPlatform(input);
        if (
          !isCurrentMutation(generation) ||
          receipt.profile !== input.profile ||
          receipt.platformId !== input.platformId
        ) {
          return false;
        }
        setMutationError(null);
        await refresh();
        return isCurrentMutation(generation);
      } catch {
        if (isCurrentMutation(generation)) {
          setMutationError(
            installDependencies
              ? 'Could not install Agent channel components.'
              : 'Could not update Agent channel.'
          );
        }
        return false;
      } finally {
        try {
          submission.clear();
        } catch {
          // The input owner may already have been removed during an Agent replacement.
        }
        if (isCurrentMutation(generation)) {
          setMutating(false);
          setInstalling(false);
        }
      }
    },
    [authorityKey, isCurrentMutation, profile, refresh]
  );

  const updatePlatform = useCallback(
    (submission: OriaCoreMessagingSecretSubmission) => mutatePlatform(submission),
    [mutatePlatform]
  );
  const installAndConnect = useCallback(
    (submission: OriaCoreMessagingSecretSubmission) => mutatePlatform(submission, true),
    [mutatePlatform]
  );

  const testPlatform = useCallback(
    async (platformId: string) => {
      const generation = ++mutationGenerationRef.current;
      if (isCurrentMutation(generation)) {
        setMutating(true);
        setMutationError(null);
      }
      try {
        const receipt = await window.electronAPI.oriaCore.testMessagingPlatform({
          profile,
          platformId,
        });
        if (
          !isCurrentMutation(generation) ||
          receipt.profile !== profile ||
          receipt.platformId !== platformId
        ) {
          return false;
        }
        if (!receipt.ok) {
          setMutationError(receipt.message);
          return false;
        }
        return true;
      } catch {
        if (isCurrentMutation(generation)) setMutationError('Could not test Agent channel.');
        return false;
      } finally {
        if (isCurrentMutation(generation)) setMutating(false);
      }
    },
    [isCurrentMutation, profile]
  );

  const restartPlatform = useCallback(
    async (platformId: string, restartGeneration: string) => {
      const generation = ++mutationGenerationRef.current;
      if (isCurrentMutation(generation)) {
        setMutating(true);
        setMutationError(null);
      }
      try {
        const pending = catalog?.platforms.find(
          (platform) =>
            platform.id === platformId && platform.restartGeneration === restartGeneration
        );
        if (!pending) throw new Error('Invalid Agent channel restart generation');
        const receipt = await window.electronAPI.oriaCore.restartMessagingPlatform({
          profile,
          platformId,
          generation: restartGeneration,
        });
        if (
          !isCurrentMutation(generation) ||
          receipt.profile !== profile ||
          receipt.platformId !== platformId ||
          receipt.generation !== restartGeneration
        ) {
          return false;
        }
        setMutationError(null);
        return (await refresh()) && isCurrentMutation(generation);
      } catch {
        if (isCurrentMutation(generation)) setMutationError('Could not restart Agent channels.');
        return false;
      } finally {
        if (isCurrentMutation(generation)) setMutating(false);
      }
    },
    [catalog, isCurrentMutation, profile, refresh]
  );

  const mutatePairing = useCallback(
    async (request: OriaCorePairingRequest, kind: 'approve' | 'revoke') => {
      const generation = ++mutationGenerationRef.current;
      if (isCurrentMutation(generation)) {
        setMutating(true);
        setMutationError(null);
      }
      try {
        if (request.profile !== profile) throw new Error('Invalid Agent pairing Profile');
        const currentRows = kind === 'approve' ? pairings?.pending : pairings?.approved;
        if (!currentRows?.some((row) => samePairing(row, request))) {
          throw new Error('Invalid Agent pairing request');
        }
        const receipt =
          kind === 'approve'
            ? await window.electronAPI.oriaCore.approveMessagingPairing(request)
            : await window.electronAPI.oriaCore.revokeMessagingPairing(request);
        if (
          !isCurrentMutation(generation) ||
          receipt.profile !== request.profile ||
          receipt.platform !== request.platform ||
          receipt.userId !== request.userId ||
          (kind === 'approve' &&
            (!('requestId' in receipt) || receipt.requestId !== request.requestId))
        ) {
          return false;
        }
        setMutationError(null);
        await refresh();
        return isCurrentMutation(generation);
      } catch {
        if (isCurrentMutation(generation)) {
          setMutationError(
            kind === 'approve'
              ? 'Could not approve Agent channel pairing.'
              : 'Could not revoke Agent channel pairing.'
          );
        }
        return false;
      } finally {
        if (isCurrentMutation(generation)) setMutating(false);
      }
    },
    [isCurrentMutation, pairings, profile, refresh]
  );

  const approvePairing = useCallback(
    (request: OriaCorePairingRequest) => mutatePairing(request, 'approve'),
    [mutatePairing]
  );
  const revokePairing = useCallback(
    (request: OriaCorePairingRequest) => mutatePairing(request, 'revoke'),
    [mutatePairing]
  );

  const stateIsCurrent = stateAuthorityKey === authorityKey;
  const visibleCatalog = stateIsCurrent && catalog?.profile === profile ? catalog : cachedCatalog;
  const visiblePairings = stateIsCurrent && pairings?.profile === profile ? pairings : null;
  const visibleError = stateIsCurrent ? error : null;

  return {
    profile,
    catalog: visibleCatalog,
    pairings: visiblePairings,
    loading: visibleCatalog === null && (!stateIsCurrent || loading),
    mutating: stateIsCurrent ? mutating : false,
    installing: stateIsCurrent ? installing : false,
    error: visibleError,
    mutationError: stateIsCurrent ? mutationError : null,
    stale: visibleError !== null && visibleCatalog !== null,
    refresh,
    updatePlatform,
    installAndConnect,
    restartPlatform,
    testPlatform,
    approvePairing,
    revokePairing,
  };
}
