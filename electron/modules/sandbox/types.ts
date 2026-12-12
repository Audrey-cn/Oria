export type SandboxLevel = 'off' | 'process' | 'container';

/** Resource-isolation settings only; permission policy owns allow/deny decisions. */
export interface SandboxConfig {
  level: SandboxLevel;
  maxExecutionTimeMs: number;
  maxMemoryMb: number;
}

export interface SandboxResult {
  allowed: boolean;
  reason?: string;
  sandboxed: boolean;
  level: SandboxLevel;
}

export const DEFAULT_SANDBOX_CONFIG: SandboxConfig = {
  level: 'process',
  maxExecutionTimeMs: 60_000,
  maxMemoryMb: 512,
};
