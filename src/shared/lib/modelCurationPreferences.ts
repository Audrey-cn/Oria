import { useSyncExternalStore } from 'react';
import type { DiscoveredModel } from './modelDiscoveryFilter';

interface ModelCuration {
  enabled?: string[];
  discovered?: DiscoveredModel[];
  quarantined?: string[];
  baseUrl?: string;
  apiMode?: string;
  detectedMode?: string;
}

let revision = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const snapshot = () => revision;
const key = (provider: string) => `oria.model-curation.v1.${provider}`;

export function readModelCuration(provider: string): ModelCuration {
  try {
    const value = JSON.parse(localStorage.getItem(key(provider)) ?? '{}') as ModelCuration;
    if (!value || typeof value !== 'object') return {};
    return {
      enabled: Array.isArray(value.enabled)
        ? value.enabled.filter((id) => typeof id === 'string')
        : undefined,
      discovered: Array.isArray(value.discovered)
        ? value.discovered.filter((entry) => typeof entry?.id === 'string')
        : undefined,
      quarantined: Array.isArray(value.quarantined)
        ? value.quarantined.filter((id) => typeof id === 'string')
        : undefined,
      baseUrl: typeof value.baseUrl === 'string' ? value.baseUrl : undefined,
      apiMode: typeof value.apiMode === 'string' ? value.apiMode : undefined,
      detectedMode: typeof value.detectedMode === 'string' ? value.detectedMode : undefined,
    };
  } catch {
    return {};
  }
}

export function writeModelCuration(provider: string, value: ModelCuration) {
  localStorage.setItem(key(provider), JSON.stringify(value));
  revision += 1;
  for (const listener of listeners) listener();
}

export function clearModelCuration(provider: string) {
  if (typeof localStorage !== 'undefined') localStorage.removeItem(key(provider));
  revision += 1;
  for (const listener of listeners) listener();
}

export function useModelCurationRevision() {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
