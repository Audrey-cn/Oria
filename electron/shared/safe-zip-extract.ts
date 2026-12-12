import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { open as openZipFile, type Entry as ZipEntry } from 'yauzl';

export interface SafeExtractZipOptions {
  dir: string;
  onEntry?: (entry: ZipEntry) => void;
}

function isUnixSymlink(entry: ZipEntry): boolean {
  const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
  return (mode & 0o170000) === 0o120000;
}

function resolveSafeTarget(rootDir: string, entryName: string): string {
  if (!entryName || entryName.includes('\0')) {
    throw new Error(`Unsafe archive entry name: ${entryName}`);
  }
  const normalized = entryName.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new Error(`Absolute archive entry path is not allowed: ${entryName}`);
  }
  const target = path.resolve(rootDir, normalized);
  const rel = path.relative(rootDir, target);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`Archive entry escapes extraction directory: ${entryName}`);
  }
  return target;
}

/**
 * Extract a ZIP archive using yauzl directly, rejecting symlinks and path
 * traversal entries before writing any bytes to disk.
 */
export function safeExtractZip(archivePath: string, options: SafeExtractZipOptions): Promise<void> {
  const rootDir = path.resolve(options.dir);
  return new Promise((resolveExtract, rejectExtract) => {
    openZipFile(
      archivePath,
      {
        autoClose: true,
        lazyEntries: true,
        decodeStrings: true,
        validateEntrySizes: true,
        strictFileNames: true,
      },
      (openError, zipFile) => {
        if (openError || !zipFile) {
          rejectExtract(openError ?? new Error(`Unable to open ZIP archive: ${archivePath}`));
          return;
        }
        let settled = false;
        const fail = (error: unknown) => {
          if (settled) return;
          settled = true;
          try {
            zipFile.close();
          } catch {
            // Ignore close errors after failure.
          }
          rejectExtract(error);
        };

        zipFile.on('error', fail);
        zipFile.on('end', () => {
          if (settled) return;
          settled = true;
          resolveExtract();
        });

        zipFile.on('entry', (entry: ZipEntry) => {
          void (async () => {
            if (isUnixSymlink(entry)) {
              throw new Error(`Archive symbolic links are not allowed: ${entry.fileName}`);
            }
            options.onEntry?.(entry);
            const targetPath = resolveSafeTarget(rootDir, entry.fileName);
            if (entry.fileName.endsWith('/')) {
              await mkdir(targetPath, { recursive: true });
              zipFile.readEntry();
              return;
            }
            await mkdir(path.dirname(targetPath), { recursive: true });
            const readStream = await new Promise<NodeJS.ReadableStream>((res, rej) => {
              zipFile.openReadStream(entry, (streamErr, stream) => {
                if (streamErr || !stream) {
                  rej(streamErr ?? new Error(`Failed to read ZIP entry: ${entry.fileName}`));
                  return;
                }
                res(stream);
              });
            });
            await pipeline(readStream, createWriteStream(targetPath));
            zipFile.readEntry();
          })().catch(fail);
        });

        zipFile.readEntry();
      }
    );
  });
}
