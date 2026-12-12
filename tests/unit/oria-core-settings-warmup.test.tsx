import { Suspense, type ComponentProps } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createSettingsModuleLoader } from '../../src/shared/lib/settingsModuleLoader';
import { preloadSettingsPanel } from '../../src/modules/chat-shell/components/ChatShellOverlays';
import {
  preloadArtifactsSettingsSection,
  preloadOpsSettingsSection,
  preloadSettingsCapabilitySection,
  renderOriaCoreSettingsOverlay,
  requestSettingsSubsectionWarmup,
} from '../../src/modules/oria-shell/components/renderOriaCoreSettingsOverlay';
import type { SettingsPanel } from '../../src/widgets/settings-shell';

const { loaded, releaseOps, opsStarted, releaseFirstPair, usageStarted, connectorsStarted } =
  vi.hoisted(() => ({
    loaded: vi.fn(),
    releaseOps: Promise.withResolvers<void>(),
    opsStarted: Promise.withResolvers<void>(),
    releaseFirstPair: Promise.withResolvers<void>(),
    usageStarted: Promise.withResolvers<void>(),
    connectorsStarted: Promise.withResolvers<void>(),
  }));

vi.mock('../../src/widgets/settings-shell', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/widgets/settings-shell')>()),
  SettingsPanel: ({
    initialSection,
    renderCapabilitySection,
  }: ComponentProps<typeof SettingsPanel>) =>
    initialSection === 'skills-plugins' ? (
      renderCapabilitySection?.('discover', { onDirtyChange() {}, requestDraftTransition() {} })
    ) : (
      <div>General settings</div>
    ),
}));
vi.mock('../../src/modules/oria-shell/components/SettingsCapabilitySection', () => {
  loaded('capability');
  return { SettingsCapabilitySection: () => <div>Skills ready</div> };
});
vi.mock('../../src/modules/oria-shell/components/ArtifactsSettingsSection', () => {
  loaded('artifacts');
  return { ArtifactsSettingsSection: () => null };
});
vi.mock('../../src/modules/oria-shell/components/OpsSettingsSection', async () => {
  loaded('maintenance');
  opsStarted.resolve();
  await releaseOps.promise;
  return { OpsSettingsSection: () => null };
});
vi.mock('../../src/widgets/settings-shell/ui/UsageSettingsSection', async () => {
  loaded('usage');
  usageStarted.resolve();
  await releaseFirstPair.promise;
  return { UsageSettingsSection: () => null };
});
vi.mock('../../src/widgets/settings-shell/ui/ConnectorStorefrontSection', async () => {
  loaded('connectors');
  connectorsStarted.resolve();
  await releaseFirstPair.promise;
  return { ConnectorStorefrontSection: () => null };
});
vi.mock('../../src/widgets/settings-shell/ui/BrowserSettingsSection', () => {
  loaded('browser');
  return { BrowserSettingsSection: () => null };
});
vi.mock('../../src/widgets/settings-shell/ui/ComputerUseSettingsSection', () => {
  loaded('computer use');
  return { ComputerUseSettingsSection: () => null };
});
// Diagnostics and general settings import other exports from these same
// entries eagerly. Track when the router resolves the actual components.
vi.mock('../../src/features/logs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/features/logs')>()),
  get LogsSection() {
    loaded('logs');
    return () => null;
  },
}));
vi.mock('../../src/features/settings-maintenance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/features/settings-maintenance')>()),
  get AboutSettingsSection() {
    loaded('about');
    return () => null;
  },
}));

afterEach(() => {
  releaseOps.resolve();
  releaseFirstPair.resolve();
  cleanup();
  vi.unstubAllGlobals();
});

function openSettings(section: 'general' | 'skills-plugins') {
  return (
    <Suspense fallback={<div>Waiting for settings</div>}>
      {renderOriaCoreSettingsOverlay({
        isSettingsOpen: true,
        settingsSection: section,
        settings: { language: 'en' },
        projectsController: { projects: [] },
        projection: {},
        chat: {},
      } as Parameters<typeof renderOriaCoreSettingsOverlay>[0])}
    </Suspense>
  );
}

it('warms settings code once without mounting sections or gating navigation on an unrelated import', async () => {
  const remote = vi.fn();
  vi.stubGlobal('electronAPI', {
    oriaCore: { listHubSkillSources: remote, getHubMcpCatalog: remote },
    plugins: { list: remote },
    skill: { listMarketplace: remote },
    store: { saveSettings: remote },
  });

  const warmup = requestSettingsSubsectionWarmup();
  expect(requestSettingsSubsectionWarmup()).toBe(warmup);
  await Promise.all([opsStarted.promise, usageStarted.promise, connectorsStarted.promise]);
  expect(loaded).not.toHaveBeenCalledWith('about');
  expect(loaded).not.toHaveBeenCalledWith('logs');
  expect(loaded).not.toHaveBeenCalledWith('browser');
  expect(loaded).not.toHaveBeenCalledWith('computer use');
  expect(preloadSettingsPanel.peek()).toBe(await preloadSettingsPanel());
  expect(preloadSettingsCapabilitySection()).toBe(preloadSettingsCapabilitySection());
  expect(preloadArtifactsSettingsSection()).toBe(preloadArtifactsSettingsSection());
  expect(preloadOpsSettingsSection()).toBe(preloadOpsSettingsSection());
  expect(remote).not.toHaveBeenCalled();

  const view = render(openSettings('general'));
  expect(screen.getByText('General settings')).toBeTruthy();
  releaseFirstPair.resolve();
  releaseOps.resolve();
  await warmup;
  expect(loaded.mock.calls.flat().sort()).toEqual([
    'about',
    'artifacts',
    'browser',
    'capability',
    'computer use',
    'connectors',
    'logs',
    'maintenance',
    'usage',
  ]);
  view.rerender(openSettings('skills-plugins'));
  expect(screen.getByText('Skills ready')).toBeTruthy();
  expect(remote).not.toHaveBeenCalled();
});

it('discards a failed speculative import and reuses a successful retry', async () => {
  const module = { default: () => null };
  const load = vi
    .fn<() => Promise<typeof module>>()
    .mockRejectedValueOnce(new Error('optional chunk unavailable'))
    .mockResolvedValue(module);
  const preload = createSettingsModuleLoader(load);
  const first = preload();
  expect(preload()).toBe(first);
  await expect(first).rejects.toThrow('optional chunk unavailable');
  expect(preload.peek()).toBeUndefined();
  const retry = preload();
  await expect(retry).resolves.toBe(module);
  expect(preload.peek()).toBe(module);
  expect(preload()).toBe(retry);
  expect(load).toHaveBeenCalledTimes(2);
});
