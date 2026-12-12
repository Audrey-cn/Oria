/**
 * Keybinding registry — defines all shortcut actions with their default bindings.
 *
 * Handlers are NOT stored here; they live at call sites because they close over
 * local component state. Call sites use action IDs to look up bindings, then
 * attach their own handler functions.
 */

export interface KeyCombo {
  key: string;
  ctrl?: boolean;
  meta?: boolean;
  alt?: boolean;
  shift?: boolean;
}

export interface ShortcutAction {
  id: string;
  defaultBinding: KeyCombo;
  description: string;
  /** Category label for the rebinding UI. */
  category: 'navigation' | 'sidebar' | 'editor' | 'chat';
  /** If true, this shortcut is active even inside input fields. */
  allowInInput?: boolean;
}

// ─── Action IDs ────────────────────────────────────────────────────────────────

export const ACTION_IDS = {
  // Chat
  NEW_CHAT: 'new-chat',
  OPEN_SETTINGS: 'open-settings',
  TOGGLE_PINNED_SUMMARY: 'toggle-pinned-summary',
  STOP_GENERATION: 'stop-generation',

  // Sidebar / Panels
  TOGGLE_SIDEBAR: 'toggle-sidebar',
  TOGGLE_SIDE_PANEL: 'toggle-side-panel',
  OPEN_REVIEW_TAB: 'open-review-tab',
  OPEN_TERMINAL_TAB: 'open-terminal-tab',
  OPEN_BROWSER_TAB: 'open-browser-tab',
  OPEN_FILES_TAB: 'open-files-tab',
  OPEN_SIDE_CHAT: 'open-side-chat',

  // Navigation
  GO_BACK: 'go-back',
  GO_FORWARD: 'go-forward',

  // Editor
  TOGGLE_COMMAND_PALETTE: 'toggle-command-palette',
  TOGGLE_FIND_IN_PAGE: 'toggle-find-in-page',
} as const;

export type ActionId = (typeof ACTION_IDS)[keyof typeof ACTION_IDS];

// ─── Registry ──────────────────────────────────────────────────────────────────

const REGISTRY: ShortcutAction[] = [
  // Chat
  {
    id: ACTION_IDS.NEW_CHAT,
    defaultBinding: { key: 'n', ctrl: true },
    description: 'Create a new chat',
    category: 'chat',
  },
  {
    id: ACTION_IDS.OPEN_SETTINGS,
    defaultBinding: { key: ',', ctrl: true },
    description: 'Open settings',
    category: 'chat',
  },
  {
    id: ACTION_IDS.TOGGLE_PINNED_SUMMARY,
    defaultBinding: { key: 's', ctrl: true, shift: true },
    description: 'Toggle pinned summary',
    category: 'chat',
  },
  {
    id: ACTION_IDS.STOP_GENERATION,
    defaultBinding: { key: 'c', ctrl: true },
    description: 'Stop generation',
    category: 'chat',
    allowInInput: true,
  },

  // Sidebar / Panels
  {
    id: ACTION_IDS.TOGGLE_SIDEBAR,
    defaultBinding: { key: 'b', ctrl: true },
    description: 'Toggle sidebar',
    category: 'sidebar',
  },
  {
    id: ACTION_IDS.TOGGLE_SIDE_PANEL,
    defaultBinding: { key: 'b', ctrl: true, alt: true },
    description: 'Toggle side panel',
    category: 'sidebar',
  },
  {
    id: ACTION_IDS.OPEN_REVIEW_TAB,
    defaultBinding: { key: 'g', ctrl: true, shift: true },
    description: 'Open review tab',
    category: 'sidebar',
  },
  {
    id: ACTION_IDS.OPEN_TERMINAL_TAB,
    defaultBinding: { key: '`', ctrl: true },
    description: 'Open terminal tab',
    category: 'sidebar',
  },
  {
    id: ACTION_IDS.OPEN_BROWSER_TAB,
    defaultBinding: { key: 't', ctrl: true },
    description: 'Open browser tab',
    category: 'sidebar',
  },
  {
    id: ACTION_IDS.OPEN_FILES_TAB,
    defaultBinding: { key: 'p', ctrl: true },
    description: 'Open files tab',
    category: 'sidebar',
  },
  {
    id: ACTION_IDS.OPEN_SIDE_CHAT,
    defaultBinding: { key: 's', ctrl: true, alt: true },
    description: 'Open side chat',
    category: 'sidebar',
  },

  // Navigation
  {
    id: ACTION_IDS.GO_BACK,
    defaultBinding: { key: '[', ctrl: true },
    description: 'Go back',
    category: 'navigation',
  },
  {
    id: ACTION_IDS.GO_FORWARD,
    defaultBinding: { key: ']', ctrl: true },
    description: 'Go forward',
    category: 'navigation',
  },

  // Editor
  {
    id: ACTION_IDS.TOGGLE_COMMAND_PALETTE,
    defaultBinding: { key: 'k', ctrl: true },
    description: 'Toggle command palette',
    category: 'editor',
  },
  {
    id: ACTION_IDS.TOGGLE_FIND_IN_PAGE,
    defaultBinding: { key: 'f', ctrl: true },
    description: 'Find in page',
    category: 'editor',
  },
];

// ─── Lookup helpers ─────────────────────────────────────────────────────────────

const actionMap = new Map<string, ShortcutAction>(REGISTRY.map((a) => [a.id, a]));

/** Get the full action definition by ID. Throws if ID is unknown. */
export function getAction(id: string): ShortcutAction {
  const action = actionMap.get(id);
  if (!action) throw new Error(`[keybindings] Unknown action ID: ${id}`);
  return action;
}

/** Get all registered actions, grouped by category. */
export function getAllActions(): ShortcutAction[] {
  return [...REGISTRY];
}
