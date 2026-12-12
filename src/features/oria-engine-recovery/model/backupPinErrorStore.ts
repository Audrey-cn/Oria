import { useSyncExternalStore } from 'react';
import type { OriaCoreBackupPinErrorCode } from '../../../../electron/shared/oria-initialization';

// An in-flight request may settle after its Settings instance has unmounted.
// Notify whichever instance is currently subscribed, and retain the code between mounts.
let error: OriaCoreBackupPinErrorCode | null = null;
const listeners = new Set<() => void>();

export const getBackupPinError = () => error;
export function setBackupPinError(value: OriaCoreBackupPinErrorCode | null) {
  if (error === value) return;
  error = value;
  listeners.forEach((listener) => listener());
}
export function subscribeBackupPinError(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function useBackupPinError() {
  return useSyncExternalStore(subscribeBackupPinError, getBackupPinError, getBackupPinError);
}
export const resetBackupPinErrorForTests = () => setBackupPinError(null);
