import type { SelfCheckCategory, SelfCheckItem, SelfCheckStatus } from './types';

export function makeItem(
  id: string,
  category: SelfCheckCategory,
  name: string,
  description: string,
  status: SelfCheckStatus,
  detail: string,
  durationMs?: number,
  suggestion?: string,
  retryable?: boolean
): SelfCheckItem {
  return { id, category, name, description, status, detail, durationMs, suggestion, retryable };
}

export function passItem(
  id: string,
  category: SelfCheckCategory,
  name: string,
  description: string,
  detail: string,
  durationMs?: number
) {
  return makeItem(id, category, name, description, 'pass', detail, durationMs);
}

export function failItem(
  id: string,
  category: SelfCheckCategory,
  name: string,
  description: string,
  detail: string,
  suggestion?: string,
  durationMs?: number,
  retryable?: boolean
) {
  return makeItem(
    id,
    category,
    name,
    description,
    'fail',
    detail,
    durationMs,
    suggestion,
    retryable
  );
}

export function warnItem(
  id: string,
  category: SelfCheckCategory,
  name: string,
  description: string,
  detail: string,
  suggestion?: string,
  durationMs?: number,
  retryable?: boolean
) {
  return makeItem(
    id,
    category,
    name,
    description,
    'warn',
    detail,
    durationMs,
    suggestion,
    retryable
  );
}

export function skipItem(
  id: string,
  category: SelfCheckCategory,
  name: string,
  description: string,
  detail: string
) {
  return makeItem(id, category, name, description, 'skip', detail);
}

export function getElectronApi(): Record<string, unknown> | undefined {
  return (window as unknown as { electronAPI?: Record<string, unknown> }).electronAPI;
}

export function elapsed(start: number) {
  return performance.now() - start;
}
