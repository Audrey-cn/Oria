import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OriaCoreInitializationGate } from '../../src/modules/oria-shell/components/OriaCoreInitialization';
import { OnboardingWizard } from '../../src/Onboarding';
import { oriaStarterRoutines } from '../../src/shared/lib/oriaStarterRoutines';
import { OnboardingCoachmark } from '../../src/modules/oria-shell/components/OnboardingCoachmark';
import { resetOriaCoreImportResultForTests } from '../../src/modules/oria-shell/model/oriaCoreImportResultStore';
import { useBotShellMode } from '../../src/modules/bot-shell';
import { useAppStore } from '../../src/stores/useAppStore';
import type { BotLanguage } from '../../src/modules/bot-shell/model/types';

const baseSettings = useAppStore.getState().settings;

let initApi: {
  status: ReturnType<typeof vi.fn>;
  initialize: ReturnType<typeof vi.fn>;
  cancel: ReturnType<typeof vi.fn>;
  onProgress: ReturnType<typeof vi.fn>;
};

function ModeHarness({ language }: { language: BotLanguage }) {
  const { botsSurface, isBotsMode, modeToggle } = useBotShellMode(language);
  const [draft, setDraft] = useState('');
  return (
    <>
      <main aria-label="Workbench" aria-hidden={isBotsMode} inert={isBotsMode}>
        <header>{modeToggle}</header>
        <input
          aria-label="Workbench draft"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
      </main>
      {botsSurface}
    </>
  );
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  resetOriaCoreImportResultForTests();
  useAppStore.setState({
    pendingLaunchTask: null,
    settings: {
      ...baseSettings,
      defaultLandingMode: 'workbench',
      onboardingCoachmarkDismissed: true,
    },
  });
  initApi = {
    status: vi.fn(async () => ({ initialized: false, sourceAvailable: true, busy: false })),
    initialize: vi.fn(async () => ({ ok: true })),
    cancel: vi.fn(async () => ({ ok: true, cancelled: true })),
    onProgress: vi.fn(() => () => undefined),
  };
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      oriaCoreInitialization: initApi,
      oriaCore: {
        listProfiles: vi.fn(async () => []),
        listSessions: vi.fn(async () => []),
        getProfileCatalog: vi.fn(async () => ({ activeProfile: null, profiles: [] })),
        onEvent: vi.fn(() => () => undefined),
      },
    },
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

