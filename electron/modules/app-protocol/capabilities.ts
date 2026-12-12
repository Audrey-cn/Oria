import { APP_PROTOCOL_VERSION, type CapabilityEntry, type CapabilitySnapshot } from './types';
import { emitCapabilityStateInvalidation } from '../../shared/app-protocol-signals';

export interface CapabilityRuntimeState {
  appServerRunning?: boolean;
  pluginCount?: number;
  pluginRegistryAvailable?: boolean;
  mcpServerCount?: number;
  mcpAvailable?: boolean;
  automationCount?: number;
  automationAvailable?: boolean;
  subagentCount?: number;
  subagentAvailable?: boolean;
  sshConfigured?: boolean;
  voiceInputSupported?: boolean;
}

let appServerRunning = false;

export function setAppServerCapabilityRunning(running: boolean): void {
  if (appServerRunning === running) return;
  appServerRunning = running;
  emitCapabilityStateInvalidation('app-server');
}

export function isAppServerCapabilityRunning(): boolean {
  return appServerRunning;
}

export function deriveCapabilitySnapshot(
  state: CapabilityRuntimeState = {},
  generatedAt = new Date().toISOString()
): CapabilitySnapshot {
  const entries: CapabilityEntry[] = [
    {
      id: 'app-server',
      availability: state.appServerRunning ? 'available' : 'limited',
      summary: state.appServerRunning
        ? 'Authenticated local App Server is running.'
        : 'App Server is implemented but is not currently running.',
      supportedActions: ['read-status', 'read-threads', 'read-settings', 'read-plugins'],
      futureDirection: 'Add versioned event streaming and graceful restart recovery.',
    },
    {
      id: 'plugins',
      availability: state.pluginRegistryAvailable ? 'available' : 'unavailable',
      summary: state.pluginRegistryAvailable
        ? `${state.pluginCount ?? 0} plugin records are currently discoverable.`
        : 'The plugin registry is not available in this runtime.',
      supportedActions: state.pluginRegistryAvailable
        ? ['list', 'inspect', 'enable', 'disable', 'install-local']
        : [],
      futureDirection: 'Expand verified execution adapters and per-source diagnostics.',
    },
    {
      id: 'mcp',
      availability: state.mcpAvailable ? 'available' : 'unavailable',
      summary: state.mcpAvailable
        ? `${state.mcpServerCount ?? 0} MCP servers are currently registered.`
        : 'MCP management is not available in this runtime.',
      supportedActions: state.mcpAvailable
        ? ['list', 'configure', 'connect', 'disconnect', 'call-tool']
        : [],
      futureDirection: 'Unify MCP and app capability health in the product protocol.',
    },
    {
      id: 'automations',
      availability: state.automationAvailable ? 'limited' : 'unavailable',
      summary: `${state.automationCount ?? 0} automations are currently registered; selectors remain basic.`,
      supportedActions: state.automationAvailable
        ? ['list', 'create', 'enable', 'disable', 'run']
        : [],
      futureDirection: 'Add real model, project, environment and permission selectors.',
    },
    {
      id: 'buddy-subagents',
      availability: state.subagentAvailable ? 'limited' : 'unavailable',
      summary: `${state.subagentCount ?? 0} persisted subagent tasks are visible read-only.`,
      supportedActions: state.subagentAvailable
        ? ['list', 'inspect-status', 'open-child-thread']
        : [],
      futureDirection:
        'Add coordinated teams, explicit handoffs and durable intervention controls.',
    },
    {
      id: 'remote-connections',
      availability: 'unavailable',
      summary: 'Remote desktop connections are not implemented.',
      supportedActions: [],
      futureDirection:
        'Build a credential-vault-backed connection lifecycle before exposing connect actions.',
    },
    {
      id: 'ssh',
      availability: state.sshConfigured ? 'limited' : 'unavailable',
      summary: state.sshConfigured
        ? 'SSH configuration is present; full remote handshake and execution are not guaranteed.'
        : 'No verified SSH connection is configured.',
      supportedActions: state.sshConfigured ? ['inspect-config'] : [],
      futureDirection:
        'Implement host verification, real handshake, durable sessions and audited remote execution.',
    },
    {
      id: 'voice-input',
      availability: state.voiceInputSupported ? 'limited' : 'unavailable',
      summary: state.voiceInputSupported
        ? 'Platform voice capture is available as a basic transcription input.'
        : 'Voice input is not supported by the current platform runtime.',
      supportedActions: state.voiceInputSupported ? ['capture-once'] : [],
      futureDirection:
        'Replace platform scripts and stubs with streaming capture and explicit privacy controls.',
    },
  ];

  return { schemaVersion: APP_PROTOCOL_VERSION, generatedAt, entries };
}
