/**
 * Preset agents (gap vs WeSight's `presetAgents`, reframed for a CODING workstation).
 *
 * WeSight ships consumer personas (股票/健康/萌宠). New CC's presets are coding
 * workflows — a named persona that focuses the agent on a task (review / test /
 * refactor / debug / architect / document). A preset is a small, declarative bundle:
 * a recommended mode + a concise system-prompt persona that is injected into the run
 * (kept short on purpose — long instructions drown weak local models).
 */

export type PresetAgentMode = 'chat' | 'code' | 'plan' | 'side-chat';

export interface PresetAgent {
  id: string;
  /** Display name. */
  name: string;
  /** One-line description for a picker. */
  description: string;
  /** Mode a UI should default to when this preset is selected. */
  mode: PresetAgentMode;
  /** The persona instruction injected into the run (concise, directive). */
  persona: string;
  tags: string[];
}

/** Catalog entry without the (longer) persona text — for list endpoints/pickers. */
export interface PresetAgentSummary {
  id: string;
  name: string;
  description: string;
  mode: PresetAgentMode;
  tags: string[];
}
