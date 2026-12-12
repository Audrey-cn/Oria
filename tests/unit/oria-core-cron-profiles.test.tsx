import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearModelCuration,
  writeModelCuration,
} from '../../src/shared/lib/modelCurationPreferences';
import { CronPanel } from '../../src/modules/oria-shell/components/CronPanel';
import type { HubCronJob } from '../../src/modules/oria-shell/hooks/useOriaCoreCapabilityHubs.types';
import { useOriaCoreCapabilityHubs } from '../../src/modules/oria-shell/hooks/useOriaCoreCapabilityHubs';

const modelCatalog = vi.hoisted(() => vi.fn());
vi.mock('../../src/modules/oria-shell/hooks/useOriaCoreModelCatalog', () => ({
  useOriaCoreModelCatalog: (options: { profile: string | null }) =>
    modelCatalog(options) ?? { catalog: null },
}));

afterEach(() => {
  cleanup();
  modelCatalog.mockReset();
  clearModelCuration('cron-test');
  delete window.electronAPI;
});

function installApi() {
  const api = {
    listProfiles: vi.fn(async () => ['research']),
    listHubCronJobs: vi.fn(async (): Promise<Partial<HubCronJob>[]> => []),
    getCronDeliveryTargets: vi.fn(async () => []),
    getAutomationBlueprints: vi.fn(async () => ({ blueprints: [] })),
    getTerminalBackends: vi.fn(async () => ({ backends: [] })),
    createHubCronJob: vi.fn(
      async (_input: Parameters<ElectronAPI['oriaCore']['createHubCronJob']>[0]) => ({})
    ),
    updateHubCronJob: vi.fn(async () => ({})),
    resumeHubCronJob: vi.fn(async () => ({})),
    pauseHubCronJob: vi.fn(async () => ({})),
    triggerHubCronJob: vi.fn(async () => ({})),
    instantiateAutomationBlueprint: vi.fn(async () => ({})),
  };
  window.electronAPI = { oriaCore: api } as unknown as typeof window.electronAPI;
  return api;
}

