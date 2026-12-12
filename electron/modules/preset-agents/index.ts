/**
 * Preset agents — public API. Pure lookups + the persona-instruction builder used by
 * the agent run when a request carries a `presetAgentId`.
 */

import { PRESET_AGENTS } from './presets';
import type { PresetAgent, PresetAgentSummary } from './types';

export type { PresetAgent, PresetAgentSummary, PresetAgentMode } from './types';
export { PRESET_AGENTS } from './presets';

export function listPresetAgents(): PresetAgentSummary[] {
  return PRESET_AGENTS.map(({ id, name, description, mode, tags }) => ({
    id,
    name,
    description,
    mode,
    tags,
  }));
}

export function getPresetAgent(id: string): PresetAgent | undefined {
  return PRESET_AGENTS.find((preset) => preset.id === id);
}

/**
 * Build the persona instruction for a preset id, or '' when the id is unknown/empty.
 * Safe to call unconditionally in the run path.
 */
export function buildPresetInstruction(id: string | undefined): string {
  if (!id) return '';
  const preset = getPresetAgent(id);
  if (!preset) return '';
  return `Active preset — ${preset.name}:\n${preset.persona}`;
}
