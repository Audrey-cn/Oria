import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OnboardingWizard } from '../../src/Onboarding';
import type { OriaCoreModelCenterController } from '../../src/features/model-management/ui/OriaCoreModelCenterHelpers';
import { CustomProviderForm } from '../../src/features/model-management/ui/OriaCoreModelProviderDialogs';
import { UsageWelcomeDashboard } from '../../src/features/usage-tracking';
import { OriaEngineRepair } from '../../src/modules/oria-shell/components/OriaEngineRepair';
import { clearModelCuration } from '../../src/shared/lib/modelCurationPreferences';
import { ModelChoiceList } from '../../src/shared/ui/ModelChoiceList';
import { onboardingCompletionPendingKey, useAppStore } from '../../src/stores/useAppStore';

const settings = useAppStore.getState().settings;

beforeEach(() => {
  useAppStore.setState({
    settings: { ...settings, language: 'en', defaultLandingMode: 'workbench' },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.removeItem(onboardingCompletionPendingKey);
  clearModelCuration('wave-l7-custom');
  useAppStore.setState({ settings, pendingLaunchTask: null });
});

it('guides users to connect a provider when the model list is empty', () => {
  render(
    <ModelChoiceList
      providers={[]}
      current={null}
      language="zh"
      disabled={false}
      onSelect={vi.fn()}
    />
  );
  expect(screen.getByText('尚未连接模型，请先添加服务商')).toBeTruthy();
});

it('keeps technical telemetry collapsed and offers recovery without a backup', async () => {
  const status = vi.fn().mockResolvedValue({ backups: [], instances: [] });
  vi.stubGlobal('electronAPI', { oriaCoreInitialization: { status }, oriaCore: {} });
  render(
    <OriaEngineRepair
      language="en"
      status={{
        state: 'invalid',
        version: 'fixture-version',
        commit: 'fixture-commit',
        failure: { code: 'UNSUPPORTED_SCHEMA', message: 'raw diagnostic' },
      }}
    />
  );
  await waitFor(() => expect(status).toHaveBeenCalled());
  const disclosure = screen.getByText('Technical diagnostics').closest('details');
  expect(disclosure).not.toBeNull();
  expect(disclosure?.hasAttribute('open')).toBe(false);
  expect(disclosure?.textContent).toContain('fixture-version');
  expect(disclosure?.textContent).toContain('fixture-commit');
  const openSettings = vi.fn();
  window.addEventListener('oria:open-settings', openSettings, { once: true });
  try {
    const recovery = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Open runtime settings',
    });
    expect(recovery.disabled).toBe(false);
    fireEvent.click(recovery);
    expect(openSettings).toHaveBeenCalledWith(
      expect.objectContaining({ detail: { view: 'terminal-execution' } })
    );
  } finally {
    window.removeEventListener('oria:open-settings', openSettings);
  }
});