describe('Cron profile scope', () => {
  it('offers a retry after terminal discovery fails without fabricating a local option', async () => {
    const api = installApi();
    api.getTerminalBackends.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
      backends: [{ name: 'local', status: 'ready' }],
    });
    function Panel() {
      const controller = useOriaCoreCapabilityHubs();
      return (
        <CronPanel
          controller={controller}
          language="en"
          onClose={vi.fn()}
          mode="embedded"
          projects={[]}
        />
      );
    }
    render(<Panel />);
    fireEvent.click(await screen.findByRole('button', { name: 'New job' }));
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(
      document.querySelector('[data-oria-core-cron-field-terminal-backend] option[value="local"]')
    ).toBeNull();
    fireEvent.click(retry);
    await waitFor(() =>
      expect(
        document.querySelector('[data-oria-core-cron-field-terminal-backend] option[value="local"]')
      ).toBeTruthy()
    );
    expect(api.getTerminalBackends).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Could not load execution environments.')).toBeNull();
  });

  it('names the default profile and creates jobs in the selected profile', async () => {
    const api = installApi();
    function Panel() {
      const controller = useOriaCoreCapabilityHubs();
      return (
        <CronPanel
          controller={controller}
          language="en"
          onClose={vi.fn()}
          mode="embedded"
          projects={[]}
        />
      );
    }
    render(<Panel />);
    const selector = await screen.findByRole('combobox', { name: 'Profile' });
    expect((selector as HTMLSelectElement).value).toBe('');
    expect(screen.getByText('No scheduled tasks configured for Default (Chief).')).toBeTruthy();
    await screen.findByRole('option', { name: 'research' });
    fireEvent.change(selector, { target: { value: 'research' } });
    await waitFor(() =>
      expect(api.listHubCronJobs).toHaveBeenLastCalledWith({ profile: 'research' })
    );
    expect(screen.getByText('No scheduled tasks configured for research.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New job' }));
    fireEvent.change(document.querySelector('[data-oria-core-cron-field-prompt]')!, {
      target: { value: 'Summarize' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Daily at 09:00' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(api.createHubCronJob).toHaveBeenCalledWith({
        profile: 'research',
        payload: expect.objectContaining({
          prompt: 'Summarize',
          schedule: '0 9 * * *',
          deliver: 'local',
        }),
      })
    );
    expect(api.createHubCronJob.mock.calls[0][0].payload).not.toHaveProperty('model');
    expect(api.createHubCronJob.mock.calls[0][0].payload).not.toHaveProperty('provider');
    expect(api.getCronDeliveryTargets).toHaveBeenCalledWith({ profile: 'research' });
    expect(api.getTerminalBackends).toHaveBeenCalledWith({ profile: 'research' });
  });

  it('ignores list and mutation results from the previous profile', async () => {
    const api = installApi();
    let finishList!: (jobs: Partial<HubCronJob>[]) => void;
    let finishCreate!: (job: object) => void;
    api.listHubCronJobs.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishList = resolve;
        })
    );
    api.createHubCronJob.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishCreate = resolve;
        })
    );
    const { result } = renderHook(() => useOriaCoreCapabilityHubs());
    act(() => result.current.openHub('cron'));
    act(() => result.current.createCronJob({ prompt: 'Old scope', schedule: '0 9 * * *' }));
    act(() => result.current.setCronProfile('research'));
    await waitFor(() => expect(result.current.lists.cron).toEqual([]));
    const listCalls = api.listHubCronJobs.mock.calls.length;
    await act(async () => {
      finishList([]);
      finishCreate({});
    });
    expect(result.current.cronProfile).toBe('research');
    expect(result.current.cronMutation.saveCount).toBe(0);
    expect(api.listHubCronJobs.mock.calls.length).toBe(listCalls);
    await act(async () => result.current.pauseCronJob('job-1'));
    expect(api.pauseHubCronJob).toHaveBeenCalledWith({ profile: 'research', id: 'job-1' });
  });

  it('uses catalog profile identities, resets a draft on switching, and returns to Chief', async () => {
    const api = installApi();
    const getProfileCatalog = vi.fn(async () => ({
      activeProfile: 'research',
      profiles: [
        { name: 'Chief', profile: null },
        { name: 'Research Bot', profile: 'research' },
      ],
    }));
    Object.assign(api, { getProfileCatalog });
    function Panel() {
      const controller = useOriaCoreCapabilityHubs();
      return (
        <CronPanel
          controller={controller}
          language="zh"
          onClose={vi.fn()}
          mode="embedded"
          projects={[]}
        />
      );
    }
    render(<Panel />);
    const selector = screen.getByRole('combobox', { name: '配置档' });
    await screen.findByRole('option', { name: 'research' });
    expect((selector as HTMLSelectElement).value).toBe('');
    expect(api.listProfiles).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '新建任务' }));
    expect(document.querySelector('[data-oria-core-cron-form]')).not.toBeNull();
    fireEvent.change(selector, { target: { value: 'research' } });
    await waitFor(() => expect(document.querySelector('[data-oria-core-cron-form]')).toBeNull());
    fireEvent.change(selector, { target: { value: '' } });
    await waitFor(() => expect(api.listHubCronJobs).toHaveBeenLastCalledWith({ profile: null }));
    expect(screen.getByText('默认助手（Chief）暂未配置定时任务')).toBeTruthy();
  });

  it('runs a paused job once while staying paused without calling trigger', async () => {
    const api = installApi();
    const runOncePausedHubCronJob = vi.fn(async () => ({ id: 'paused-1', enabled: false }));
    Object.assign(api, { runOncePausedHubCronJob });
    api.listHubCronJobs.mockResolvedValue([
      {
        canRunOncePaused: true,
        id: 'paused-1',
        name: 'Digest',
        prompt: 'Summarize',
        enabled: false,
      },
    ]);
    render(<JobsPanel />);
    const once = await screen.findByRole('button', { name: 'Run once (keep paused) Digest' });
    fireEvent.click(once);
    expect(
      screen.getByText(
        'Runs once now with the saved prompt and delivery. The schedule is not resumed; the job stays paused.'
      )
    ).toBeTruthy();
    expect(runOncePausedHubCronJob).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Run once, keep paused' }));
    await waitFor(() =>
      expect(runOncePausedHubCronJob).toHaveBeenCalledWith({ profile: null, id: 'paused-1' })
    );
    expect(api.triggerHubCronJob).not.toHaveBeenCalled();
  });

  it('keeps resume explicit even when a paused job is also eligible to run only once', async () => {
    const api = installApi();
    const once = vi.fn();
    Object.assign(api, { runOncePausedHubCronJob: once });
    api.listHubCronJobs.mockResolvedValue([
      { id: 'p', name: 'Morning', enabled: false, canRunOncePaused: true, prompt: 'Check' },
    ]);
    render(<JobsPanel />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Resume schedule and run now Morning' })
    );
    expect(screen.getByText(/Running it now resumes/)).toBeTruthy();
    expect(api.triggerHubCronJob).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Resume schedule and run now' }));
    await waitFor(() =>
      expect(api.triggerHubCronJob).toHaveBeenCalledExactlyOnceWith({ profile: null, id: 'p' })
    );
    expect(once).not.toHaveBeenCalled();
  });

  it('does not guess eligibility from the enabled flag on an older engine', async () => {
    const api = installApi();
    Object.assign(api, { runOncePausedHubCronJob: vi.fn() });
    api.listHubCronJobs.mockResolvedValue([{ id: 'p', name: 'Legacy', enabled: false }]);
    render(<JobsPanel />);
    expect(
      await screen.findByRole('button', { name: 'Resume schedule and run now Legacy' })
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Run once .*Legacy/ })).toBeNull();
  });

  it('reports an unavailable paused run-once instead of resuming the job', async () => {
    const api = installApi();
    api.listHubCronJobs.mockResolvedValue([
      { id: 'paused-1', name: 'Digest', prompt: 'Summarize', enabled: false },
    ]);
    render(<JobsPanel />);
    expect(
      await screen.findByRole('button', { name: 'Resume schedule and run now Digest' })
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Run once (keep paused) Digest' })).toBeNull();
    // Without the bridge a paused payload is never routed to run-once-paused or trigger.
    fireEvent.click(screen.getByRole('button', { name: 'Resume schedule and run now Digest' }));
    expect(document.querySelector('[data-oria-core-cron-confirm-run-once-paused]')).toBeNull();
    expect(screen.getByText(/The job is paused\. Running it now resumes/)).toBeTruthy();
    expect(api.triggerHubCronJob).not.toHaveBeenCalled();
    const { result } = renderHook(() => useOriaCoreCapabilityHubs());
    act(() => result.current.runOncePausedCronJob('paused-1'));
    await waitFor(() => expect(result.current.cronMutation.error).toMatch(/without resuming it/));
    expect(api.triggerHubCronJob).not.toHaveBeenCalled();
    expect(api.resumeHubCronJob).not.toHaveBeenCalled();
  });
});

