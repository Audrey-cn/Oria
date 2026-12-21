import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import {
  desktopPreferenceDefaults,
  desktopPreferenceFields,
  type DesktopPreferences,
} from '../../shared/desktop-preferences';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { ensureParentDir } from '../../shared/fs-utils';
import type { WindowEntry } from '../window-registry';

interface StoredSession {
  id: string;
  ownerWindowId?: string;
  title: string;
  description: string;
  updatedAt: string;
  messages: { id: string; role: 'user' | 'assistant'; content: string; timestamp: string }[];
}

export interface StoredSettings extends Omit<DesktopPreferences, 'theme'> {
  theme: string;
  // Older files carry a factory theme that was never the desktop's theme choice.
  desktopThemeManaged?: boolean;
  /** Absent on profiles that still use the renderer-only onboarding flag. */
  onboardingPending?: boolean;
  modelProvider: string;
  modelName: string;
  temperature: number;
  maxTokens: number;
  /**
   * User's SSH capability choice (mirrors the `enableSSH` feature flag).
   * Absent = never chosen → the flag default applies. Persisted so the
   * Settings toggle survives restarts; see applyPersistedFeatureFlags.
   */
  enableSSH?: boolean;
  allowPlaywrightAutoDownload?: boolean;
  dreamLightModelId?: string;
}

interface StoreData {
  sessions: StoredSession[];
  settings: StoredSettings;
}

function getStorePath(): string {
  const userDataPath = app.getPath('userData');
  return join(userDataPath, 'store.json');
}

function readStore(mode: 'read' | 'strict' = 'read'): StoreData {
  try {
    const raw = readFileSync(getStorePath(), 'utf-8');
    return JSON.parse(raw) as StoreData;
  } catch (error) {
    // A missing store gets defaults. Strict callers propagate read and parse failures.
    if (mode === 'strict' && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { sessions: [], settings: defaultSettings() };
  }
}

function writeStore(data: StoreData): void {
  const storePath = getStorePath();
  ensureParentDir(storePath);
  const temporary = storePath + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, JSON.stringify(data, null, 2), { mode: 0o600, flag: 'wx' });
    renameSync(temporary, storePath);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function defaultSettings(): StoredSettings {
  return {
    theme: 'dark',
    windowCloseBehavior: 'keep_daemon',
    closeToCompanion: desktopPreferenceDefaults.closeToCompanion,
    companionDock: desktopPreferenceDefaults.companionDock,
    modelProvider: 'anthropic',
    modelName: 'claude-sonnet-4-20250514',
    temperature: 0.7,
    maxTokens: 4096,
  };
}

function assertSessionOwnership(caller: WindowEntry, existing: StoredSession | undefined): void {
  if (existing && caller.type !== 'main' && existing.ownerWindowId !== caller.id) {
    throw new Error('Session ownership required.');
  }
}

export const sessionStore = {
  getSessions(): StoredSession[] {
    return readStore().sessions;
  },

  saveSession(caller: WindowEntry, session: StoredSession): void {
    if (typeof session?.id !== 'string') throw new Error('Session ID must be a string.');
    const data = readStore('strict');
    const index = data.sessions.findIndex((s) => s.id === session.id);
    const existing = data.sessions[index];
    assertSessionOwnership(caller, existing);
    const stored = {
      ...session,
      ownerWindowId: caller.type === 'main' ? existing?.ownerWindowId : caller.id,
    };
    if (index >= 0) {
      data.sessions[index] = stored;
    } else {
      data.sessions.unshift(stored);
    }
    writeStore(data);
  },

  deleteSession(caller: WindowEntry, id: string): void {
    const data = readStore('strict');
    const index = data.sessions.findIndex((s) => s.id === id);
    if (index < 0) return;
    assertSessionOwnership(caller, data.sessions[index]);
    data.sessions.splice(index, 1);
    writeStore(data);
  },

  getSettings(options?: { strict?: boolean }): StoredSettings {
    return readStore(options?.strict ? 'strict' : 'read')?.settings;
  },

  getDesktopTheme(): DesktopPreferences['theme'] {
    const stored = readStore()?.settings;
    if (stored?.desktopThemeManaged === true) {
      return desktopPreferenceFields.theme.safeParse(stored.theme).data;
    }
    return undefined;
  },

  saveSettings(settings: Partial<StoredSettings>): StoredSettings {
    const data = readStore('strict');
    if (
      !Array.isArray(data.sessions) ||
      !data.settings ||
      typeof data.settings !== 'object' ||
      Array.isArray(data.settings)
    )
      throw new Error('Invalid settings store');
    data.settings = { ...data.settings, ...settings };
    writeStore(data);
    return data.settings;
  },

  updateMessage(
    caller: WindowEntry,
    sessionId: string,
    messageIndex: number,
    newContent: string
  ): void {
    const data = readStore('strict');
    const session = data.sessions.find((s) => s.id === sessionId);
    if (!session) throw new Error(`Session "${sessionId}" not found.`);
    assertSessionOwnership(caller, session);
    if (messageIndex < 0 || messageIndex >= session.messages.length) {
      throw new Error(`Message index ${messageIndex} out of range for session "${sessionId}".`);
    }
    session.messages[messageIndex].content = newContent;
    session.updatedAt = new Date().toISOString();
    writeStore(data);
  },

  resumeSession(id: string): {
    sessionId: string;
    lastMessage: StoredSession['messages'][number] | null;
    messageCount: number;
  } {
    const data = readStore();
    const session = data.sessions.find((s) => s.id === id);
    if (!session) throw new Error(`Session "${id}" not found.`);
    const lastMessage =
      session.messages.length > 0 ? session.messages[session.messages.length - 1] : null;
    return { sessionId: session.id, lastMessage, messageCount: session.messages.length };
  },

  forkSession(caller: WindowEntry, id: string, fromMessageIndex?: number): StoredSession {
    const data = readStore('strict');
    const source = data.sessions.find((s) => s.id === id);
    if (!source) throw new Error(`Session "${id}" not found.`);
    assertSessionOwnership(caller, source);
    const sliceEnd = fromMessageIndex !== undefined ? fromMessageIndex + 1 : source.messages.length;
    const forkedMessages = source.messages.slice(0, sliceEnd).map((m) => ({
      ...m,
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    }));
    const forked: StoredSession = {
      id: `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      ownerWindowId: caller.type === 'main' ? undefined : caller.id,
      title: `${source.title} (fork)`,
      description: `Forked from "${source.title}"`,
      updatedAt: new Date().toISOString(),
      messages: forkedMessages,
    };
    data.sessions.unshift(forked);
    writeStore(data);
    return forked;
  },

  exportSession(id: string, format: 'json' | 'markdown' = 'markdown'): string {
    const data = readStore();
    const session = data.sessions.find((s) => s.id === id);
    if (!session) throw new Error(`Session "${id}" not found.`);
    if (format === 'json') {
      return JSON.stringify(session, null, 2);
    }
    const lines = [
      `# ${session.title}`,
      session.description ? `> ${session.description}` : '',
      `Exported: ${new Date().toISOString()}`,
      '',
      '---',
      '',
    ];
    for (const msg of session.messages) {
      const role = msg.role === 'assistant' ? 'Assistant' : 'User';
      lines.push(`### ${role} (${msg.timestamp})`);
      lines.push('');
      lines.push(msg.content);
      lines.push('');
      lines.push('---');
      lines.push('');
    }
    return lines.join('\n');
  },
};
