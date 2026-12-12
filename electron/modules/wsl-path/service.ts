import { execFile, execFileSync } from 'node:child_process';
import { platform } from 'node:process';

export function isWslPath(path: string): boolean {
  return (
    /^\\\\(?:wsl\$|wsl\.localhost)\\[^\\]+(?:\\|$)/i.test(path) ||
    /^\/mnt\/[a-z](?:\/|$)/i.test(path)
  );
}

export function windowsToWsl(windowsPath: string): string {
  const normalized = windowsPath.replace(/\\/g, '/');
  const unc = /^\/\/(?:wsl\$|wsl\.localhost)\/[^/]+(?:\/(.*))?$/i.exec(normalized);
  if (unc) return `/${unc[1] ?? ''}`;
  const match = /^([a-zA-Z]):(?:\/(.*))?$/.exec(normalized);
  if (!match) return windowsPath;
  const drive = match[1].toLowerCase();
  const rest = match[2];
  return `/mnt/${drive}${rest ? `/${rest}` : ''}`;
}

export function wslToWindows(wslPath: string, distro?: string): string {
  const match = /^\/mnt\/([a-z])(?:\/(.*))?$/i.exec(wslPath);
  if (!match) {
    return distro && wslPath.startsWith('/') && !wslPath.startsWith('//')
      ? `\\\\wsl.localhost\\${distro}${wslPath.replace(/\//g, '\\')}`
      : wslPath;
  }
  const drive = match[1].toUpperCase();
  const rest = match[2] ?? '';
  return `${drive}:\\${rest.replace(/\//g, '\\')}`;
}

export function parseWslDistroListOutput(raw: Buffer | string): string | null {
  const output = Buffer.isBuffer(raw) ? raw.toString('utf16le') : raw;
  return (
    output
      .replace(/\uFEFF/g, '')
      .split(/[\r\n]+/)
      .map((line) => line.trim())
      .find(Boolean) ?? null
  );
}

export function detectWslDistro(): string | null {
  if (platform !== 'win32') return null;
  try {
    const output = execFileSync('wsl.exe', ['-l', '-q'], {
      timeout: 5000,
      windowsHide: true,
    });
    return parseWslDistroListOutput(output);
  } catch {
    return null;
  }
}

export async function detectWslDistroAsync(): Promise<string | null> {
  if (platform !== 'win32') return null;
  return new Promise((resolve) => {
    execFile(
      'wsl.exe',
      ['-l', '-q'],
      { encoding: 'buffer', timeout: 5000, windowsHide: true },
      (error, stdout) => resolve(error ? null : parseWslDistroListOutput(stdout))
    );
  });
}

export function convertPath(path: string, target: 'wsl' | 'windows'): string {
  if (target === 'wsl') {
    return /^\/mnt\//.test(path) ? path : windowsToWsl(path);
  }
  return /^[A-Za-z]:/.test(path) ? path : wslToWindows(path);
}