function JobsPanel({ language = 'en' }: { language?: 'en' | 'zh' }) {
  const controller = useOriaCoreCapabilityHubs();
  const { activateHub } = controller;
  useEffect(() => activateHub('cron'), [activateHub]);
  return (
    <CronPanel
      controller={controller}
      language={language}
      onClose={vi.fn()}
      mode="embedded"
      projects={[]}
    />
  );
}

function catalogForProfile(profile: string | null) {
  const provider = 'cron-test';
  const models = ['org/team/model', 'whisper-1', 'gpt-hidden', 'gpt-missing'].map((model) => ({
    provider,
    model,
    name: model === 'org/team/model' ? 'Team model' : model,
    warning: model === 'gpt-missing' ? 'Unavailable in the current catalog' : null,
  }));
  return {
    catalog: {
      profile,
      providers: [
        { slug: provider, name: profile || 'Chief', configured: true, models },
        {
          slug: 'off',
          name: 'Offline',
          configured: false,
          models: [{ provider: 'off', model: 'gpt-off', name: 'Disabled' }],
        },
      ],
    },
  };
}

function renderSavedJob(provider: string | null) {
  const api = installApi();
  api.listHubCronJobs.mockResolvedValue([
    {
      id: 'old',
      name: 'Existing',
      prompt: 'Summarize',
      scheduleDisplay: '0 9 * * *',
      enabled: true,
      model: 'org/team/model',
      provider,
    },
  ]);
  render(<JobsPanel />);
  return api;
}

