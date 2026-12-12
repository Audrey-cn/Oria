import '@testing-library/jest-dom/vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { exportLocalData } from '../../electron/modules/settings-maintenance/service';

const electron = vi.hoisted(() => ({
  getPath: vi.fn<(name: string) => string>(),
  showSaveDialog: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getPath: electron.getPath, getVersion: () => '1.0.0-test' },
  dialog: { showSaveDialog: electron.showSaveDialog },
}));

describe('privacy mask', () => {
  const storageKey = 'oria:privacy-mask';
  const shortcut = { code: 'KeyP', key: '∏', altKey: true, shiftKey: true };

  afterEach(() => {
    cleanup();
    localStorage.removeItem(storageKey);
    sessionStorage.removeItem(storageKey);
    window.dispatchEvent(
      new StorageEvent('storage', { key: storageKey, storageArea: localStorage })
    );
  });

  it('migrates the legacy setting and keeps one shortcut active across control remounts', async () => {
    sessionStorage.setItem(storageKey, 'true');
    const { PrivacyMaskControl } =
      await import('../../src/modules/oria-shell/components/PrivacyMaskControl');
    expect(localStorage.getItem(storageKey)).toBe('true');
    expect(sessionStorage.getItem(storageKey)).toBeNull();
    expect(document.documentElement.dataset.privacyMask).toBe('true');

    const view = createElement(PrivacyMaskControl, { language: 'en' });
    const button = () => screen.getByRole('button', { name: 'Screen-share privacy mask (⌥⇧P)' });
    const first = render(view);
    expect(button()).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(button());
    expect(localStorage.getItem(storageKey)).toBe('false');
    first.unmount();

    vi.resetModules();
    await import('../../src/modules/oria-shell/components/PrivacyMaskControl');
    fireEvent.keyDown(window, { ...shortcut, metaKey: true });
    fireEvent.keyDown(window, { ...shortcut, repeat: true });
    expect(localStorage.getItem(storageKey)).toBe('false');

    fireEvent.keyDown(window, shortcut);
    expect(localStorage.getItem(storageKey)).toBe('true');
    expect(document.documentElement.dataset.privacyMask).toBe('true');
    render(view);
    expect(button()).toHaveAttribute('aria-pressed', 'true');

    act(() => {
      localStorage.setItem(storageKey, 'false');
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: storageKey,
          newValue: 'false',
          storageArea: localStorage,
        })
      );
    });
    expect(document.documentElement.dataset.privacyMask).toBeUndefined();
    expect(button()).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('local data export', () => {
  let userData: string | undefined;

  afterEach(async () => {
    if (userData) await rm(userData, { recursive: true, force: true });
  });

  async function exportUserData(populate?: (root: string) => Promise<void>) {
    const root = await mkdtemp(join(tmpdir(), 'oria-privacy-export-'));
    userData = root;
    await populate?.(root);
    const filePath = join(root, 'exports', 'export.json');
    electron.getPath.mockReturnValue(root);
    electron.showSaveDialog.mockResolvedValue({ canceled: false, filePath });

    expect(await exportLocalData()).toEqual({ ok: true, filePath });
    return readFile(filePath, 'utf8');
  }

  it('includes nested vault notes and redacted settings', async () => {
    const exported = await exportUserData(async (root) => {
      const vault = join(root, 'memory-vault');
      await mkdir(join(vault, 'projects'), { recursive: true });
      await writeFile(
        join(vault, 'projects', 'roadmap.md'),
        '# Roadmap\n\nShip the desktop update.\n'
      );
      await writeFile(join(vault, 'index.md'), '# Generated index\n');
      await writeFile(join(vault, 'private.md'), '# Private\n\nPassword: test-secret-value\n');
      await writeFile(
        join(root, 'memory-vault-settings.json'),
        JSON.stringify({
          customPath: null,
          sync: { enabled: true, apiToken: 'test-structured-token' },
          label: 'Bearer testInlineCredential',
        })
      );
    });

    expect(JSON.parse(exported)).toMatchObject({
      data: {
        memoryVault: {
          notes: [
            {
              title: 'Roadmap',
              relativePath: 'projects/roadmap.md',
              body: expect.stringContaining('Ship the desktop update.'),
              tokenEstimate: expect.any(Number),
            },
          ],
          settings: {
            customPath: null,
            sync: { enabled: true },
            label: 'Bearer [REDACTED]',
          },
        },
      },
    });
    expect(exported).not.toMatch(/test-secret-value|test-structured-token|testInlineCredential/);
  });

  it('exports an empty vault when it has never been created', async () => {
    const exported = await exportUserData();
    expect(JSON.parse(exported)).toMatchObject({
      data: { memoryVault: { notes: [], settings: null } },
    });
  });
});
