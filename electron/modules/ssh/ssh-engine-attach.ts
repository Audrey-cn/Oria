import { quotePosix } from './connection';

interface RemoteEngineEndpoint {
  instanceId: string;
  host: string;
  port: number;
}

export type SshEngineProbe =
  | { kind: 'supported'; endpoint: RemoteEngineEndpoint }
  | { kind: 'unsupported' }
  | { kind: 'indeterminate' };

export interface SshEngineTransport {
  /** Run over the authenticated SSH route. Decode one JSON reply only after a clean remote exit. */
  exec(command: string, signal: AbortSignal): Promise<unknown>;
  /** Forward to the remote loopback, binding the local side to 127.0.0.1 only. */
  forward(host: string, port: number): Promise<{ localPort: number; close(): Promise<void> }>;
}

interface SshEngineProbeOptions {
  /** Remote Python interpreter in the installed Oria Engine environment. */
  python?: string;
  profile?: string;
  timeoutMs?: number;
}

export interface SshEngineAttachment {
  baseUrl: string;
  instanceId: string;
  /** Each call mints a new profile-bound, one-use ticket through the remote control channel. */
  mintTicket(profile?: string): Promise<string>;
  detach(): Promise<void>;
}

export type SshEngineAttachResult<T> =
  | { kind: 'attached'; backend: SshEngineAttachment }
  | { kind: 'isolated'; backend: T }
  | Exclude<SshEngineProbe, { kind: 'supported' }>;

// Reuse the installed engine's discovery and same-user ticket admission. Discovery
// never starts a gateway. Every mint rechecks the instance, including for siblings.
const CONTROL_QUERY = `
import json
import sys
from contextlib import redirect_stdout

def query():
    try:
        import oria_core_cli.gateway_runtime as gateway_runtime
        import oria_core_cli.gateway_client as gateway_client
    except ModuleNotFoundError as exc:
        if exc.name in ("oria_core_cli.gateway_runtime", "oria_core_cli.gateway_client"):
            return {"kind": "unsupported"}
        raise
    from oria_core_cli.profiles import get_profile_dir
    if not all(callable(fn) for fn in (
        getattr(gateway_runtime, "discover_gateway_endpoint", None),
        getattr(gateway_runtime, "attachable", None),
        getattr(gateway_client, "_session_ticket", None),
    )):
        return {"kind": "unsupported"}
    profile, instance = sys.argv[1:]
    home = get_profile_dir(profile)
    observed = gateway_runtime.discover_gateway_endpoint(home)
    if not gateway_runtime.attachable(observed):
        return {"kind": "indeterminate"}
    endpoint = observed.endpoint
    if instance:
        if endpoint.instance_id != instance:
            return {"kind": "indeterminate"}
        return {"ticket": gateway_client._session_ticket(home, endpoint)}
    return {"kind": "supported", "endpoint": {
        "api_origin": endpoint.api_origin,
        "instance_id": endpoint.instance_id,
        "profile_id": endpoint.profile_id,
        "runtime_protocol": endpoint.runtime_protocol,
        "capabilities": sorted(endpoint.capabilities),
    }}

with redirect_stdout(sys.stderr):
    reply = query()
print(json.dumps({"protocol": 1, **reply}))
`;

export function normalizeSshEngineProfile(profile?: string): string {
  const name = profile?.trim().toLowerCase() || 'default';
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)) throw new Error('Invalid remote Oria profile.');
  return name;
}

function readRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readEndpoint(value: unknown): RemoteEngineEndpoint | undefined {
  const endpoint = readRecord(value);
  const { api_origin: address, instance_id: instanceId, profile_id: profileId } = endpoint;
  if (
    typeof address !== 'string' ||
    typeof instanceId !== 'string' ||
    !instanceId ||
    typeof profileId !== 'string' ||
    !profileId ||
    endpoint.runtime_protocol !== 1 ||
    !Array.isArray(endpoint.capabilities) ||
    !endpoint.capabilities.includes('session-authority-v1')
  )
    return undefined;
  const origin = URL.parse(address);
  if (
    !origin ||
    origin.protocol !== 'http:' ||
    !['127.0.0.1', '[::1]', 'localhost'].includes(origin.hostname) ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash ||
    !origin.port
  )
    return undefined;
  const port = Number(origin.port);
  return port > 0 ? { instanceId, host: origin.hostname, port } : undefined;
}

async function query(
  ssh: SshEngineTransport,
  profile: string,
  instanceId: string,
  options: SshEngineProbeOptions,
  detached?: AbortSignal
): Promise<Record<string, unknown>> {
  const deadline = AbortSignal.timeout(options.timeoutMs ?? 15_000);
  const signal = detached ? AbortSignal.any([deadline, detached]) : deadline;
  signal.throwIfAborted();
  const command = [options.python ?? 'python3', '-c', CONTROL_QUERY, profile, instanceId]
    .map(quotePosix)
    .join(' ');
  let onAbort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const reply = await Promise.race([ssh.exec(command, signal), cancelled]);
    signal.throwIfAborted();
    return readRecord(reply);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export async function probeSshEngine(
  ssh: SshEngineTransport,
  options: SshEngineProbeOptions = {}
): Promise<SshEngineProbe> {
  const profile = normalizeSshEngineProfile(options.profile);
  try {
    const reply = await query(ssh, profile, '', options);
    if (reply.protocol === 1) {
      if (reply.kind === 'unsupported') return { kind: 'unsupported' };
      if (reply.kind === 'supported') {
        const endpoint = readEndpoint(reply.endpoint);
        if (endpoint) return { kind: 'supported', endpoint };
      }
    }
  } catch {
    // A killed, disconnected or timed-out command cannot establish lack of capability.
  }
  return { kind: 'indeterminate' };
}

export async function attachSshEngine<T = never>(
  ssh: SshEngineTransport,
  options: SshEngineProbeOptions & { openIsolated?: () => Promise<T> } = {}
): Promise<SshEngineAttachResult<T>> {
  const attachedProfile = normalizeSshEngineProfile(options.profile);
  const probe = await probeSshEngine(ssh, options);
  if (probe.kind === 'unsupported' && options.openIsolated) {
    return { kind: 'isolated', backend: await options.openIsolated() };
  }
  if (probe.kind !== 'supported') return probe;

  const { host, port, instanceId } = probe.endpoint;
  const forward = await ssh.forward(host, port);
  if (!Number.isInteger(forward.localPort) || forward.localPort < 1 || forward.localPort > 65535) {
    await forward.close();
    throw new Error('SSH did not open a valid loopback forward.');
  }

  const detached = new AbortController();
  let closing: Promise<void> | undefined;
  return {
    kind: 'attached',
    backend: {
      baseUrl: `http://127.0.0.1:${forward.localPort}`,
      instanceId,
      async mintTicket(profile = attachedProfile) {
        const reply = await query(
          ssh,
          normalizeSshEngineProfile(profile),
          instanceId,
          options,
          detached.signal
        );
        if (reply.protocol !== 1 || typeof reply.ticket !== 'string' || !reply.ticket) {
          throw new Error('The remote Oria gateway did not issue a session ticket.');
        }
        return reply.ticket;
      },
      detach() {
        detached.abort(new Error('SSH engine attachment was detached.'));
        return (closing ??= Promise.resolve().then(() => forward.close()));
      },
    },
  };
}
