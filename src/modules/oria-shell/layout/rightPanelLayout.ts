import {
  ORIA_CORE_CHAT_MIN_WIDTH,
  ORIA_CORE_RIGHT_PANEL_DEFAULT_WIDTH,
  ORIA_CORE_RIGHT_PANEL_MAX_WIDTH,
  ORIA_CORE_RIGHT_PANEL_MIN_WIDTH,
} from '../model/oria-core-workspace-topology';

export const MIN_RIGHT_PANEL_WIDTH = ORIA_CORE_RIGHT_PANEL_MIN_WIDTH;
export const DEFAULT_RIGHT_PANEL_WIDTH = ORIA_CORE_RIGHT_PANEL_DEFAULT_WIDTH;
export const MAX_RIGHT_PANEL_RATIO = 0.65;

/** Keep the chat usable even when the available panel space is below its usual minimum. */
export function clampRightPanelWidth(requested: number, viewportWidth: number): number {
  const viewport = Number.isFinite(viewportWidth) ? Math.max(0, viewportWidth) : 0;
  const maxWidth = Math.max(
    0,
    Math.min(
      ORIA_CORE_RIGHT_PANEL_MAX_WIDTH,
      viewport * MAX_RIGHT_PANEL_RATIO,
      viewport - ORIA_CORE_CHAT_MIN_WIDTH
    )
  );
  const preferred = Number.isFinite(requested) ? requested : DEFAULT_RIGHT_PANEL_WIDTH;
  return Math.min(Math.max(preferred, MIN_RIGHT_PANEL_WIDTH), maxWidth);
}
