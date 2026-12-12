import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clipboard, dialog, ipcMain } from 'electron';

import { fsyncDirectorySync, fsyncFileSync } from '../../shared/durable-fs';
import {
  readClipboardViaPort,
  SAVE_IMAGE_MAX_BYTES,
  saveImageFromUrlViaPort,
  savePngDataUrlViaPort,
  writeClipboardViaPort,
  type ClipboardPort,
  type FetchImagePort,
  type FileWritePort,
  type SaveDialogPort,
  type SaveImagePorts,
} from './index';

/** Real OS clipboard binding (official `oria-core:writeClipboard`/`readClipboard`). */
const electronClipboardPort: ClipboardPort = {
  writeText(text) {
    clipboard.writeText(text);
  },
  readText() {
    return clipboard.readText();
  },
};

/**
 * Real http/https binding (official `resourceBufferFromUrl` http branch),
 * hardened with the slice size cap: the request is aborted as soon as the
 * accumulated body exceeds `SAVE_IMAGE_MAX_BYTES`, so an oversized download
 * never buffers fully in memory. The pure helper re-checks the final buffer
 * size as the authoritative fail-closed gate.
 */
const nodeFetchImagePort: FetchImagePort = {
  fetch(url) {
    const parsed = new URL(url);
    const client = parsed.protocol === 'https:' ? https : http;

    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      const succeed = (value: { buffer: Uint8Array; mimeType: string }) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };

      const request = client.get(parsed, (response) => {
        if ((response.statusCode || 500) >= 400) {
          fail(new Error(`Failed to fetch ${url}: ${response.statusCode}`));
          response.resume();
          return;
        }

        const chunks: Buffer[] = [];
        let received = 0;
        response.on('error', fail);
        response.on('data', (chunk: Buffer) => {
          if (settled) return;
          received += chunk.length;
          if (received > SAVE_IMAGE_MAX_BYTES) {
            fail(
              new Error(
                `Failed to fetch ${url}: response exceeds the ${SAVE_IMAGE_MAX_BYTES} byte limit`
              )
            );
            request.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          succeed({
            buffer: Buffer.concat(chunks),
            mimeType: String(response.headers['content-type'] || 'application/octet-stream'),
          });
        });
      });

      request.on('error', fail);
    });
  },
};

/**
 * Real save-dialog binding. New CC dialog posture follows
 * `filesystem:saveFile` (no parent window argument); title and default name
 * match the official `saveImageFromUrl`.
 */
const electronSaveDialogPort: SaveDialogPort = {
  async showSave(options) {
    const result = await dialog.showSaveDialog({
      title: options.title,
      defaultPath: options.defaultPath,
    });
    return { canceled: result.canceled, filePath: result.filePath ?? null };
  },
};

/**
 * Real atomic write: temp file in the target directory → fsync → rename over
 * the target → fsync the directory entry. On any failure the temp file is
 * removed, so a failed save never leaves a partial image behind.
 */
const nodeFileWritePort: FileWritePort = {
  async writeAtomic(filePath, data) {
    const directory = path.dirname(filePath);
    await fs.mkdir(directory, { recursive: true });
    const temporary = path.join(directory, `.${path.basename(filePath)}.${process.pid}.tmp`);
    try {
      await fs.writeFile(temporary, data);
      fsyncFileSync(temporary);
      await fs.rename(temporary, filePath);
      fsyncDirectorySync(directory);
    } finally {
      await fs.unlink(temporary).catch(() => undefined);
    }
  },
};

function defaultSaveImagePorts(): SaveImagePorts {
  return {
    fetch: nodeFetchImagePort,
    saveDialog: electronSaveDialogPort,
    fileWrite: nodeFileWritePort,
  };
}

let activeClipboardPort: ClipboardPort = electronClipboardPort;
let activeSaveImagePorts: SaveImagePorts = defaultSaveImagePorts();

/**
 * Test-only seam: swap any of the clipboard/fetch/dialog/write ports; pass
 * `null` to restore the real bindings. IPC tests drive deterministic content
 * through the ports instead of touching the real clipboard, network, dialog,
 * or disk. Production callers never use this.
 */
export function setClipboardBridgePortsForTesting(
  ports: Partial<{ clipboard: ClipboardPort } & SaveImagePorts> | null
): void {
  if (!ports) {
    activeClipboardPort = electronClipboardPort;
    activeSaveImagePorts = defaultSaveImagePorts();
    return;
  }
  activeClipboardPort = ports.clipboard ?? electronClipboardPort;
  activeSaveImagePorts = {
    fetch: ports.fetch ?? nodeFetchImagePort,
    saveDialog: ports.saveDialog ?? electronSaveDialogPort,
    fileWrite: ports.fileWrite ?? nodeFileWritePort,
  };
}

export function registerClipboardBridgeIpc(): void {
  // Official `oria-core:writeClipboard` semantics: coerce like the official and
  // never throw across IPC — port errors come back as an error envelope.
  ipcMain.handle('clipboard:write', (_event, text: unknown) =>
    writeClipboardViaPort(text, activeClipboardPort)
  );

  // Official `oria-core:readClipboard` semantics, wrapped in the New CC
  // envelope (`{ ok, text }`) so a clipboard error cannot reject the invoke.
  ipcMain.handle('clipboard:read', () => readClipboardViaPort(activeClipboardPort));

  // Official `oria-core:saveImageFromUrl` semantics, hardened: http/https only
  // (no file:/data: exfiltration path), fixed 16 MB cap, atomic write. The
  // outcome is an envelope carrying the official boolean as `saved`.
  ipcMain.handle('clipboard:saveImageFromUrl', (_event, url: unknown) =>
    saveImageFromUrlViaPort(url, activeSaveImagePorts)
  );

  // Independent Oria-native PNG save (not a saveImageFromUrl variant): the
  // renderer passes only a self-contained PNG data URL plus a title hint; the
  // main process re-validates the PNG and size cap and lets the native dialog
  // choose the destination. The caller can never name a write path, and the
  // http/https-only `saveImageFromUrl` gate above stays exactly as strict.
  ipcMain.handle('clipboard:savePngDataUrl', (_event, dataUrl: unknown, title: unknown) =>
    savePngDataUrlViaPort(dataUrl, title, activeSaveImagePorts)
  );
}
