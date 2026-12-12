import { botStrings } from './strings';
import type { BotLanguage } from './types';

export interface BotAttachment {
  id: string;
  kind: 'file' | 'directory';
  name: string;
  path?: string;
  size?: number;
  type?: string;
  file?: File;
  entries?: string[];
}

function filePath(file?: File | null) {
  if (!file) return undefined;
  const legacy = (file as File & { path?: string }).path;
  if (legacy) return legacy;
  try {
    return window.electronAPI?.plugins?.getPathForFile?.(file) || undefined;
  } catch {
    return undefined;
  }
}

export function botAttachmentKey(item: BotAttachment) {
  return JSON.stringify([
    item.kind,
    item.path ?? item.name,
    item.size,
    item.type,
    item.file?.lastModified,
  ]);
}

export function hasBotTransferFiles(data: DataTransfer) {
  return (
    Array.from(data.types ?? []).includes('Files') ||
    Array.from(data.items ?? []).some((item) => item.kind === 'file') ||
    (data.files?.length ?? 0) > 0
  );
}

async function directoryEntries(entry: FileSystemDirectoryEntry): Promise<string[] | undefined> {
  try {
    const reader = entry.createReader();
    const names: string[] = [];
    // Chromium returns a directory in batches. Read every batch, without recursing.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
        reader.readEntries(resolve, reject)
      );
      if (!batch.length) return names;
      names.push(...batch.map((child) => `${child.name}${child.isDirectory ? '/' : ''}`));
    }
  } catch {
    // The folder reference is still useful if its shallow listing is inaccessible.
    return undefined;
  }
}

/** Capture the protected transfer store synchronously, before any directory reads yield. */
export async function collectBotAttachments(data: DataTransfer): Promise<BotAttachment[]> {
  const files = Array.from(data.files ?? []);
  const sources = Array.from(data.items ?? []).flatMap((item) => {
    if (item.kind !== 'file') return [];
    let entry: FileSystemEntry | null = null;
    try {
      entry = item.webkitGetAsEntry?.() ?? null;
    } catch {
      // Fall back to FileList on hosts without the entry API.
    }
    let file: File | undefined;
    try {
      file = item.getAsFile?.() ?? undefined;
    } catch {
      // FileList remains available on some hosts when the item accessor fails.
    }
    file ??= files.find((value) => value.name === entry?.name);
    return file || entry ? [{ file, entry }] : [];
  });
  for (const file of files) {
    if (!sources.some((source) => source.file === file)) {
      sources.push({ file, entry: null });
    }
  }
  const attachments = await Promise.all(
    sources.map(async ({ file, entry }): Promise<BotAttachment> => {
      const directory = entry?.isDirectory === true;
      return {
        id: crypto.randomUUID(),
        kind: directory ? 'directory' : 'file',
        name: entry?.name || file?.name || 'attachment',
        path: filePath(file),
        ...(directory
          ? { entries: await directoryEntries(entry as FileSystemDirectoryEntry) }
          : { file: file ?? undefined, size: file?.size, type: file?.type || undefined }),
      };
    })
  );
  return [...new Map(attachments.map((item) => [botAttachmentKey(item), item])).values()];
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error ?? new Error('Could not read attachment.'));
    reader.onabort = () => reject(new Error('Attachment read cancelled.'));
    reader.readAsDataURL(file);
  });
}

function supportsNativeAttachment(item: BotAttachment) {
  return (
    item.kind === 'file' &&
    !!item.file &&
    (/^(text\/|application\/(pdf|json|xml|javascript|x-yaml)(?:$|;)|image\/(png|jpeg|gif|webp)(?:$|;))/i.test(
      item.type ?? ''
    ) ||
      /\.(txt|md|csv|tsv|json|jsonl|yaml|yml|xml|html|css|js|jsx|ts|tsx|py|sh|rs|go|java|c|h|cpp|log|pdf|png|jpe?g|gif|webp)$/i.test(
        item.name
      ))
  );
}

export async function prepareBotPrompt(
  input: string,
  attachments: readonly BotAttachment[],
  language: BotLanguage,
  isCurrent: () => boolean
) {
  const t = botStrings(language);
  const references = attachments.map((item) => {
    const fields = [
      `${item.kind === 'directory' ? t.attachmentFolder : t.attachmentFile}: ${JSON.stringify(item.name + (item.kind === 'directory' ? '/' : ''))}`,
      ...(item.path ? [`  ${t.attachmentPath}: ${JSON.stringify(item.path)}`] : []),
      ...(item.size !== undefined ? [`  ${item.size} ${t.bytes}`] : []),
      ...(item.type ? [`  ${t.attachmentType}: ${item.type}`] : []),
      ...(item.entries
        ? [
            `  ${t.attachmentContents}: ${item.entries.map((name) => JSON.stringify(name)).join(', ') || '[]'}`,
          ]
        : []),
    ];
    return `- ${fields.join('\n')}`;
  });
  const text = [
    input.trim() || (attachments.length ? t.attachmentPrompt : ''),
    ...(references.length ? [`${t.attachments}:\n${references.join('\n')}`] : []),
  ].join('\n\n');
  const attachmentIds = new Set<string>();
  const save = window.electronAPI?.filesystem?.saveClipboardFile;
  if (save) {
    for (const item of attachments.filter(supportsNativeAttachment)) {
      if (!isCurrent()) throw new Error(t.attachmentFailed);
      const base64 = await readBase64(item.file!);
      if (!isCurrent()) throw new Error(t.attachmentFailed);
      const result = await save(item.name, base64);
      const id = result.attachmentId ?? result.filePath;
      if (!result.success || !id || !/^sha256:[a-f0-9]{64}$/.test(id)) {
        throw new Error(result.error || t.attachmentFailed);
      }
      attachmentIds.add(id);
    }
  }
  if (attachmentIds.size > 10) throw new Error(t.attachmentLimit);
  return { text, attachmentIds: [...attachmentIds] };
}
