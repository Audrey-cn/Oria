import { BrowserWindow, webContents } from 'electron';
import type { WindowDeliveryResult, WindowEntry, WindowRegistration, WindowType } from './types';

class WindowRegistryService {
  private windows: Map<string, WindowEntry> = new Map();
  private nextGeneration = 1;

  register(
    id: string,
    webContentsId: number,
    type: WindowType,
    sessionId?: string
  ): WindowRegistration {
    const generation = this.nextGeneration++;
    this.windows.set(id, {
      id,
      webContentsId,
      sessionId,
      type,
      generation,
    });
    return {
      id,
      generation,
      dispose: () => this.unregister(id, generation),
    };
  }

  unregister(id: string, generation?: number): boolean {
    const entry = this.windows.get(id);
    if (!entry || (generation !== undefined && entry.generation !== generation)) return false;
    return this.windows.delete(id);
  }

  getBySessionId(sessionId: string): WindowEntry | undefined {
    for (const [, entry] of this.windows) {
      if (entry.sessionId === sessionId) {
        return entry;
      }
    }
    return undefined;
  }

  getById(id: string): WindowEntry | undefined {
    return this.windows.get(id);
  }

  getByWebContentsId(webContentsId: number): WindowEntry | undefined {
    for (const entry of this.windows.values()) {
      if (entry.webContentsId === webContentsId) return entry;
    }
    return undefined;
  }

  isSessionAuthorized(webContentsId: number, sessionId: string): boolean {
    const entry = this.getByWebContentsId(webContentsId);
    if (!entry) return false;
    if (entry.type === 'main') return true;
    return entry.sessionId === sessionId;
  }

  getAll(): WindowEntry[] {
    return [...this.windows.values()];
  }

  sendToSession(sessionId: string, channel: string, ...args: unknown[]): WindowDeliveryResult {
    return this.deliver(this.sessionRecipients(sessionId), channel, () => args);
  }

  /**
   * Same recipients as `sendToSession`, but each window kind gets its own payload.
   * Needed where a payload must not cross window kinds — e.g. shared-session state
   * that only the main window may see.
   */
  sendToSessionPerRecipient(
    sessionId: string,
    channel: string,
    argsFor: (recipient: WindowType) => readonly unknown[]
  ): WindowDeliveryResult {
    return this.deliver(this.sessionRecipients(sessionId), channel, (entry) => argsFor(entry.type));
  }

  broadcast(channel: string, ...args: unknown[]): WindowDeliveryResult {
    return this.deliver([...this.windows.values()], channel, () => args);
  }

  private sessionRecipients(sessionId: string): WindowEntry[] {
    return [...this.windows.values()].filter(
      (entry) => entry.type === 'main' || entry.sessionId === sessionId
    );
  }

  private deliver(
    entries: WindowEntry[],
    channel: string,
    argsFor: (entry: WindowEntry) => readonly unknown[]
  ): WindowDeliveryResult {
    const result: WindowDeliveryResult = { attempted: 0, delivered: 0, failed: 0 };
    for (const entry of entries) {
      result.attempted += 1;
      const wc = webContents.fromId(entry.webContentsId);
      if (!wc || wc.isDestroyed()) {
        result.failed += 1;
        this.unregister(entry.id, entry.generation);
        continue;
      }

      const win = BrowserWindow.fromWebContents(wc);
      if (!win || win.isDestroyed()) {
        result.failed += 1;
        this.unregister(entry.id, entry.generation);
        continue;
      }

      try {
        wc.send(channel, ...argsFor(entry));
        result.delivered += 1;
      } catch {
        result.failed += 1;
      }
    }
    return result;
  }

  updateSessionId(id: string, sessionId: string | undefined): void {
    const entry = this.windows.get(id);
    if (entry) {
      entry.sessionId = sessionId;
    }
  }
}

export const windowRegistryService = new WindowRegistryService();

/**
 * Factory function for the DI container.
 * Creates a fresh WindowRegistryService instance — no dependencies required.
 */
export function createWindowRegistryService(): WindowRegistryService {
  return new WindowRegistryService();
}
