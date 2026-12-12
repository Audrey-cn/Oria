/**
 * Browser preview mock helpers — standalone utilities for the dev preview runtime.
 * Extracted from handlers.ts for maintainability.
 */

import type { BrowserRuntimeState, FilesystemNode, ToolApi } from './state';
import { MOCK_WORKSPACE } from './state';

export function chunkText(value: string, chunkSize = 18) {
  const chars = Array.from(value);
  const chunks: string[] = [];
  for (let index = 0; index < chars.length; index += chunkSize) {
    chunks.push(chars.slice(index, index + chunkSize).join(''));
  }
  return chunks.length > 0 ? chunks : [value];
}

export function directoryEntries(state: BrowserRuntimeState, dirPath: string): FilesystemNode[] {
  const prefix = dirPath.endsWith('\\') ? dirPath : `${dirPath}\\`;
  const names = new Map<string, FilesystemNode>();

  for (const filePath of Object.keys(state.files)) {
    if (!filePath.startsWith(prefix)) continue;
    const rest = filePath.slice(prefix.length);
    const [name] = rest.split('\\');
    if (!name) continue;
    const isDirectory = rest.includes('\\');
    names.set(name, {
      name,
      path: `${prefix}${name}`,
      isDirectory,
    });
  }

  return [...names.values()].sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export function upsertDirectoryEntry(state: BrowserRuntimeState, filePath: string) {
  const normalized = filePath.replace(/\//g, '\\');
  if (normalized.startsWith(`${MOCK_WORKSPACE}\\`)) return normalized;
  return `${MOCK_WORKSPACE}\\${normalized.replace(/^\\+/, '')}`;
}

function publicNamedProfile(value: unknown): value is string {
  return (
    typeof value === 'string' && value !== 'default' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)
  );
}

export function browserProfileCreateName(value: unknown): string {
  const invalid = () => new Error('Invalid Profile create input');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const input = value as Record<string, unknown>;
  const name = input.name;
  if (
    Object.keys(input).some(
      (key) => !['name', 'cloneSource', 'description', 'soul', 'model', 'provider'].includes(key)
    ) ||
    !Object.prototype.hasOwnProperty.call(input, 'name')
  ) {
    throw invalid();
  }
  if (!publicNamedProfile(name)) throw invalid();
  for (const key of ['description', 'soul', 'model', 'provider']) {
    if (input[key] !== undefined && typeof input[key] !== 'string') throw invalid();
  }
  const source = input.cloneSource === undefined ? { kind: 'none' } : input.cloneSource;
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw invalid();
  const cloneSource = source as Record<string, unknown>;
  if (cloneSource.kind === 'none') {
    if (
      Object.keys(cloneSource).length !== 1 ||
      !Object.prototype.hasOwnProperty.call(cloneSource, 'kind')
    ) {
      throw invalid();
    }
    return name;
  }
  const profile = cloneSource.profile;
  if (
    cloneSource.kind !== 'profile' ||
    Object.keys(cloneSource).length !== 2 ||
    !Object.prototype.hasOwnProperty.call(cloneSource, 'kind') ||
    !Object.prototype.hasOwnProperty.call(cloneSource, 'profile')
  ) {
    throw invalid();
  }
  if (profile !== null && !publicNamedProfile(profile)) throw invalid();
  return name;
}

export function makeUnsubscribe<T>(set: Set<(event: T) => void>, callback: (event: T) => void) {
  set.add(callback);
  return () => set.delete(callback);
}

export function emit<T>(set: Set<(event: T) => void>, event: T) {
  set.forEach((listener) => listener(event));
}

export function classifyRiskFromCommand(
  command: string
): Awaited<ReturnType<NonNullable<ToolApi['classifyRisk']>>> {
  const lower = command.toLowerCase();
  if (/\b(rm|del|remove-item|format|shutdown)\b/.test(lower)) {
    return {
      risk: 'dangerous',
      category: 'destructive',
      reason: 'Preview detected a destructive command pattern.',
    };
  }
  if (/\b(npm|pnpm|yarn|git|powershell|cmd)\b/.test(lower)) {
    return { risk: 'cautious', category: 'shell', reason: 'Preview detected a shell command.' };
  }
  return { risk: 'safe', category: 'read', reason: 'Preview treats this as a read-only action.' };
}

export function makeBrowserPreviewImageDataUrl(url: string, title?: string) {
  // Evidence and thumbnail consumers only accept raster images. Draw the
  // preview with literal text so page metadata never becomes executable markup.
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 400;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Preview screenshot canvas is unavailable.');

  context.fillStyle = '#f9f9f9';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#ededed';
  context.fillRect(32, 32, 576, 42);
  for (const [index, color] of ['#fa423e', '#ffd240', '#40c977'].entries()) {
    context.fillStyle = color;
    context.beginPath();
    context.arc(54 + index * 22, 53, 6, 0, 2 * Math.PI);
    context.fill();
  }
  context.fillStyle = '#ffffff';
  context.fillRect(124, 43, 410, 20);
  context.fillRect(64, 112, 512, 190);
  context.fillStyle = '#5d5d5d';
  context.font = '12px sans-serif';
  context.fillText(url, 140, 57, 380);
  context.fillStyle = '#1a1c1f';
  context.font = 'bold 24px sans-serif';
  context.fillText(title || url || 'Browser preview', 96, 176, 448);
  context.fillStyle = '#5d5d5d';
  context.font = '14px sans-serif';
  context.fillText('Browser test runtime screenshot evidence', 96, 214);
  context.font = '12px sans-serif';
  context.fillText('Mock capture', 96, 263);
  const png = canvas.toDataURL('image/png');
  if (!png.startsWith('data:image/png;base64,')) {
    throw new Error('Preview screenshot canvas failed to encode a PNG.');
  }
  return png;
}
