export interface CompanionHost {
  source?: 'ssh-config' | 'tailscale';
  alias: string;
  host: string;
  user: string;
  port: number;
  keyPath: string;
  wslDistro?: string;
  remoteVncPort?: number;
}

export interface CompanionHostWithStatus extends CompanionHost {
  reachable: 'online' | 'offline';
  resolvedAddress?: string;
}

export interface CompanionEndpoint {
  host: string;
  user?: string;
  port?: number;
  keyPath?: string;
  remoteVncPort?: number;
  /** An empty name selects the Windows account's default WSL distribution. */
  wslDistro?: string;
}

export function validWslDistro(name: string): boolean {
  return name === '' || (name.length <= 128 && /^[A-Za-z0-9_][A-Za-z0-9._ -]*$/.test(name));
}

export function companionVncPort(endpoint: Pick<CompanionEndpoint, 'remoteVncPort' | 'wslDistro'>) {
  const port = endpoint.remoteVncPort ?? 5900;
  return port === 5900 && endpoint.wslDistro !== undefined ? 5901 : port;
}

export function managedVncPort(os: CompanionRemoteOs, port: number) {
  return port === 5900 || (os === 'linux' && port === 5901);
}

export function companionEndpointKey(
  endpoint: CompanionEndpoint & { bindingKey?: string }
): string {
  if (endpoint.bindingKey) return endpoint.bindingKey;
  return JSON.stringify([
    endpoint.host,
    endpoint.user || '',
    endpoint.port ?? 22,
    endpoint.keyPath || '',
    companionVncPort(endpoint),
    ...(endpoint.wslDistro === undefined ? [] : [endpoint.wslDistro]),
  ]);
}

export interface CompanionScreenOptions extends CompanionEndpoint {
  vncPassword?: string;
}

export type CompanionRemoteOs = 'windows' | 'linux' | 'darwin' | 'unknown';
export type CompanionBootstrapFailure =
  'timeout' | 'permission' | 'download' | 'desktop' | 'install';

export interface CompanionSetupGuide {
  command: string;
  instructions: string[];
  instructionsZh: string[];
}

export type CompanionScreenStatus =
  | { state: 'disconnected' }
  | (CompanionEndpoint & { bindingKey?: string } & (
        | { state: 'connecting'; phase?: 'waking' | 'deploying' }
        | { state: 'error'; message: string }
        | {
            state: 'needs_vnc_setup';
            remoteOs: CompanionRemoteOs;
            setupGuide: CompanionSetupGuide;
            bootstrapFailed?: boolean;
            bootstrapFailure?: CompanionBootstrapFailure;
          }
        | {
            state: 'connected';
            remoteOs: CompanionRemoteOs;
            wsUrl: string;
            vncPassword: string | null;
          }
      ));

export function validSshHost(host: string) {
  if (host.length > 255) return false;
  if (/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(host)) return true;
  const address = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (!address.includes(':') || !/^[a-f0-9:.]+$/i.test(address)) return false;
  return URL.canParse('http://[' + address + ']');
}

export function validSshUser(user: string): boolean {
  return (
    user.length <= 128 &&
    /^[A-Za-z0-9_][A-Za-z0-9_.-]*(?:[\\@][A-Za-z0-9_][A-Za-z0-9_.-]*)?$/.test(user)
  );
}
