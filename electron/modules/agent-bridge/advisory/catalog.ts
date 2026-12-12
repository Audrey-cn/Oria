import { basename, join } from 'path';
import type { AdvisoryAgentId } from './types';

export interface AdvisoryCatalogEntry {
  agentId: AdvisoryAgentId;
  displayName: string;
  executableName: string;
  versionArgs: readonly string[];
  capabilityArgs: readonly string[];
  requiredCapabilityFlags: readonly string[];
  authArgs?: readonly string[];
  authCommand: 'codex login' | 'claude';
}

export const ADVISORY_CATALOG: Record<AdvisoryAgentId, AdvisoryCatalogEntry> = {
  codex: {
    agentId: 'codex',
    displayName: 'Codex CLI',
    executableName: 'codex',
    versionArgs: ['--version'],
    capabilityArgs: ['exec', '--help'],
    requiredCapabilityFlags: ['--sandbox', '--ephemeral', '--json', '--ignore-user-config'],
    authArgs: ['login', 'status'],
    authCommand: 'codex login',
  },
  'claude-code': {
    agentId: 'claude-code',
    displayName: 'Claude CLI',
    executableName: 'claude',
    versionArgs: ['--version'],
    capabilityArgs: ['--help'],
    requiredCapabilityFlags: [
      '--safe-mode',
      '--strict-mcp-config',
      '--permission-mode',
      '--tools',
      '--no-session-persistence',
      '--disable-slash-commands',
    ],
    authArgs: ['auth', 'status'],
    authCommand: 'claude',
  },
};

const PLATFORM_LAUNCHER_SUFFIXES = ['.exe', '.cmd', '.bat', '.com'];

export function matchesCatalogExecutableName(
  invocationPath: string,
  executableName: string
): boolean {
  const candidate = basename(invocationPath).toLowerCase();
  const expected = executableName.toLowerCase();
  return (
    candidate === expected ||
    PLATFORM_LAUNCHER_SUFFIXES.some((suffix) => candidate === `${expected}${suffix}`)
  );
}

export function getCommonExecutableDirectories(
  platform: NodeJS.Platform = process.platform,
  home = process.env.HOME || process.env.USERPROFILE || ''
): string[] {
  if (platform === 'win32') {
    return [
      process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs') : '',
      process.env.APPDATA ? join(process.env.APPDATA, 'npm') : '',
    ].filter(Boolean);
  }

  return [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    home ? join(home, '.local', 'bin') : '',
    home ? join(home, '.npm-global', 'bin') : '',
  ].filter(Boolean);
}
