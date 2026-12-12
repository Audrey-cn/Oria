// Adapted from runtime/oria-engine/apps/desktop/electron/hyprland.ts
// from the bundled Oria Core runtime (MIT).

import net from 'node:net';

import type { EnumeratedWindow } from './window-below';

const REQUEST_TIMEOUT_MS = 1_000;

export function hyprlandSocketPath(env: NodeJS.ProcessEnv, uid: number): string | null {
  const signature = env.HYPRLAND_INSTANCE_SIGNATURE;
  if (!signature) return null;

  const runtime = env.XDG_RUNTIME_DIR ? `${env.XDG_RUNTIME_DIR}/hypr` : `/run/user/${uid}/hypr`;
  return `${runtime}/${signature}/.socket.sock`;
}

interface HyprlandClient {
  address?: string;
  at?: [number, number];
  class?: string;
  focusHistoryID?: number;
  pid?: number;
  size?: [number, number];
  title?: string;
  workspace?: { id?: number };
}

export interface HyprlandWindowSet {
  selfVerified: true;
  windows: EnumeratedWindow[];
}

export function parseHyprlandClients(
  payload: string,
  selfPid: number,
  selfBounds: EnumeratedWindow['bounds']
): HyprlandWindowSet | null {
  let raw: unknown;
  try {
    raw = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;

  const clients = raw as HyprlandClient[];
  const owners = clients.filter(
    (client) =>
      client.pid === selfPid &&
      client.at?.[0] === selfBounds.x &&
      client.at?.[1] === selfBounds.y &&
      client.size?.[0] === selfBounds.width &&
      client.size?.[1] === selfBounds.height
  );
  if (owners.length !== 1 || owners[0].workspace?.id === undefined) return null;

  const visible = clients.filter((client) => client.workspace?.id === owners[0].workspace?.id);

  return {
    selfVerified: true,
    windows: visible
      .filter(
        (client) =>
          client.pid !== selfPid && (client.size?.[0] ?? 0) > 0 && (client.size?.[1] ?? 0) > 0
      )
      .sort(
        (left, right) =>
          (left.focusHistoryID ?? Number.MAX_SAFE_INTEGER) -
          (right.focusHistoryID ?? Number.MAX_SAFE_INTEGER)
      )
      .map((client) => ({
        app: client.class ?? '',
        bounds: {
          x: client.at?.[0] ?? 0,
          y: client.at?.[1] ?? 0,
          width: client.size?.[0] ?? 0,
          height: client.size?.[1] ?? 0,
        },
        id: Number.parseInt(client.address ?? '', 16) || 0,
        pid: client.pid ?? 0,
        title: client.title ?? '',
      })),
  };
}

function request(socketPath: string, command: string): Promise<string | null> {
  return new Promise((resolve) => {
    let body = '';
    let settled = false;
    const socket = net.createConnection(socketPath);
    const finish = (result: string | null) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(REQUEST_TIMEOUT_MS, () => finish(null));
    socket.on('error', () => finish(null));
    socket.on('connect', () => socket.write(command));
    socket.on('data', (chunk) => {
      body += chunk.toString('utf8');
    });
    socket.on('end', () => finish(body));
  });
}

export async function readHyprlandWindows(
  selfPid: number,
  selfBounds: EnumeratedWindow['bounds'],
  env: NodeJS.ProcessEnv = process.env,
  uid: number = process.getuid?.() ?? 0
): Promise<HyprlandWindowSet | null> {
  const socketPath = hyprlandSocketPath(env, uid);
  if (!socketPath) return null;

  const payload = await request(socketPath, 'j/clients');
  if (!payload) return null;

  return parseHyprlandClients(payload, selfPid, selfBounds);
}
