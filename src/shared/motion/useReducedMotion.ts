/**
 * Unified reduced-motion hook.
 *
 * Replaces scattered matchMedia checks in:
 *   - ThinkingBlock.tsx (window.matchMedia direct)
 *   - OriaCoreWorkspaceTabStrip.tsx (window.matchMedia direct)
 *
 * Architecture (matching Codex's 3-tier system):
 *   1. User preference: "system" | "on" | "off" (persisted in localStorage)
 *   2. System detection: matchMedia('(prefers-reduced-motion: reduce)')
 *   3. Resolution: "off"→false, "on"→true, "system"→follows OS
 */

import { useSyncExternalStore } from 'react';

const REDUCED_MOTION_KEY = 'reduced-motion-preference';

type ReducedMotionPreference = 'system' | 'on' | 'off';

// ─── Media query singleton ────────────────────────────────────────

const MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function getServerSnapshot(): boolean {
  return false;
}

function getPreferenceServerSnapshot(): ReducedMotionPreference {
  return 'system';
}

// ─── Preference store ─────────────────────────────────────────────

function getPreference(): ReducedMotionPreference {
  try {
    const stored = localStorage.getItem(REDUCED_MOTION_KEY);
    if (stored === 'on' || stored === 'off') return stored;
  } catch {
    // localStorage unavailable
  }
  return 'system';
}

/** The Settings toggle forces reduced motion when on and follows the OS when off. */
export function setReducedMotionPreference(pref: ReducedMotionPreference | boolean): void {
  const preference = typeof pref === 'boolean' ? (pref ? 'on' : 'system') : pref;
  try {
    localStorage.setItem(REDUCED_MOTION_KEY, preference);
  } catch {
    // ignore
  }
  // Notify all subscribers
  preferenceListeners.forEach((fn) => fn());
}

const preferenceListeners = new Set<() => void>();

function subscribePreference(callback: () => void): () => void {
  preferenceListeners.add(callback);
  return () => preferenceListeners.delete(callback);
}

// ─── System matchMedia store ──────────────────────────────────────

const systemListeners = new Set<() => void>();

let systemQuery: MediaQueryList | null = null;

function getSystemReducedMotion(): boolean {
  if (typeof window === 'undefined') return false;
  if (!systemQuery) {
    systemQuery = window.matchMedia(MOTION_QUERY);
    systemQuery.addEventListener('change', () => {
      systemListeners.forEach((fn) => fn());
    });
  }
  return systemQuery.matches;
}

function subscribeSystem(callback: () => void): () => void {
  systemListeners.add(callback);
  return () => systemListeners.delete(callback);
}

// ─── Resolution ───────────────────────────────────────────────────

function resolveReducedMotion(): boolean {
  const pref = getPreference();
  switch (pref) {
    case 'on':
      return true;
    case 'off':
      return false;
    case 'system':
    default:
      return getSystemReducedMotion();
  }
}

// ─── Hook ─────────────────────────────────────────────────────────

/**
 * Returns `true` when the user wants reduced motion.
 *
 * Combines user preference (localStorage) with OS-level
 * prefers-reduced-motion. Re-renders reactively when either changes.
 */
export function useReducedMotion(): boolean {
  // Subscribe to both stores; re-render if either changes
  useSyncExternalStore(subscribePreference, getPreference, getPreferenceServerSnapshot);
  useSyncExternalStore(subscribeSystem, getSystemReducedMotion, getServerSnapshot);

  return resolveReducedMotion();
}

/**
 * Returns the current preference without subscribing to changes.
 * Useful for one-shot checks outside React components.
 */
export function getReducedMotion(): boolean {
  return resolveReducedMotion();
}

/**
 * Returns the raw preference value ("system" | "on" | "off").
 */
export function getReducedMotionPreference(): ReducedMotionPreference {
  return getPreference();
}
