import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { homedir } from 'os';
import type { AgentWorkspaceMode } from './types';

interface PersistedKernelRun {
  runId: string;
  sessionId: string;
  kernelId: string;
  startedAt: string;
  projectRoot?: string;
  lastMessage?: string;
}

interface KernelSettingsFile {
  activeKernelId?: string;
  workspaceMode?: AgentWorkspaceMode;
  /** Optional model ID for the goal evaluator. Empty = use main model. */
  evaluatorModelId?: string;
  /** Native-only, opt-in ordered model IDs keyed by the saved provider ID (maximum three).
   * The Python gateway's Profile-specific routes have separate owners and credentials. */
  fallbackModelIdsByProvider?: Record<string, string[]>;
  /** Legacy/live field retained so older settings files remain readable. */
  activeRun?: PersistedKernelRun;
  /** Interrupted run metadata that may be replayed but never occupies the live slot. */
  recoverableRun?: PersistedKernelRun;
}

function settingsPath(): string {
  // Use OS-standard paths instead of app.getPath('userData') which fails
  // before app.whenReady() in Electron 34+
  const home = homedir();
  if (process.platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'Oria', 'agent-kernels.json');
  }
  if (process.platform === 'win32') {
    return join(home, 'AppData', 'Roaming', 'Oria', 'agent-kernels.json');
  }
  return join(home, '.config', 'Oria', 'agent-kernels.json');
}

function ensureParentDir(filePath: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
}

export function readKernelSettings(): KernelSettingsFile {
  const filePath = settingsPath();
  if (!existsSync(filePath)) return {};

  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf-8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as KernelSettingsFile)
      : {};
    // Corrupt kernel settings file degrades to empty settings.
  } catch {
    return {};
  }
}

export function writeKernelSettings(settings: KernelSettingsFile): void {
  const filePath = settingsPath();
  ensureParentDir(filePath);
  writeFileSync(filePath, JSON.stringify(settings, null, 2), 'utf-8');
}
