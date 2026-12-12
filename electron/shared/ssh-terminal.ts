export type SshTerminalTarget =
  | { source: 'saved'; id: string }
  | { source: 'ssh-config'; host: string }
  | { source: 'tailscale'; host: string; username: string };

export interface SshTerminalLaunch {
  sessionId: string;
  exited: boolean;
}
