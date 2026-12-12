// Adapted from runtime/oria-engine/apps/desktop/electron/window-below.ts
// from the bundled Oria Core runtime (MIT).
// Metadata only: this module never captures pixels or requests Screen Recording.

import { readHyprlandWindows } from './hyprland';
import type { HyprlandWindowSet } from './hyprland';
import type { Options, Result } from 'get-windows';

export interface EnumeratedWindow {
  app: string;
  bounds: { x: number; y: number; width: number; height: number };
  id: number;
  pid: number;
  title: string;
}

export interface WindowBelowResult {
  frontmost: { app: string; title: string } | null;
  note?: string;
  platform: string;
  window: {
    app: string;
    bounds: { x: number; y: number; width: number; height: number };
    id: number;
    title: string;
  } | null;
}

export interface WindowBelowUnavailable {
  error: string;
  platform: string;
}

export function enumerationFailureNote(platform: string, env: NodeJS.ProcessEnv): string {
  if (platform !== 'linux') return 'Could not enumerate windows on this system.';

  if (env.HYPRLAND_INSTANCE_SIGNATURE) {
    return (
      'Could not enumerate windows: Hyprland did not answer on its IPC socket. ' +
      'Check that `hyprctl clients` works from the same session Oria Core is running in.'
    );
  }

  const wayland =
    env.XDG_SESSION_TYPE === 'wayland' || (Boolean(env.WAYLAND_DISPLAY) && !env.DISPLAY);
  if (wayland) {
    return (
      'Could not enumerate windows: this is a Wayland session, and Wayland does not let an ' +
      'application see other applications’ windows. Log in to an X11/Xorg session, or run ' +
      'Oria Core under XWayland with DISPLAY set.'
    );
  }

  return (
    'Could not enumerate windows: this needs the xprop and xwininfo commands ' +
    '(the x11-utils package on Debian/Ubuntu, xorg-x11-utils on Fedora).'
  );
}

const overlaps = (a: EnumeratedWindow['bounds'], b: EnumeratedWindow['bounds']): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const matchesBounds = (a: EnumeratedWindow['bounds'], b: EnumeratedWindow['bounds']): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export function pickWindowBelow(
  windows: EnumeratedWindow[],
  selfPid: number,
  selfBounds: EnumeratedWindow['bounds']
): { below: EnumeratedWindow | null; frontmost: EnumeratedWindow | null } {
  const owners = windows.filter(
    (window) => window.pid === selfPid && matchesBounds(window.bounds, selfBounds)
  );
  if (owners.length !== 1) return { below: null, frontmost: null };

  const others = windows.filter((window) => window.pid !== selfPid);
  const frontmost = others[0] ?? null;
  const ownerIndex = windows.indexOf(owners[0]);
  const behind = windows.slice(ownerIndex + 1);
  const below =
    behind.find((window) => window.pid !== selfPid && overlaps(window.bounds, selfBounds)) ?? null;

  return { below, frontmost };
}

export function pickHyprlandWindowBelow(
  provider: HyprlandWindowSet,
  selfBounds: EnumeratedWindow['bounds']
): { below: EnumeratedWindow | null; frontmost: EnumeratedWindow | null } {
  const frontmost = provider.windows[0] ?? null;
  const below = provider.windows.find((window) => overlaps(window.bounds, selfBounds)) ?? null;
  return { below, frontmost };
}

type GetWindowsModule = {
  openWindows: (options?: Options) => Promise<Result[]>;
};

let getWindowsModule: Promise<GetWindowsModule> | undefined;

function loadGetWindows(): Promise<GetWindowsModule> {
  if (!getWindowsModule) {
    getWindowsModule = import('get-windows');
  }
  return getWindowsModule;
}

async function enumerateViaGetWindows(
  titlesAvailable: boolean
): Promise<EnumeratedWindow[] | null> {
  let raw: Awaited<ReturnType<GetWindowsModule['openWindows']>>;
  try {
    const { openWindows } = await loadGetWindows();
    raw = await openWindows(
      process.platform === 'darwin'
        ? { accessibilityPermission: false, screenRecordingPermission: titlesAvailable }
        : undefined
    );
  } catch {
    return null;
  }

  if (!Array.isArray(raw)) return null;

  const ordered = process.platform === 'linux' ? [...raw].reverse() : raw;
  return ordered.map((window) => ({
    app: window.owner?.name ?? '',
    bounds: {
      x: window.bounds?.x ?? 0,
      y: window.bounds?.y ?? 0,
      width: window.bounds?.width ?? 0,
      height: window.bounds?.height ?? 0,
    },
    id: window.id ?? 0,
    pid: window.owner?.processId ?? 0,
    title: window.title ?? '',
  }));
}

export async function readWindowBelow(
  selfPid: number,
  selfBounds: EnumeratedWindow['bounds'],
  titlesAvailable: boolean
): Promise<WindowBelowResult | WindowBelowUnavailable> {
  const hyprland = await readHyprlandWindows(selfPid, selfBounds);
  const windows = hyprland ? null : await enumerateViaGetWindows(titlesAvailable);
  if (!hyprland && !windows) {
    return {
      error: enumerationFailureNote(process.platform, process.env),
      platform: process.platform,
    };
  }

  const { below, frontmost } = hyprland
    ? pickHyprlandWindowBelow(hyprland, selfBounds)
    : pickWindowBelow(windows!, selfPid, selfBounds);
  const result: WindowBelowResult = {
    frontmost: frontmost ? { app: frontmost.app, title: frontmost.title } : null,
    platform: process.platform,
    window: below
      ? { app: below.app, bounds: below.bounds, id: below.id, title: below.title }
      : null,
  };
  if (process.platform === 'darwin' && !titlesAvailable) {
    result.note =
      'Window titles are hidden: macOS reveals other apps’ titles only with the Screen Recording ' +
      'permission, which Oria Core does not request for this.';
  }
  return result;
}
