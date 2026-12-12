import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { basename } from 'node:path';
import { app, BrowserWindow } from 'electron';
import type { ProgressInfo, UpdateDownloadedEvent } from 'electron-updater';
import { checkPublicReleases, prepareOffer, type Offer } from './releases';

export interface UpdateState {
  available: boolean;
  version?: string;
  status: 'available' | 'current' | 'error' | 'downloading' | 'ready' | 'unavailable';
  canInstall?: boolean;
  percent?: number;
}

function sendToRenderer(channel: string, ...args: unknown[]): void {
  for (const window of BrowserWindow.getAllWindows()) {
    try {
      if (window.isDestroyed() || window.webContents.isDestroyed()) continue;
      window.webContents.send(channel, ...args);
    } catch {
      // A window can close between enumeration and send. Other windows still need the event.
    }
  }
}

export class AutoUpdaterService {
  private currentVersion?: string;
  private checking?: Promise<UpdateState>;
  private offer?: Offer;
  private downloading?: Promise<boolean>;
  private percent = 0;
  private readyFile?: string;
  private installing = false;

  initialize(): void {
    if (this.isEnabled()) this.currentVersion = app.getVersion();
  }

  isEnabled(): boolean {
    return app.isPackaged === true;
  }

  async checkForUpdates(): Promise<UpdateState> {
    if (!this.currentVersion) this.initialize();
    if (!this.currentVersion) return { available: false, status: 'unavailable' };
    if (this.offer && (this.downloading || this.readyFile)) {
      return {
        available: true,
        version: this.offer.version,
        status: this.readyFile ? 'ready' : 'downloading',
        percent: this.percent,
        canInstall: true,
      };
    }
    this.checking ??= this.check(this.currentVersion).finally(() => {
      this.checking = undefined;
    });
    return this.checking;
  }

  private async check(current: string): Promise<UpdateState> {
    this.offer = undefined;
    try {
      const { release, available } = await checkPublicReleases(current);
      const { version } = release;
      if (!available) {
        sendToRenderer('auto-updater:update-not-available');
        return { available, version, status: 'current' };
      }
      // A missing native module or manifest still leaves a valid manual release.
      this.offer = await prepareOffer(release).catch(() => undefined);
      const canInstall = !!this.offer;
      sendToRenderer('auto-updater:update-available', { version, canInstall });
      return { available, version, status: 'available', canInstall };
    } catch {
      sendToRenderer('auto-updater:error', { message: 'Update check failed' });
      return { available: false, status: 'error' };
    }
  }

  async downloadUpdate(): Promise<boolean> {
    if (this.downloading) return this.downloading;
    if (!this.offer || this.checking || this.readyFile) return false;
    this.percent = 0;
    this.downloading = this.transfer(this.offer).finally(() => {
      this.downloading = undefined;
    });
    return this.downloading;
  }

  private async transfer(offer: Offer): Promise<boolean> {
    const { updater, version, fileName, sha512 } = offer;
    let verifiedFile: string | undefined;
    const onDownloaded = (event: UpdateDownloadedEvent) => {
      if (event.version === version && event.sha512 === sha512 && event.path === fileName) {
        verifiedFile = event.downloadedFile;
      }
    };
    const onProgress = ({ percent, bytesPerSecond, transferred, total }: ProgressInfo) => {
      if (!Number.isFinite(percent)) return;
      this.percent = Math.min(100, Math.max(0, percent));
      sendToRenderer('auto-updater:download-progress', {
        percent: this.percent,
        bytesPerSecond,
        transferred,
        total,
      });
    };
    updater.on('update-downloaded', onDownloaded);
    updater.on('download-progress', onProgress);
    try {
      // BaseUpdater emits update-downloaded before its final cache work has completed.
      const files = await updater.downloadUpdate();
      if (!verifiedFile || basename(verifiedFile) !== fileName || files[0] !== verifiedFile) {
        throw new Error('Unexpected installer');
      }
      this.readyFile = verifiedFile;
      this.percent = 100;
      sendToRenderer('auto-updater:update-downloaded');
      return true;
    } catch {
      sendToRenderer('auto-updater:error', { message: 'Update download failed' });
      return false;
    } finally {
      updater.off('update-downloaded', onDownloaded);
      updater.off('download-progress', onProgress);
    }
  }

  async quitAndInstall(): Promise<boolean> {
    if (!this.offer || !this.readyFile || this.installing) return false;
    const { updater, sha512 } = this.offer;
    this.installing = true;
    const failed = () => {
      if (!this.installing) return;
      this.installing = false;
      this.readyFile = undefined;
      this.offer = undefined;
      sendToRenderer('auto-updater:error', { message: 'Update installation failed' });
    };
    try {
      // The pending file can change while the restart prompt is open. Check it
      // before AppImageUpdater can remove the old image or NSIS can run it.
      const hash = createHash('sha512');
      for await (const chunk of createReadStream(this.readyFile)) hash.update(chunk);
      if (hash.digest('base64') !== sha512) {
        failed();
        return false;
      }
      // quitAndInstall returns void and can signal failure synchronously via 'error'.
      updater.once('error', failed);
      updater.quitAndInstall(false, true);
    } catch {
      failed();
    }
    return this.installing;
  }
}

export const autoUpdaterService = new AutoUpdaterService();
