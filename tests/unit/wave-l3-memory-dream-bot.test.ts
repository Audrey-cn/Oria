import '@testing-library/jest-dom/vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import * as dreamScheduler from '../../electron/modules/memory/dream-scheduler';
import { BotShell } from '../../src/modules/bot-shell/components/BotShell';
import { useBotShellMode } from '../../src/modules/bot-shell/hooks/useBotShellMode';
import { useAppStore } from '../../src/stores/useAppStore';
import { MemoryStarmapWorkspace } from '../../src/widgets/memory-starmap/MemoryStarmapWorkspace';
import { MemorySettingsSection } from '../../src/widgets/settings-shell/ui/MemorySettingsSection';

let userDataPath: string;
vi.mock('electron', () => ({
  app: { getPath: () => userDataPath },
}));

const { settings, pendingLaunchTask } = useAppStore.getInitialState();

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  useAppStore.setState({ settings, pendingLaunchTask });
});

it('keeps desktop capabilities but omits the vault and its injection recorder when memory is disabled', async () => {
  userDataPath = await mkdtemp(join(tmpdir(), 'oria-wave-l3-gateway-'));
  try {
    const { contextEngineService } = await import('../../electron/modules/context-engine/service');
    const { saveVaultNote } = await import('../../electron/modules/memory/vault');
    const marker = 'Wave L3 gateway recall';
    await saveVaultNote(join(userDataPath, 'memory-vault'), {
      title: marker,
      category: 'project',
      body: 'Context used to verify gateway recall.',
      userCreated: true,
    });

    const enabled = await contextEngineService.prepareWorkbenchContextForGateway();
    expect(enabled.text).toContain(marker);
    expect(enabled.record).toBeTypeOf('function');

    const disabled = await contextEngineService.prepareWorkbenchContextForGateway('disabled');
    expect(disabled.text).toContain('Engines & Routing');
    expect(disabled.text).not.toContain(marker);
    expect(disabled.record).toBeUndefined();
  } finally {
    await rm(userDataPath, { recursive: true, force: true });
  }
});

describe('Memory settings', () => {
  it('writes the persistent-memory toggle to both Core and the desktop store', async () => {
    const values = { memoryEnabled: true, userProfileEnabled: true };
    const saveMemoryConfig = vi.fn(async ({ patch }) => ({
      ok: true,
      values: { ...values, ...patch },
    }));
    const saveSettings = vi.fn(async (patch) => patch);
    vi.stubGlobal('electronAPI', {
      oriaCore: { getMemoryConfig: async () => ({ values }), saveMemoryConfig },
      store: { saveSettings },
    });
    render(createElement(MemorySettingsSection, { language: 'en' }));
    const toggle = await screen.findByRole('switch', { name: 'Persistent memory' });
    fireEvent.click(toggle);

    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).not.toBeChecked();
    expect(saveMemoryConfig).toHaveBeenCalledExactlyOnceWith({
      profile: null,
      patch: { memoryEnabled: false, userProfileEnabled: false },
    });
    expect(saveSettings).toHaveBeenCalledExactlyOnceWith({ memoryEnabled: false });
  });

  it('disables Finder when the folder bridge is unavailable', () => {
    vi.stubGlobal('electronAPI', {});
    render(createElement(MemorySettingsSection, { language: 'en' }));
    expect(screen.getByRole('button', { name: 'Open in Finder' })).toBeDisabled();
  });

  it('reports both Finder failure responses and rejected requests', async () => {
    const openFolder = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'Vault folder missing' })
      .mockRejectedValueOnce(new Error('Finder did not respond'));
    vi.stubGlobal('electronAPI', { memoryVault: { openFolder } });
    render(createElement(MemorySettingsSection, { language: 'en' }));
    const button = screen.getByRole('button', { name: 'Open in Finder' });

    fireEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent('Vault folder missing');
    fireEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent('Finder did not respond');
  });
});

it('enforces the desktop bubble cap and honors dismissal until the next day', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 8, 9));
  const input = {
    sparks: ['one', 'two', 'three'].map((id) => ({
      id,
      title: id,
      insight: id,
      actionPrompt: id,
    })),
    idleMinutes: 10,
    dailyLimit: 2,
  };

  expect(dreamScheduler.selectDesktopCompanionBubble(input)?.sparkId).toBe('one');
  expect(dreamScheduler.selectDesktopCompanionBubble(input)?.sparkId).toBe('two');
  expect(dreamScheduler.selectDesktopCompanionBubble(input)).toBeNull();

  vi.setSystemTime(new Date(2026, 11, 9, 9));
  expect(dreamScheduler.selectDesktopCompanionBubble(input)?.sparkId).toBe('one');
  dreamScheduler.dismissCompanionBubblesForToday();
  expect(dreamScheduler.selectDesktopCompanionBubble(input)).toBeNull();

  vi.setSystemTime(new Date(2026, 11, 10, 9));
  expect(dreamScheduler.selectDesktopCompanionBubble(input)?.sparkId).toBe('one');
});

