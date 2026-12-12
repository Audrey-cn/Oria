import { lazy, useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRoutes } from 'react-router';
import App from '../../src/App';
import { useWorkspaceBootReady } from '../../src/modules/oria-shell/model/workspaceBoot';
import { prepareWorkspace } from '../../src/routes';

vi.mock('react-router', () => ({ useRoutes: vi.fn() }));
vi.mock('../../src/routes', () => ({ routes: [], prepareWorkspace: vi.fn(async () => {}) }));
vi.mock('../../src/Onboarding', () => ({
  OnboardingWizard: () => <div>Onboarding wizard</div>,
}));
vi.mock('../../src/entities/notification', () => ({ NotificationToastViewport: () => null }));
vi.mock('../../src/shared/ui', () => ({
  GlobalConfirmDialog: () => null,
  FindInPageBar: () => null,
}));
vi.mock('../../src/shared/ui/TitleTooltipProvider', () => ({ TitleTooltipProvider: () => null }));
vi.mock('../../src/shared/featureFlags', () => ({ syncFeatureFlags: async () => {} }));
vi.mock('../../src/shared/services/sentry', () => ({ initSentryRenderer: () => {} }));
vi.mock('../../src/shared/hooks/useWindowState', () => ({ useWindowState: () => {} }));
vi.mock('../../src/stores/useAppStore', () => ({
  onboardingCompletionPendingKey: 'oria:onboarding-completion-pending',
  useAppStore: (select: (state: unknown) => unknown) =>
    select({ settings: { language: 'en', reduceMotion: false } }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: undefined });
});

describe('App startup composition', () => {
  it('never probes Core-only handlers or mounts routes under legacy-dev authority', async () => {
    const status = vi.fn(async () => ({ initialized: true, busy: false }));
    const getStatus = vi.fn(async () => ({ state: 'ready' }));
    const getAuthority = vi.fn(async () => 'legacy-dev');
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        oriaCore: { getAuthority },
        oriaCoreInitialization: { status },
        oriaCoreRuntime: { getStatus },
      },
    });
    vi.mocked(useRoutes).mockReturnValue(<div>Workspace</div>);
    render(<App />);
    act(() => {
      window.dispatchEvent(new Event('oria:open-onboarding-preview'));
    });
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByRole('alert').textContent).toContain('Chat is temporarily unavailable');
    expect(getAuthority).toHaveBeenCalledOnce();
    expect(status).not.toHaveBeenCalled();
    expect(prepareWorkspace).not.toHaveBeenCalled();
    expect(getStatus).not.toHaveBeenCalled();
    expect(screen.queryByText('Workspace')).toBeNull();
    expect(screen.queryByText('Onboarding wizard')).toBeNull();
  });

  it('keeps Core gated on a failed handshake and checks real initialization after reconnect', async () => {
    const getAuthority = vi.fn().mockRejectedValue(new Error('bridge unavailable'));
    const status = vi.fn().mockRejectedValue(new Error('initialization unavailable'));
    const getStatus = vi.fn();
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        oriaCore: { getAuthority },
        oriaCoreInitialization: { status },
        oriaCoreRuntime: { getStatus },
      },
    });
    vi.mocked(useRoutes).mockReturnValue(<div>Workspace</div>);
    render(<App />);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(status).not.toHaveBeenCalled();
    expect(prepareWorkspace).not.toHaveBeenCalled();
    getAuthority.mockResolvedValue('oriaCore');
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(status).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Enter Repair Mode' })).toBeTruthy();
    expect(getStatus).not.toHaveBeenCalled();
    expect(screen.queryByText('Workspace')).toBeNull();
  });

  it('holds route startup effects inside both initialization and runtime readiness gates', async () => {
    const startup = vi.fn();
    function Workspace() {
      useEffect(startup, []);
      useWorkspaceBootReady(true);
      return <div>Workspace ready</div>;
    }
    vi.mocked(useRoutes).mockReturnValue(<Workspace />);
    let emit!: (status: { state: string }) => void;
    const getStatus = vi.fn(async () => ({ state: 'starting' }));
    let initialize!: (status: unknown) => void;
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        oriaCore: { getAuthority: async () => 'oriaCore' },
        oriaCoreInitialization: {
          status: () =>
            new Promise((resolve) => {
              initialize = resolve;
            }),
        },
        oriaCoreRuntime: {
          getStatus,
          onStatusChanged: (listener: typeof emit) => {
            emit = listener;
            return () => {};
          },
        },
      },
    });
    render(<App />);
    expect(screen.getByText('Oria')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(getStatus).not.toHaveBeenCalled();
    await act(async () => initialize({ initialized: true, busy: false }));
    expect(getStatus).toHaveBeenCalledOnce();
    expect(prepareWorkspace).toHaveBeenCalledOnce();
    expect(startup).not.toHaveBeenCalled();
    act(() => emit({ state: 'ready' }));
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByText('Workspace ready')).toBeTruthy();
    expect(startup).toHaveBeenCalledOnce();
    expect(screen.queryByText('Oria')).toBeNull();
  });

  it('does not enter a Core workspace through a partial preload', async () => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { oriaCore: { getAuthority: async () => 'oriaCore' } },
    });
    vi.mocked(useRoutes).mockReturnValue(<div>Workspace</div>);
    render(<App />);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(screen.queryByText('Workspace')).toBeNull();
    expect(prepareWorkspace).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Enter Repair Mode' })).toBeTruthy();
  });

  it('uses the matching brand surface while a route suspends', async () => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        oriaCore: { getAuthority: async () => 'oriaCore' },
        oriaCoreInitialization: { status: async () => ({ initialized: true, busy: false }) },
      },
    });
    const PendingRoute = lazy(() => new Promise(() => {}));
    vi.mocked(useRoutes).mockReturnValue(<PendingRoute />);
    render(<App />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole('heading', { name: 'Oria' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Preparing workspace…');
    expect(screen.queryByText('Loading...')).toBeNull();
  });
});
