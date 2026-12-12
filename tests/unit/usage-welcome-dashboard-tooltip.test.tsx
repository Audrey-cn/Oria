import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { UsageWelcomeDashboard } from '../../src/features/usage-tracking/ui/UsageWelcomeDashboard';
import { useAppStore } from '../../src/stores/useAppStore';

const today = new Date();
const initialSettings = useAppStore.getState().settings;
function enableDream() {
  useAppStore.getState().updateSettings({
    autoDreamEnabled: true,
    dreamConsolidationMode: 'light-model',
  });
}
async function renderDashboard(props: ComponentProps<typeof UsageWelcomeDashboard> = {}) {
  vi.stubGlobal('electronAPI', {
    oriaCore: {
      getHubUsageAnalytics: vi.fn(async () => ({})),
    },
  });
  const view = render(<UsageWelcomeDashboard language="zh" {...props} />);
  await act(async () => {});
  return view;
}

afterEach(() => {
  cleanup();
  useAppStore.setState({ settings: initialSettings });
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('UsageWelcomeDashboard', () => {
  it.each(['zh', 'en'] as const)(
    'omits the placeholder name and its separator in %s',
    async (language) => {
      useAppStore.setState({ settings: { ...initialSettings, userName: ' User ' } });
      await renderDashboard({ language });
      expect(screen.getByRole('heading', { level: 1 })).not.toHaveTextContent(/User|，|,/);
    }
  );

  it.each(['zh', 'en'] as const)('shows only the three welcome actions in %s', async (language) => {
    await renderDashboard({ language, onSelectPrompt: vi.fn() });
    expect(screen.getAllByRole('button')).toHaveLength(3);
  });

  it('keeps the center spine clear of nightly inspirations when Dream is off or on', async () => {
    const listSparks = vi.fn(async () => [
      {
        id: 'spark',
        createdAt: new Date().toISOString(),
        mode: 'light-model',
        title: 'Review a release',
        actionPrompt: 'Compare release checklists',
      },
    ]);
    vi.stubGlobal('electronAPI', { memoryVault: { listSparks } });
    const { container } = render(<UsageWelcomeDashboard language="en" />);
    await act(async () => {});
    expect(screen.getAllByRole('button')).toHaveLength(3);

    await act(async () => enableDream());
    expect(screen.getAllByRole('button')).toHaveLength(3);
    expect(container.querySelector('[data-welcome-sparks]')).toBeNull();
    expect(listSparks).not.toHaveBeenCalled();
  });

  it('uses a recent project session and Git status in actionable suggestions', async () => {
    const onSelectPrompt = vi.fn();
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        getHubUsageAnalytics: vi.fn(async () => ({})),
        listSessions: vi.fn(async () => [
          {
            sessionId: 'recent',
            cwd: '/work/Oria',
            title: 'Fix exports',
            updatedAt: today.toISOString(),
          },
        ]),
      },
      gitPanel: {
        getStatus: vi.fn(async () => ({
          branch: 'feature/export',
          changedFiles: [{ filePath: 'a', status: 'M' }],
          stagedFiles: [{ filePath: 'a', status: 'M' }],
        })),
      },
      memoryVault: { list: vi.fn(async () => ({ notes: Array.from({ length: 7 }, () => ({})) })) },
    });
    render(
      <UsageWelcomeDashboard
        language="en"
        recentProjectName="Oria"
        onSelectPrompt={onSelectPrompt}
      />
    );
    const project = await screen.findByRole('button', {
      name: /feature\/export.*1 modified/,
    });
    fireEvent.click(project);
    expect(onSelectPrompt).toHaveBeenCalledWith(expect.stringContaining('feature/export'));
    expect(onSelectPrompt).toHaveBeenLastCalledWith(expect.stringMatching(/Oria.*1 modified/));
    fireEvent.click(screen.getByRole('button', { name: /Follow up: Fix exports/ }));
    expect(onSelectPrompt).toHaveBeenLastCalledWith(expect.stringContaining('Fix exports'));
    expect(onSelectPrompt).toHaveBeenLastCalledWith(expect.stringMatching(/Oria.*parallel/i));
    fireEvent.click(await screen.findByRole('button', { name: /7 Starmap memories/ }));
    expect(onSelectPrompt).toHaveBeenLastCalledWith(expect.stringMatching(/Git.*Starmap/i));
  });
  it('centers the supplied hero above the greeting and launch actions', async () => {
    const { container } = await renderDashboard({
      language: 'en',
      heroVisual: <span data-testid="chief-hero" />,
    });

    const hero = screen.getByTestId('chief-hero').parentElement;
    const greeting = screen.getByRole('heading', { level: 1 });
    expect(hero).toHaveClass('self-center');
    expect(hero?.nextElementSibling).toBe(greeting);
    expect(greeting).toHaveClass('text-center', 'text-[18px]');
    expect(container.querySelector('[data-usage-welcome]')).toHaveClass(
      'max-w-[var(--thread-content-max-width)]'
    );
    const workspace = screen.getByRole('button', { name: /Open workspace/ });
    expect(workspace).toHaveClass('border');
    expect(workspace.parentElement).toHaveClass(
      'grid',
      'grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))]',
      'gap-3'
    );
    for (const card of workspace.parentElement!.children) {
      expect(card).toHaveClass('border', 'min-h-[88px]');
      expect(card.querySelectorAll('svg')).toHaveLength(1);
      expect(card.querySelector('svg')).toHaveClass('mt-[3px]');
    }
    expect(greeting.parentElement?.nextElementSibling).toContainElement(workspace);
    expect(container.querySelector('[data-usage-hero-fallback]')).toBeNull();
  });

  it('uses a clean branch as context and tolerates an unavailable memory vault', async () => {
    const onSelectPrompt = vi.fn();
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        listSessions: async () => [{ sessionId: 'recent', cwd: '/work/Oria', title: 'Plan' }],
      },
      gitPanel: { getStatus: async () => ({ branch: 'main', changedFiles: [], stagedFiles: [] }) },
      memoryVault: {
        list: async () => {
          throw new Error('unavailable');
        },
      },
    });
    render(
      <UsageWelcomeDashboard
        language="en"
        recentProjectName="Oria"
        onSelectPrompt={onSelectPrompt}
      />
    );
    fireEvent.click(await screen.findByRole('button', { name: /main.*0 modified/ }));
    expect(onSelectPrompt).toHaveBeenCalledWith(expect.stringMatching(/Oria.*main.*0 modified/));
    expect(screen.queryByText(/Starmap memories/)).toBeNull();
  });

  it('uses a decorative orbital emblem above the greeting without a hero', async () => {
    const { container } = await renderDashboard();
    const fallback = container.querySelector('[data-usage-hero-fallback]');

    expect(fallback).toHaveAttribute('aria-hidden', 'true');
    expect(fallback?.parentElement?.nextElementSibling).toBe(
      screen.getByRole('heading', { level: 1 })
    );
  });

  it.each([
    {
      language: 'en',
      labels: [/Open workspace/, /Start multi-agent research/, /Summarize workspace/],
    },
    { language: 'zh', labels: [/打开工作区/, /开始多智能体研究/, /概览工作区/] },
  ] as const)(
    'renders welcome cards without usage analytics in $language',
    async ({ language, labels }) => {
      const getHubUsageAnalytics = vi.fn(async () => ({}));
      vi.stubGlobal('electronAPI', { oriaCore: { getHubUsageAnalytics } });
      render(<UsageWelcomeDashboard language={language} />);
      await act(async () => {});

      expect(screen.getByRole('heading', { level: 1 })).toBeVisible();
      expect(screen.getAllByRole('button')).toHaveLength(3);
      for (const label of labels) expect(screen.getByRole('button', { name: label })).toBeVisible();
      expect(screen.queryByText(/Activity & Model Usage|活动与模型用量/)).toBeNull();
      expect(getHubUsageAnalytics).not.toHaveBeenCalled();
    }
  );

  it('invokes the three launch actions when callbacks are supplied', async () => {
    const onOpenWorkspace = vi.fn();
    const onSwitchToBots = vi.fn();
    const onSelectPrompt = vi.fn();
    await renderDashboard({
      language: 'en',
      recentProjectName: 'Oria',
      onOpenWorkspace,
      onSwitchToBots,
      onSelectPrompt,
    });

    fireEvent.click(screen.getByRole('button', { name: /Continue Oria/ }));
    fireEvent.click(screen.getByRole('button', { name: /Start multi-agent research/ }));
    fireEvent.click(screen.getByRole('button', { name: /Summarize workspace/ }));
    expect(onOpenWorkspace).toHaveBeenCalledTimes(1);
    expect(onSwitchToBots).not.toHaveBeenCalled();
    expect(onSelectPrompt).toHaveBeenCalledTimes(2);
    expect(onSelectPrompt).toHaveBeenLastCalledWith(expect.stringMatching(/summarize/i));
  });

  it('offers a research starter when direct Bots navigation is unavailable', async () => {
    const onSelectPrompt = vi.fn();
    await renderDashboard({ onSelectPrompt });
    expect(screen.getByRole('button', { name: /打开工作区/ })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: /开始多智能体研究/ }));
    expect(onSelectPrompt).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('研究'));
  });

  it.each([
    { hour: 8, language: 'zh', greeting: '早安，Ada' },
    { hour: 14, language: 'en', greeting: 'Good afternoon, Ada' },
    { hour: 20, language: 'zh', greeting: '晚上好，Ada' },
  ] as const)('greets the user at $hour in $language', async ({ hour, language, greeting }) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour));
    const { settings } = useAppStore.getState();
    useAppStore.setState({ settings: { ...settings, userName: 'Ada' } });
    try {
      await renderDashboard({ language });
      expect(await screen.findByRole('heading', { name: greeting })).toBeVisible();
    } finally {
      cleanup();
      useAppStore.setState({ settings });
    }
  });
});
