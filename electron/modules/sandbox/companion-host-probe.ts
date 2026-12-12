import { createConnection, isIP, type Socket } from 'node:net';
import type {
  CompanionEndpoint,
  CompanionHost,
  CompanionHostWithStatus,
} from '../../shared/companion-screen';
import { listLocalSshConfigHosts } from './companion-ssh-config';

function probeTcp({
  host,
  port,
}: CompanionHost): Promise<Pick<CompanionHostWithStatus, 'reachable' | 'resolvedAddress'>> {
  return new Promise((resolve) => {
    let socket: Socket | undefined;
    let settled = false;
    // Socket inactivity timeouts alone do not bound a pending DNS lookup.
    const deadline = setTimeout(() => finish('offline'), 1800);
    function finish(reachable: CompanionHostWithStatus['reachable']) {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      const address = reachable === 'online' ? socket?.remoteAddress : undefined;
      socket?.destroy();
      resolve({ reachable, ...(address && isIP(address) ? { resolvedAddress: address } : {}) });
    }
    try {
      const address = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
      socket = createConnection({ host: address, port });
      socket.once('connect', () => finish('online'));
      socket.once('error', () => finish('offline'));
      socket.once('close', () => finish('offline'));
    } catch {
      finish('offline');
    }
  });
}

export async function probeCompanionHost(target: CompanionEndpoint) {
  const alias = target.host.toLowerCase();
  const configured = (await listLocalSshConfigHosts()).find(
    (entry) => entry.alias.toLowerCase() === alias
  );
  return probeTcp({
    alias: target.host,
    host: configured?.host ?? target.host,
    port: target.port ?? configured?.port ?? 22,
    user: '',
    keyPath: '',
  });
}

export async function probeCompanionHosts(
  hosts: readonly CompanionHost[]
): Promise<CompanionHostWithStatus[]> {
  const results: CompanionHostWithStatus[] = [];
  let next = 0;
  async function worker() {
    while (next < hosts.length) {
      const index = next++;
      const host = hosts[index];
      results[index] = { ...host, ...(await probeTcp(host)) };
    }
  }
  await Promise.all(Array.from({ length: Math.min(5, hosts.length) }, worker));
  return results.sort(
    (a, b) => Number(b.reachable === 'online') - Number(a.reachable === 'online')
  );
}