describe('Bot shell navigation', () => {
  it('keeps the active surface when the landing preference changes after switching', () => {
    const { result } = renderHook(() => useBotShellMode('en'));
    expect(result.current.isBotsMode).toBe(false);
    act(() => result.current.switchToBots());
    expect(result.current.isBotsMode).toBe(true);

    const setLanding = (defaultLandingMode: 'bots' | 'workbench') =>
      act(() => useAppStore.getState().updateSettings({ defaultLandingMode }));
    setLanding('bots');
    setLanding('workbench');
    expect(result.current.isBotsMode).toBe(true);

    render(result.current.modeToggle);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Workbench' }));
    expect(result.current.isBotsMode).toBe(false);
    setLanding('bots');
    expect(result.current.isBotsMode).toBe(false);
  });

  it('honors a pending launch over the initial landing preference and keeps that surface after consumption', () => {
    useAppStore.getState().updateSettings({ defaultLandingMode: 'bots' });
    useAppStore.getState().setPendingLaunchTask({ space: 'workbench', prompt: 'Review the plan' });
    const { result } = renderHook(() => useBotShellMode('en'));
    expect(result.current.isBotsMode).toBe(false);

    act(() => {
      useAppStore.getState().consumePendingLaunchTask('workbench');
    });
    expect(result.current.isBotsMode).toBe(false);
    act(() => useAppStore.getState().updateSettings({ defaultLandingMode: 'workbench' }));
    act(() => useAppStore.getState().updateSettings({ defaultLandingMode: 'bots' }));
    expect(result.current.isBotsMode).toBe(false);
  });

  it('jumps to Chief Bot from the global task inbox and closes it', async () => {
    const task: BotTaskRecord = {
      id: 'chief-task',
      botId: 'default',
      title: 'Chief background task',
      prompt: 'Review the plan',
      tier: 'overnight',
      backend: 'oriaCore',
      status: 'running',
      budget: { maxDurationMs: 60_000, maxRetries: 1, checkpointIntervalMs: 10_000 },
      createdAt: 1,
      updatedAt: 1,
      retryCount: 0,
      approvals: [],
      tokenUsage: { input: 0, output: 0, total: 0 },
      eventSeq: 0,
    };
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        listProfiles: async () => ['reviewer'],
        getProfileCatalog: async () => ({
          activeProfile: null,
          profiles: [
            { profile: null, name: 'Chief' },
            { profile: 'reviewer', name: 'Reviewer' },
          ],
        }),
        listSessions: async () => [],
      },
      botTaskLedger: { list: async () => [task], onChanged: () => () => {} },
    });
    render(createElement(BotShell, { language: 'en', onSwitchToWorkbench: () => {} }));
    fireEvent.click(await screen.findByRole('button', { name: 'Select Bot Reviewer' }));
    await screen.findByRole('heading', { name: 'Reviewer' });
    fireEvent.click(screen.getByRole('button', { name: 'Inbox' }));
    const inbox = screen.getByRole('dialog', { name: 'Task inbox' });
    fireEvent.click(await within(inbox).findByRole('button', { name: task.title }));

    expect(screen.queryByRole('dialog', { name: 'Task inbox' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Select Bot Chief' })).toHaveAttribute(
      'aria-current',
      'true'
    );
  });
});

it('matches Starmap search by body and tag and marks the selected note body as sensitive', async () => {
  vi.stubGlobal('electronAPI', {
    memoryVault: {
      list: async () => ({
        notes: [
          { id: 'body', title: 'Trip plans', body: 'Bring the Telescope.' },
          { id: 'tag', title: 'Reading list', body: 'Collect these books.', tags: ['Astronomy'] },
          { id: 'other', title: 'Shopping', body: 'Buy apples.' },
        ],
      }),
    },
  });
  render(createElement(MemoryStarmapWorkspace, { language: 'en' }));
  fireEvent.click(await screen.findByRole('button', { name: /Connection index/ }));
  const search = screen.getByRole('textbox', { name: 'Search memories' });

  fireEvent.change(search, { target: { value: '  telescope  ' } });
  expect(screen.getByRole('button', { name: /^Trip plans ·/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Shopping ·/ })).toBeNull();

  fireEvent.change(search, { target: { value: 'astronomy' } });
  expect(screen.queryByRole('button', { name: /^Trip plans ·/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /^Reading list ·/ }));
  const preview = await screen.findByText('Collect these books.');
  await waitFor(() => expect(preview.closest('[data-sensitive]')).toBeInTheDocument());
});
