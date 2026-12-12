// Motion configuration — Framer Motion (motion v11+) shared layer.
// Aligned with Codex animation constants from app-initial-DwVrCWuo.js.

export {
  // Easing curves
  EASE_OUT,
  EASE_OUT_SOFT,

  // Transition presets
  TRANSITION_ENTER,
  TRANSITION_EXIT,
  TRANSITION_OVERLAY,
  TRANSITION_SLIDE,
  TRANSITION_COLLAPSE,

  // Animation variants
  VARIANTS_FADE,
  VARIANTS_SLIDE_RIGHT,
  VARIANTS_SLIDE_LEFT,
  VARIANTS_DIALOG,
  VARIANTS_COLLAPSE,
} from './config';

export {
  useReducedMotion,
  getReducedMotion,
  getReducedMotionPreference,
  setReducedMotionPreference,
} from './useReducedMotion';

export { MotionProvider } from './MotionProvider';
