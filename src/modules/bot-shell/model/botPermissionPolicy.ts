import { useSyncExternalStore } from 'react';
import type { BotLanguage } from './types';

export type BotBasePermissionPosture = 'autonomous' | 'supervised';
export type BotFullAccessLease =
  { mode: 'ttl'; expiresAt: number } | { mode: 'until-task-end'; grantedAt: number };
export type BotLeaseDuration = '15m' | '1h' | '4h' | 'until-task-end';

interface BotPermissionPolicy {
  posture: BotBasePermissionPosture;
  lease: BotFullAccessLease | null;
}

const STORAGE_KEY = 'oria:bot-permission-policy:v1';
const TICK_MS = 15_000;
const MINUTE_MS = 60_000;
const durations = { '15m': 15, '1h': 60, '4h': 240 } as const;
const defaultPolicy: BotPermissionPolicy = { posture: 'autonomous', lease: null };
const listeners = new Set<() => void>();
const taskLeasesInUse = new Map<string, number>();

let cachedRaw: string | null | undefined;
let policies = new Map<string, BotPermissionPolicy>();
let tick: ReturnType<typeof setTimeout> | undefined;

function readPolicies() {
  if (typeof window === 'undefined') return policies;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) return policies;
    cachedRaw = raw;
    policies = new Map();
    const parsed: unknown = JSON.parse(raw ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return policies;
    for (const [key, entry] of Object.entries(parsed)) {
      if (entry?.posture !== 'autonomous' && entry?.posture !== 'supervised') continue;
      const lease = entry.lease;
      const valid =
        (lease?.mode === 'ttl' && Number.isFinite(lease.expiresAt)) ||
        (lease?.mode === 'until-task-end' &&
          Number.isFinite(lease.grantedAt) &&
          (!entry.taskLeaseInUse || taskLeasesInUse.get(key) === lease.grantedAt));
      policies.set(key, { posture: entry.posture, lease: valid ? lease : null });
    }
    scheduleTick();
  } catch {
    // Keep the current in-memory policy when storage is unavailable.
  }
  return policies;
}

function persist() {
  if (typeof window === 'undefined') return;
  try {
    const raw = JSON.stringify(
      Object.fromEntries(
        [...policies].map(([key, policy]) => [
          key,
          policy.lease?.mode === 'until-task-end' && taskLeasesInUse.has(key)
            ? { ...policy, taskLeaseInUse: true }
            : policy,
        ])
      )
    );
    window.localStorage.setItem(STORAGE_KEY, raw);
    cachedRaw = raw;
  } catch {
    // Changes still apply to the live session.
  }
}

function publish() {
  scheduleTick();
  listeners.forEach((listener) => listener());
}

function pruneExpired(now: number) {
  let changed = false;
  for (const [key, policy] of policies) {
    if (policy.lease?.mode === 'ttl' && policy.lease.expiresAt <= now) {
      policies.set(key, { ...policy, lease: null });
      changed = true;
    }
  }
  if (changed) persist();
  return changed;
}

function scheduleTick() {
  clearTimeout(tick);
  const now = Date.now();
  let nextTick = Infinity;
  for (const { lease } of policies.values()) {
    if (lease?.mode === 'ttl') nextTick = Math.min(nextTick, TICK_MS, lease.expiresAt - now);
  }
  if (!Number.isFinite(nextTick)) return;
  tick = setTimeout(
    () => {
      readPolicies();
      pruneExpired(Date.now());
      // A new snapshot lets visible countdowns update without persisting every tick.
      for (const [key, policy] of policies) {
        if (policy.lease?.mode === 'ttl') policies.set(key, { ...policy });
      }
      publish();
    },
    Math.max(0, nextTick)
  );
}

export function subscribeBotPermissionPolicies(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    readPolicies();
    pruneExpired(Date.now());
    publish();
  });
}

function readPolicy(botKey: string) {
  readPolicies();
  pruneExpired(Date.now());
  return policies.get(botKey) ?? defaultPolicy;
}

export function getBotPermissionPolicy(botKey: string): BotPermissionPolicy {
  readPolicies();
  if (pruneExpired(Date.now())) publish();
  return policies.get(botKey) ?? defaultPolicy;
}

function setPolicy(botKey: string, policy: BotPermissionPolicy) {
  if (!policy.lease) taskLeasesInUse.delete(botKey);
  policies.set(botKey, policy);
  persist();
  publish();
}

export function setBotBasePermissionPosture(botKey: string, posture: BotBasePermissionPosture) {
  const policy = getBotPermissionPolicy(botKey);
  if (policy.posture !== posture) setPolicy(botKey, { ...policy, posture });
}

export function grantBotFullAccessLease(botKey: string, duration: BotLeaseDuration) {
  const policy = getBotPermissionPolicy(botKey);
  const now = Date.now();
  const lease: BotFullAccessLease =
    duration === 'until-task-end'
      ? { mode: duration, grantedAt: now }
      : { mode: 'ttl', expiresAt: now + durations[duration] * MINUTE_MS };
  taskLeasesInUse.delete(botKey);
  setPolicy(botKey, { ...policy, lease });
}

export function revokeBotFullAccessLease(botKey: string) {
  const policy = getBotPermissionPolicy(botKey);
  if (policy.lease) setPolicy(botKey, { ...policy, lease: null });
}

// An already-started task grant must never authorize a second turn after renderer reload.
export function markBotTaskLeaseInUse(botKey: string) {
  const { lease } = getBotPermissionPolicy(botKey);
  if (lease?.mode !== 'until-task-end' || taskLeasesInUse.get(botKey) === lease.grantedAt) return;
  taskLeasesInUse.set(botKey, lease.grantedAt);
  persist();
}

export function completeBotTaskLeaseIfActive(botKey: string) {
  const policy = getBotPermissionPolicy(botKey);
  if (policy.lease?.mode === 'until-task-end') setPolicy(botKey, { ...policy, lease: null });
}

export function removeBotPermissionPolicy(botKey: string) {
  readPolicies();
  taskLeasesInUse.delete(botKey);
  if (policies.delete(botKey)) {
    persist();
    publish();
  }
}

export function useBotPermissionPolicy(botKey: string) {
  return useSyncExternalStore(
    subscribeBotPermissionPolicies,
    () => readPolicy(botKey),
    () => defaultPolicy
  );
}

export function remainingLeaseMinutes(
  lease: Extract<BotFullAccessLease, { mode: 'ttl' }>,
  now: number
) {
  return Math.max(0, Math.ceil((lease.expiresAt - now) / MINUTE_MS));
}

export function formatRemainingLease(
  lease: BotFullAccessLease,
  now: number,
  language: BotLanguage
) {
  const zh = language === 'zh';
  if (lease.mode === 'until-task-end') return zh ? '本次任务全权' : 'Full · this task';
  return `${zh ? '全权' : 'Full'} ${remainingLeaseMinutes(lease, now)}m`;
}