it('waits until the wizard finishes to initialize, then hands the routine to the late-mounted Chief', async () => {
  useAppStore.getState().updateSettings({ language: 'en' });
  window.electronAPI.oriaCore.getProfileCatalog = vi.fn(async () => ({
    activeProfile: null,
    profiles: [{ profile: null, name: 'Default' }],
  })) as typeof window.electronAPI.oriaCore.getProfileCatalog;
  const renderFirstRun = (onComplete: () => void) => (
    <OnboardingWizard mode="live" onClose={onComplete} />
  );
  const firstLaunch = render(
    <OriaCoreInitializationGate renderFirstRun={renderFirstRun}>
      <ModeHarness language="en" />
    </OriaCoreInitializationGate>
  );
  await screen.findByRole('heading', { name: 'Meet Oria' });
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  expect(initApi.initialize).not.toHaveBeenCalled();
  firstLaunch.unmount();

  render(
    <OriaCoreInitializationGate renderFirstRun={renderFirstRun}>
      <ModeHarness language="en" />
    </OriaCoreInitializationGate>
  );
  await screen.findByRole('heading', { name: 'Meet Oria' });
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  fireEvent.click(screen.getByRole('button', { name: 'Explore first, configure later' }));
  fireEvent.click(screen.getByRole('button', { name: /^Bot Space/ }));
  fireEvent.click(screen.getByRole('button', { name: /Daily Morning Brief/ }));
  expect(initApi.initialize).not.toHaveBeenCalled();
  expect(screen.queryByRole('region', { name: 'Bots' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Enter Bot Space' }));

  const input = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  await waitFor(() => expect(input.value).toBe(oriaStarterRoutines[0].enPrompt));
  expect(initApi.initialize).toHaveBeenCalledExactlyOnceWith({ mode: 'fresh' });
  expect(useAppStore.getState().settings.defaultLandingMode).toBe('bots');
  expect(useAppStore.getState().pendingLaunchTask).toBeNull();
  expect(useAppStore.getState().consumePendingLaunchTask('bots')).toBeNull();
});

it('reopens the wizard when initialization succeeded but the model save failed', async () => {
  useAppStore.getState().updateSettings({ language: 'en' });
  initApi.initialize.mockImplementation(async () => {
    initApi.status.mockResolvedValue({ initialized: true, busy: false, sourceAvailable: false });
    return { ok: true };
  });
  Object.assign(window.electronAPI, {
    modelSettings: {
      diagnoseProviderDraft: vi.fn(async () => ({ ok: true, models: [{ id: 'gpt-4o' }] })),
    },
  });
  Object.assign(window.electronAPI.oriaCore, {
    saveModelProviderKey: vi.fn().mockRejectedValue(new Error('save failed')),
  });
  const saveModelProviderKey = window.electronAPI.oriaCore.saveModelProviderKey as ReturnType<
    typeof vi.fn
  >;
  const app = (
    <OriaCoreInitializationGate
      renderFirstRun={(onComplete) => <OnboardingWizard mode="live" onClose={onComplete} />}
    >
      <div>Shell mounted</div>
    </OriaCoreInitializationGate>
  );
  const firstLaunch = render(app);
  await screen.findByRole('heading', { name: 'Meet Oria' });
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'failed-key' } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect & Continue' }));
  fireEvent.click(await screen.findByRole('button', { name: /gpt-4o/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Connect & Continue' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Enter Workbench' }));
  await screen.findByText('Save this API key?');
  expect(saveModelProviderKey).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
  await screen.findByText(/Could not save your model/);
  expect(screen.queryByText('Shell mounted')).toBeNull();
  firstLaunch.unmount();
  render(app);

  await screen.findByRole('heading', { name: 'Meet Oria' });
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  fireEvent.click(screen.getByRole('button', { name: 'Explore first, configure later' }));
  fireEvent.click(screen.getByRole('button', { name: 'Enter Workbench' }));
  expect(await screen.findByText('Shell mounted')).toBeTruthy();
  expect(saveModelProviderKey).toHaveBeenCalledExactlyOnceWith({
    profile: null,
    provider: 'openai',
    apiKey: 'failed-key',
  });
  expect(initApi.initialize).toHaveBeenCalledTimes(1);
});

describe('3-step brand guided setup', () => {
  it('shows the 3-step indicator, landing cards and a ready summary', async () => {
    render(
      <OriaCoreInitializationGate language="zh">
        <div>workspace</div>
      </OriaCoreInitializationGate>
    );
    await screen.findByText('导入已有 Oria Core 数据');
    for (const label of ['数据起点', '落地视图', '准备启动']) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    const group = screen.getByRole('radiogroup', { name: '默认落地视图' });
    expect(group.querySelectorAll('[data-landing-mode]')).toHaveLength(2);
    expect(
      document.querySelector('[data-landing-mode="workbench"]')?.getAttribute('aria-checked')
    ).toBe('true');
    expect(document.querySelector('[data-onboarding-ready]')?.textContent).toContain('工作台');
  });

  it('persists defaultLandingMode from the step-2 choice cards', async () => {
    render(
      <OriaCoreInitializationGate language="zh">
        <div>workspace</div>
      </OriaCoreInitializationGate>
    );
    await screen.findByText('导入已有 Oria Core 数据');
    fireEvent.click(document.querySelector('[data-landing-mode="bots"]')!);
    await waitFor(() => expect(useAppStore.getState().settings.defaultLandingMode).toBe('bots'));
    expect(JSON.parse(localStorage.getItem('new-cc-settings')!).defaultLandingMode).toBe('bots');
    expect(document.querySelector('[data-onboarding-ready]')?.textContent).toContain('Bots');
    expect(document.querySelector('[data-landing-mode="bots"]')?.getAttribute('aria-checked')).toBe(
      'true'
    );
    fireEvent.click(document.querySelector('[data-landing-mode="workbench"]')!);
    await waitFor(() =>
      expect(useAppStore.getState().settings.defaultLandingMode).toBe('workbench')
    );
    expect(JSON.parse(localStorage.getItem('new-cc-settings')!).defaultLandingMode).toBe(
      'workbench'
    );
  });

  it('keeps the one-click fresh contract and arms the coachmark on completion', async () => {
    render(
      <OriaCoreInitializationGate language="zh">
        <div>workspace</div>
      </OriaCoreInitializationGate>
    );
    fireEvent.click(await screen.findByText('全新开始'));
    await screen.findByText('workspace');
    expect(initApi.initialize).toHaveBeenCalledWith({ mode: 'fresh' });
    expect(useAppStore.getState().settings.onboardingCoachmarkDismissed).toBe(false);
    // The armed flag immediately renders the one-time coachmark.
    const view = render(<OnboardingCoachmark language="zh" />);
    expect(view.container.querySelector('[data-onboarding-coachmark]')).toBeTruthy();
  });

  it('starts bundled activation without waiting for plugin IPC before entering the workspace', async () => {
    const installOrUpdateBuiltin = vi.fn(async () => {
      throw new Error('Bundle unavailable');
    });
    let returnInventory!: (result: []) => void;
    const listBuiltin = vi.fn(
      () =>
        new Promise<[]>((resolve) => {
          returnInventory = resolve;
        })
    );
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { ...window.electronAPI, plugins: { listBuiltin, installOrUpdateBuiltin } },
    });
    render(
      <OriaCoreInitializationGate language="zh">
        <div>workspace</div>
      </OriaCoreInitializationGate>
    );
    fireEvent.click(await screen.findByText('全新开始'));
    await screen.findByText('workspace');
    expect(listBuiltin).toHaveBeenCalledTimes(1);
    expect(installOrUpdateBuiltin).not.toHaveBeenCalled();
    returnInventory([]);
    await waitFor(() => expect(installOrUpdateBuiltin).toHaveBeenCalledWith('superpowers'));
    expect(screen.getByText('workspace')).toBeTruthy();
  });

  it('renders the steps in English without CJK copy', async () => {
    render(
      <OriaCoreInitializationGate language="en">
        <div>workspace</div>
      </OriaCoreInitializationGate>
    );
    await screen.findByText('Import existing Oria Core data');
    for (const label of ['Data', 'Landing', 'Launch']) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    expect(screen.getByText('Import existing local data')).toBeTruthy();
    expect(document.querySelector('[data-onboarding-ready]')?.textContent).toContain('Workbench');
    expect(document.body.textContent).not.toMatch(/[㐀-鿿]/);
  });
});

