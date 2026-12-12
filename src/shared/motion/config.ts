/**
 * Shared Framer Motion configuration.
 *
 * Easing curves aligned with Codex (app-initial-DwVrCWuo.js):
 *   - Standard ease: [.23, 1, .32, 1] — 300ms enter / 180ms exit
 *   - Sidebar slide: 8px translateX + opacity
 *
 * Also matches NC's existing CSS easing:
 *   - cubic-bezier(0.23, 1, 0.32, 1)  — usrnm-rail-enter, search highlight
 *   - cubic-bezier(0.2, 0.8, 0.2, 1)  — menu-enter, dialog-enter (close variant)
 */

import type { Transition, Variants } from 'motion/react';

// ─── Easing ────────────────────────────────────────────────────────

/** Codex standard ease (also NC's usrnm-rail / search highlight) */
export const EASE_OUT: [number, number, number, number] = [0.23, 1, 0.32, 1];

/**
 * NC's existing menu/dialog ease — very close to EASE_OUT.
 * Kept as alias for components already using it in CSS.
 */
export const EASE_OUT_SOFT: [number, number, number, number] = [0.2, 0.8, 0.2, 1];

// ─── Transition presets ────────────────────────────────────────────

/** Standard opacity enter (Codex: duration 0.28s) */
export const TRANSITION_ENTER: Transition = {
  duration: 0.28,
  ease: EASE_OUT,
};

/** Standard opacity exit (Codex: duration 0.18s — faster than enter) */
export const TRANSITION_EXIT: Transition = {
  duration: 0.18,
  ease: EASE_OUT,
};

/** Combined enter/exit transition used on most overlays */
export const TRANSITION_OVERLAY: Transition = {
  duration: 0.25,
  ease: EASE_OUT,
};

/** Sidebar / panel slide transition */
export const TRANSITION_SLIDE: Transition = {
  duration: 0.3,
  ease: EASE_OUT,
};

/** Collapse / expand transition (Codex: 300ms standard) */
export const TRANSITION_COLLAPSE: Transition = {
  duration: 0.3,
  ease: EASE_OUT,
};

// ─── Animation variants ───────────────────────────────────────────

/** Fade in/out (overlay backdrop, simple panels) */
export const VARIANTS_FADE: Variants = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: TRANSITION_ENTER },
  exit: { opacity: 0, transition: TRANSITION_EXIT },
};

/** Slide from right + fade (detail pane, floating header) */
export const VARIANTS_SLIDE_RIGHT: Variants = {
  initial: { opacity: 0, x: 8 },
  animate: { opacity: 1, x: 0, transition: TRANSITION_SLIDE },
  exit: { opacity: 0, x: 8, transition: TRANSITION_EXIT },
};

/** Slide from left + fade (sidebar panel) */
export const VARIANTS_SLIDE_LEFT: Variants = {
  initial: { opacity: 0, x: -8 },
  animate: { opacity: 1, x: 0, transition: TRANSITION_SLIDE },
  exit: { opacity: 0, x: -8, transition: TRANSITION_EXIT },
};

/** Scale + fade (dialog / modal) */
export const VARIANTS_DIALOG: Variants = {
  initial: { opacity: 0, scale: 0.98, y: 8 },
  animate: { opacity: 1, scale: 1, y: 0, transition: TRANSITION_ENTER },
  exit: { opacity: 0, scale: 0.98, y: 8, transition: TRANSITION_EXIT },
};

/** Collapse height (disclosure / accordion) */
export const VARIANTS_COLLAPSE: Variants = {
  initial: { height: 0, opacity: 0 },
  animate: { height: 'auto', opacity: 1, transition: TRANSITION_COLLAPSE },
  exit: { height: 0, opacity: 0, transition: TRANSITION_COLLAPSE },
};
