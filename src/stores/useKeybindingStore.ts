/**
 * Keybinding store — persists user shortcut overrides.
 *
 * The registry defines defaults; this store only holds deltas. When no override
 * exists for an action ID, the registry default is used.
 */

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { KeyCombo } from '../shared/keybindings/registry';
import { getAction } from '../shared/keybindings/registry';

interface KeybindingState {
  /** Action ID → override binding. Only stores user-changed bindings. */
  overrides: Record<string, KeyCombo>;
}

interface KeybindingActions {
  /** Set an override for a specific action. */
  setOverride: (actionId: string, combo: KeyCombo) => void;
  /** Remove the override for a specific action (revert to default). */
  clearOverride: (actionId: string) => void;
  /** Clear all overrides (reset all to defaults). */
  clearAll: () => void;
  /** Resolve the effective binding for an action (override or default). */
  getBinding: (actionId: string) => KeyCombo;
}

export type KeybindingStore = KeybindingState & KeybindingActions;

export const useKeybindingStore = create<KeybindingStore>()(
  persist(
    (set, get) => ({
      overrides: {},

      setOverride: (actionId, combo) => {
        // Validate that the action ID exists in the registry
        getAction(actionId);
        set((state) => ({
          overrides: { ...state.overrides, [actionId]: combo },
        }));
      },

      clearOverride: (actionId) => {
        set((state) => {
          const next = { ...state.overrides };
          delete next[actionId];
          return { overrides: next };
        });
      },

      clearAll: () => set({ overrides: {} }),

      getBinding: (actionId) => {
        const action = getAction(actionId);
        return get().overrides[actionId] ?? action.defaultBinding;
      },
    }),
    {
      name: 'new-cc-keybindings',
      version: 1,
    }
  )
);
