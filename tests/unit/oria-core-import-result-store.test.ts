import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  beginOriaCoreImportRun,
  dismissOriaCoreImportResult,
  getOriaCoreImportResult,
  recordOriaCoreImportCancelled,
  recordOriaCoreImportFailure,
  recordOriaCoreImportProgress,
  recordOriaCoreImportSuccess,
  resetOriaCoreImportResultForTests,
  setOriaCoreImportResult,
  subscribeOriaCoreImportResult,
} from '../../src/modules/oria-shell/model/oriaCoreImportResultStore';

describe('oriaCoreImportResultStore', () => {
  beforeEach(() => resetOriaCoreImportResultForTests());

  it('starts empty and a new run replaces the previous result', () => {
    expect(getOriaCoreImportResult()).toBeNull();
    recordOriaCoreImportSuccess({ copiedFiles: 1, archivedFiles: 0, omittedCategories: [] });
    expect(getOriaCoreImportResult()?.status).toBe('success');
    beginOriaCoreImportRun();
    expect(getOriaCoreImportResult()).toEqual({ status: 'running' });
  });

  it('merges copy progress only while a run is in flight', () => {
    beginOriaCoreImportRun();
    recordOriaCoreImportProgress({
      processedFiles: 1,
      totalFiles: 2,
      processedBytes: 10,
      totalBytes: 20,
    });
    expect(getOriaCoreImportResult()).toEqual({
      status: 'running',
      progress: { processedFiles: 1, totalFiles: 2, processedBytes: 10, totalBytes: 20 },
    });
    recordOriaCoreImportSuccess();
    recordOriaCoreImportProgress({
      processedFiles: 2,
      totalFiles: 2,
      processedBytes: 20,
      totalBytes: 20,
    });
    expect(getOriaCoreImportResult()).toEqual({ status: 'success' });
  });

  it('keeps failures to public tokens, i18n keys, a diagnostic line and counts', () => {
    recordOriaCoreImportFailure({
      code: 'IMPORT_FAILED',
      errorKey: 'settings.oriaCoreInit.error.IMPORT_FAILED',
      diagnostic: 'copy · UNSAFE_PATH · memories',
      space: { neededBytes: 2, availableBytes: 1 },
    });
    expect(getOriaCoreImportResult()).toEqual({
      status: 'failure',
      code: 'IMPORT_FAILED',
      errorKey: 'settings.oriaCoreInit.error.IMPORT_FAILED',
      diagnostic: 'copy · UNSAFE_PATH · memories',
      space: { neededBytes: 2, availableBytes: 1 },
    });
  });

  it('records a user cancel as its own state, not a failure', () => {
    beginOriaCoreImportRun();
    recordOriaCoreImportCancelled();
    expect(getOriaCoreImportResult()).toEqual({ status: 'cancelled' });
  });

  it('notifies subscribers on change and stops after unsubscribe', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeOriaCoreImportResult(listener);
    beginOriaCoreImportRun();
    expect(listener).toHaveBeenCalledTimes(1);
    // Setting the identical snapshot must not notify (useSyncExternalStore).
    setOriaCoreImportResult(getOriaCoreImportResult());
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    recordOriaCoreImportCancelled();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('clears on explicit dismiss and on resetForTests', () => {
    recordOriaCoreImportSuccess();
    dismissOriaCoreImportResult();
    expect(getOriaCoreImportResult()).toBeNull();
    recordOriaCoreImportCancelled();
    resetOriaCoreImportResultForTests();
    expect(getOriaCoreImportResult()).toBeNull();
  });

  it('keeps a session-lived progress listener after begin, even with no consumer mounted', () => {
    const listeners = new Set<(progress: unknown) => void>();
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        oriaCoreInitialization: {
          onProgress: (listener: (progress: unknown) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        },
      },
    });
    beginOriaCoreImportRun();
    expect(listeners.size).toBe(1);
    for (const listener of listeners) {
      listener({ processedFiles: 4, totalFiles: 8, processedBytes: 40, totalBytes: 80 });
    }
    expect(getOriaCoreImportResult()).toEqual({
      status: 'running',
      progress: { processedFiles: 4, totalFiles: 8, processedBytes: 40, totalBytes: 80 },
    });
    // A second begin must not stack listeners.
    beginOriaCoreImportRun();
    expect(listeners.size).toBe(1);
    resetOriaCoreImportResultForTests();
    expect(listeners.size).toBe(0);
  });
});