describe('useBotShellMode landing initialization', () => {
  it('defaults to Workbench when defaultLandingMode is workbench', async () => {
    // The hidden Bot runtime still loads profiles and sessions on mount.
    await act(async () => {
      render(<ModeHarness language="en" />);
    });
    expect(screen.getByRole('main', { name: 'Workbench' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Bots' })).toBeNull();
  });

  it('starts in Bots when onboarding chose defaultLandingMode=bots', async () => {
    useAppStore.getState().updateSettings({ defaultLandingMode: 'bots' });
    render(<ModeHarness language="en" />);
    expect(await screen.findByRole('region', { name: 'Bots' })).toBeTruthy();
    expect(screen.queryByRole('main', { name: 'Workbench' })).toBeNull();
  });

  it('permanently dismisses the coachmark on the first mode switch', async () => {
    useAppStore.getState().updateSettings({ onboardingCoachmarkDismissed: false });
    render(<ModeHarness language="en" />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Bots' }));
    await waitFor(() =>
      expect(useAppStore.getState().settings.onboardingCoachmarkDismissed).toBe(true)
    );
    expect(JSON.parse(localStorage.getItem('new-cc-settings')!).onboardingCoachmarkDismissed).toBe(
      true
    );
  });
});

describe('OnboardingCoachmark', () => {
  it('never interrupts existing users or tests by default', () => {
    const view = render(<OnboardingCoachmark language="zh" />);
    expect(view.container.querySelector('[data-onboarding-coachmark]')).toBeNull();
    expect(useAppStore.getState().settings.onboardingCoachmarkDismissed).toBe(true);
  });

  it('shows the zh pill once armed and persists Got-it dismissal', async () => {
    useAppStore.getState().updateSettings({ onboardingCoachmarkDismissed: false });
    render(<OnboardingCoachmark language="zh" />);
    const pill = screen.getByRole('status');
    expect(pill.textContent).toContain(
      '直接输入任务即可开始：写代码、查网页、跑命令都在这里完成。右侧可随时打开文件与内置浏览器，设置里可切换任意模型。'
    );
    fireEvent.click(screen.getByRole('button', { name: '知道了' }));
    await waitFor(() =>
      expect(useAppStore.getState().settings.onboardingCoachmarkDismissed).toBe(true)
    );
    expect(document.querySelector('[data-onboarding-coachmark]')).toBeNull();
    expect(JSON.parse(localStorage.getItem('new-cc-settings')!).onboardingCoachmarkDismissed).toBe(
      true
    );
  });

  it('shows the en pill with a Got-it button', () => {
    useAppStore.getState().updateSettings({ onboardingCoachmarkDismissed: false });
    render(<OnboardingCoachmark language="en" />);
    expect(screen.getByRole('status').textContent).toContain(
      'Type any task to begin — code edits, web research, and terminal commands all run here. Open files or the built-in browser on the right, and connect any model in Settings.'
    );
    expect(document.body.textContent).not.toMatch(/[㐀-鿿]/);
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(useAppStore.getState().settings.onboardingCoachmarkDismissed).toBe(true);
  });

  it('disappears as soon as a mode switch retires it', async () => {
    useAppStore.getState().updateSettings({ onboardingCoachmarkDismissed: false });
    render(
      <>
        <ModeHarness language="en" />
        <OnboardingCoachmark language="en" />
      </>
    );
    expect(document.querySelector('[data-onboarding-coachmark]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Bots' }));
    await waitFor(() => expect(document.querySelector('[data-onboarding-coachmark]')).toBeNull());
  });
});
