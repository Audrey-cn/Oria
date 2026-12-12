import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { OriaCoreRestEndpoint } from './rest-sidecar';
import type { GatewayHttpOwner } from './gateway-websocket';
import type { OriaCoreRuntimePaths } from './types';

const run = promisify(execFile);

// Each grant needs its own Python helper and private identity check. Bursts
// during startup must not starve the gateway that answers those checks.
const MAX_HELPERS = 3;
type GrantQueue = { active: number; waiting: Set<() => void> };
const queues = new WeakMap<GatewayHttpOwner, GrantQueue>();

/** Oria Core validates POSIX control sockets and Windows pipe identities in its private ticket client. */
export async function mintGatewayHttpEndpoint(
  paths: OriaCoreRuntimePaths,
  environment: NodeJS.ProcessEnv,
  owner: GatewayHttpOwner,
  profile: string | null | undefined,
  signal: AbortSignal
): Promise<OriaCoreRestEndpoint | null> {
  signal.throwIfAborted();
  let queue = queues.get(owner);
  if (!queue) {
    queue = { active: 0, waiting: new Set() };
    queues.set(owner, queue);
  }
  if (queue.active < MAX_HELPERS) {
    queue.active++;
  } else {
    const { waiting } = queue;
    await new Promise<void>((resolve, reject) => {
      const cancel = () => {
        waiting.delete(start);
        reject(signal.reason);
      };
      const start = () => {
        waiting.delete(start);
        signal.removeEventListener('abort', cancel);
        resolve();
      };
      waiting.add(start);
      signal.addEventListener('abort', cancel, { once: true });
    });
  }
  try {
    signal.throwIfAborted();
    return await requestGrant(paths, environment, owner, profile, signal);
  } finally {
    // Hand off the slot directly so new arrivals cannot starve the FIFO.
    const next = queue.waiting.values().next().value;
    if (next) next();
    else queue.active--;
  }
}

async function requestGrant(
  paths: OriaCoreRuntimePaths,
  environment: NodeJS.ProcessEnv,
  owner: GatewayHttpOwner,
  profile: string | null | undefined,
  signal: AbortSignal
): Promise<OriaCoreRestEndpoint | null> {
  try {
    const { stdout } = await run(
      paths.pythonExecutable,
      ['-I', '-m', 'oria_desktop_gateway', '--http-ticket', owner.instanceId, profile ?? ''],
      {
        cwd: paths.workingDirectory,
        env: { ...environment, ORIA_CORE_PYTHON_SRC_ROOT: paths.sourceRoot },
        signal,
        timeout: 10_000,
        killSignal: 'SIGKILL',
        maxBuffer: 65536,
        windowsHide: true,
      }
    );
    const ticket: unknown = JSON.parse(stdout);
    if (ticket === null) return null;
    if (typeof ticket === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(ticket)) {
      return {
        baseUrl: owner.origin,
        token: ticket,
        tokenHeader: 'X-Oria-Core-Gateway-Ticket',
        redirect: 'error',
      };
    }
  } catch (cause) {
    // Propagate only our cancellation reason. execFile's AbortError itself
    // can contain private helper output and must never cross the bridge.
    if (signal.aborted && cause instanceof Error && cause.name === 'AbortError') {
      throw signal.reason;
    }
    // execFile errors can contain private stdout. Keep the grant inside this process.
  }
  throw new Error('Could not authenticate the Oria Engine HTTP request');
}