describe('Cron model selection', () => {
  it('lists only enabled chat options from the selected profile and saves slash IDs intact', async () => {
    writeModelCuration('cron-test', { enabled: ['org/team/model', 'whisper-1', 'gpt-missing'] });
    modelCatalog.mockImplementation(({ profile }) => catalogForProfile(profile));
    const api = installApi();
    render(<JobsPanel language="zh" />);
    await screen.findByRole('option', { name: 'research' });
    fireEvent.change(screen.getByRole('combobox', { name: '配置档' }), {
      target: { value: 'research' },
    });
    await screen.findByText('research暂未配置定时任务');
    fireEvent.click(screen.getByRole('button', { name: '新建任务' }));
    const select = screen.getByRole('combobox', { name: '模型' }) as HTMLSelectElement;
    expect(Array.from(select.options, (option) => option.text)).toEqual([
      '跟随此助手的主模型',
      'research · Team model',
      '自定义模型…',
    ]);
    expect(select.value).toBe('');
    const id = JSON.stringify(['cron-test', 'org/team/model']);
    fireEvent.change(select, { target: { value: id } });
    expect(select.value).toBe(id);
    expect(document.querySelector('[data-oria-core-cron-field-model]')).toBeNull();
    expect(document.querySelector('[data-oria-core-cron-field-provider]')).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: /提示词/ }), {
      target: { value: 'Summarize' },
    });
    fireEvent.click(screen.getByRole('button', { name: '每天 09:00' }));
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    await waitFor(() =>
      expect(api.createHubCronJob).toHaveBeenCalledWith({
        profile: 'research',
        payload: expect.objectContaining({ provider: 'cron-test', model: 'org/team/model' }),
      })
    );
  });

  it.each(['offline', null])(
    'retains unlisted overrides with provider %s through an unrelated edit',
    async (provider) => {
      modelCatalog.mockReturnValue(catalogForProfile(null));
      const api = renderSavedJob(provider);
      fireEvent.click(await screen.findByRole('button', { name: 'Edit job Existing' }));
      const select = screen.getByRole('combobox', { name: 'Model' }) as HTMLSelectElement;
      expect(select.selectedOptions[0].text).toContain('org/team/model');
      if (provider) expect(select.selectedOptions[0].text).toContain(provider);
      expect(screen.queryByRole('textbox', { name: 'Model ID' })).toBeNull();
      fireEvent.change(screen.getByRole('textbox', { name: /Prompt/ }), {
        target: { value: 'Revised' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
      await waitFor(() =>
        expect(api.updateHubCronJob).toHaveBeenCalledWith({
          profile: null,
          id: 'old',
          updates: expect.objectContaining({
            prompt: 'Revised',
            model: 'org/team/model',
            provider,
          }),
        })
      );
    }
  );

  it('keeps the same selection when the saved model is disabled and re-enabled', async () => {
    modelCatalog.mockReturnValue(catalogForProfile(null));
    renderSavedJob('cron-test');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit job Existing' }));
    const select = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Model' });
    expect(select.selectedOptions[0].text).toBe('Chief · Team model');
    act(() => writeModelCuration('cron-test', { enabled: [] }));
    expect(select.selectedOptions[0].text).toBe('Current setting · cron-test · org/team/model');
    expect(select.selectedOptions[0].disabled).toBe(true);
    act(() => writeModelCuration('cron-test', { enabled: ['org/team/model'] }));
    expect(select.selectedOptions[0].text).toBe('Chief · Team model');
    expect(select.value).toBe(JSON.stringify(['cron-test', 'org/team/model']));
  });

  it('keeps manual editing and reset available when the catalog cannot load', async () => {
    const refresh = vi.fn();
    modelCatalog.mockReturnValue({ catalog: null, error: 'offline', refresh });
    const api = renderSavedJob('offline');
    fireEvent.click(await screen.findByRole('button', { name: 'Edit job Existing' }));
    const select = screen.getByRole('combobox', { name: 'Model' }) as HTMLSelectElement;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refresh).toHaveBeenCalledWith({ force: true });
    fireEvent.change(select, { target: { value: 'custom' } });
    const model = screen.getByRole('textbox', { name: 'Model ID' });
    expect(model).toHaveProperty('value', 'org/team/model');
    expect(screen.getByRole('textbox', { name: 'Provider (optional)' })).toHaveProperty(
      'value',
      'offline'
    );
    fireEvent.change(model, { target: { value: 'private/changed' } });
    fireEvent.change(select, { target: { value: '' } });
    expect(screen.queryByRole('textbox', { name: 'Model ID' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(api.updateHubCronJob).toHaveBeenCalledWith({
        profile: null,
        id: 'old',
        updates: expect.objectContaining({ model: null, provider: null }),
      })
    );
  });
});