it('can recover a crashed engine through the managed startup API', async () => {
  const startGateway = vi.fn().mockResolvedValue({ ok: true });
  const getStatus = vi.fn().mockResolvedValue({ state: 'ready' });
  vi.stubGlobal('electronAPI', {
    oriaCoreInitialization: { startGateway },
    oriaCore: { getStatus },
  });
  render(
    <OriaEngineRepair
      language="en"
      status={{ state: 'crashed', version: 'fixture-version', commit: 'fixture-commit' }}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Restart & Repair Engine' }));
  await waitFor(() => expect(getStatus).toHaveBeenCalledOnce());
  expect(startGateway).toHaveBeenCalledOnce();
  expect(await screen.findByRole('button', { name: 'Restart & Repair Engine' })).toBeTruthy();
});

it('offers model setup before a welcome card can send a prompt', async () => {
  const onOpenModelSettings = vi.fn();
  const onSelectPrompt = vi.fn();
  render(
    <UsageWelcomeDashboard
      language="zh"
      modelConfigured={false}
      onOpenModelSettings={onOpenModelSettings}
      onSelectPrompt={onSelectPrompt}
    />
  );
  expect(await screen.findByText('连接一个模型即可开始对话')).toBeTruthy();
  const connect = screen.getByRole('button', { name: '连接模型' });
  const starters = screen
    .getAllByRole<HTMLButtonElement>('button')
    .filter((button) => button !== connect);
  for (const starter of starters) {
    expect(starter.disabled).toBe(true);
  }
  fireEvent.click(connect);
  expect(onOpenModelSettings).toHaveBeenCalledOnce();
  expect(onSelectPrompt).not.toHaveBeenCalled();
});

it('saves preset models and adds HTTPS while discovery is still in flight', async () => {
  const testCustomModelProvider = vi.fn(() => new Promise(() => {}));
  const upsertCustomModelProvider = vi.fn().mockResolvedValue({ slug: 'wave-l7-custom' });
  const controller = {
    testCustomModelProvider,
    upsertCustomModelProvider,
  } as unknown as OriaCoreModelCenterController;
  const onSaved = vi.fn();
  render(
    <CustomProviderForm
      controller={controller}
      selectedProfile={null}
      language="en"
      draft={{
        name: 'Custom provider',
        baseUrl: 'api.example.com/v1',
        apiMode: 'auto',
        defaultModel: 'test-model',
        models: 'test-model',
        discovery: true,
      }}
      setDraft={vi.fn()}
      pending={false}
      stale={false}
      setLocalStatus={vi.fn()}
      setLocalError={vi.fn()}
      onSaved={onSaved}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Discover models' }));
  expect(testCustomModelProvider).toHaveBeenCalledOnce();
  const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save connection' });
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
  expect(upsertCustomModelProvider).toHaveBeenCalledWith(
    expect.objectContaining({
      baseUrl: 'https://api.example.com/v1',
      models: ['test-model'],
      defaultModel: 'test-model',
    })
  );
});

function selectVolcanoArk(overrides: { saveError?: Error; diagnosticError?: string } = {}) {
  const onClose = vi.fn();
  const setModel = vi.fn().mockResolvedValue({ confirmationRequired: false });
  const upsertCustomModelProvider = vi.fn().mockResolvedValue({ slug: 'volcano-ark' });
  const saveModelProviderKey = overrides.saveError
    ? vi.fn().mockRejectedValue(overrides.saveError)
    : vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('electronAPI', {
    oriaCoreInitialization: {
      status: vi.fn().mockResolvedValue({ initialized: false }),
      initialize: vi.fn().mockResolvedValue({ ok: true }),
    },
    modelSettings: {
      diagnoseProviderDraft: vi
        .fn()
        .mockResolvedValue(
          overrides.diagnosticError
            ? { ok: false, error: overrides.diagnosticError }
            : { ok: true, models: [] }
        ),
    },
    oriaCore: { upsertCustomModelProvider, saveModelProviderKey, setModel },
  });
  render(<OnboardingWizard mode="live" onClose={onClose} />);
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  fireEvent.click(screen.getByRole('button', { name: 'Volcano Ark' }));
  return { onClose, upsertCustomModelProvider, setModel };
}

it('reveals the Volcano Ark model input outside the collapsed advanced section', async () => {
  selectVolcanoArk();
  const model = await screen.findByLabelText('Model name');
  expect(model.closest('details')).toBeNull();
  expect(model.getAttribute('placeholder')).toContain('ep-');
});

function connectVolcanoArk() {
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'test-key' } });
  fireEvent.change(screen.getByLabelText('Model name'), { target: { value: 'ep-workbench' } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect & Continue' }));
}

it('saves the preset brand and confirms the selected model during onboarding', async () => {
  const { onClose, upsertCustomModelProvider, setModel } = selectVolcanoArk();
  connectVolcanoArk();
  fireEvent.click(await screen.findByRole('button', { name: 'Enter Workbench' }));
  // Credential storage is its own consent; the model is enabled afterwards.
  expect(await screen.findByText('Save this API key?')).toBeTruthy();
  expect(upsertCustomModelProvider).not.toHaveBeenCalled();
  expect(setModel).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(upsertCustomModelProvider).toHaveBeenCalledWith(
    expect.objectContaining({ name: 'Volcano Ark' })
  );
  expect(setModel).toHaveBeenCalledWith({
    profile: null,
    scope: 'profile',
    provider: 'volcano-ark',
    model: 'ep-workbench',
  });
});

it('lets users enter the workspace after a failed model save and clears the pending flag', async () => {
  const { onClose } = selectVolcanoArk({ saveError: new Error('save failed') });
  const completion = Promise.withResolvers<void>();
  const saveSettings = vi.fn(async ({ onboardingPending }) => {
    if (!onboardingPending) await completion.promise;
  });
  Object.assign(window.electronAPI, { store: { saveSettings } });
  connectVolcanoArk();
  fireEvent.click(await screen.findByRole('button', { name: 'Enter Workbench' }));
  await screen.findByText('Save this API key?');
  fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
  const enter = await screen.findByRole('button', { name: 'Enter workspace anyway' });
  expect(localStorage.getItem(onboardingCompletionPendingKey)).toBe('1');
  expect(saveSettings).toHaveBeenCalledWith({ onboardingPending: true });
  fireEvent.click(enter);
  await waitFor(() => expect(saveSettings).toHaveBeenCalledWith({ onboardingPending: false }));
  expect(onClose).not.toHaveBeenCalled();
  completion.resolve();
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(localStorage.getItem(onboardingCompletionPendingKey)).toBeNull();
});

it('keeps the wizard open if committing completion fails', async () => {
  const { onClose } = selectVolcanoArk();
  const saveSettings = vi.fn(async ({ onboardingPending }) => {
    if (!onboardingPending) throw new Error('write failed');
  });
  Object.assign(window.electronAPI, { store: { saveSettings } });
  fireEvent.click(screen.getByRole('button', { name: 'Explore first, configure later' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Enter Workbench' }));
  await waitFor(() => expect(saveSettings).toHaveBeenCalledWith({ onboardingPending: false }));
  expect(onClose).not.toHaveBeenCalled();
  expect(localStorage.getItem(onboardingCompletionPendingKey)).toBe('1');
});

it('guides the user to check their API key after a provider authentication failure', async () => {
  selectVolcanoArk({ diagnosticError: 'HTTP 401 Unauthorized' });
  connectVolcanoArk();
  expect(await screen.findByText('Check your API key and provider permissions.')).toBeTruthy();
});
