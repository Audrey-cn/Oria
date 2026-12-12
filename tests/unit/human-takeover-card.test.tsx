// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComputerWindowState } from '../../electron/shared/computer-window';
import {
  HumanTakeoverCard,
  isTakeoverResumeReply,
  takeoverReplies,
  takeoverStopReplies,
  takeoverVerifyReplies,
} from '../../src/modules/bot-shell/components/HumanTakeoverCard';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function desktop() {
  const listeners = new Set<(state: ComputerWindowState) => void>();
  const sandbox = {
    computerWindowOpen: vi.fn(async () => ({ open: true, takeover: true })),
    onComputerWindowState: (listen: (state: ComputerWindowState) => void) => {
      listeners.add(listen);
      return () => listeners.delete(listen);
    },
    companionScreenStatus: vi.fn(),
    companionScreenConnect: vi.fn(),
  };
  const getWorkspaceConfig = vi.fn();
  vi.stubGlobal('electronAPI', { sandbox, oriaCoreRuntime: { getWorkspaceConfig } });
  return {
    sandbox,
    getWorkspaceConfig,
    emit: (state: ComputerWindowState) => act(() => listeners.forEach((listen) => listen(state))),
    authorize: async (name = 'Authorize in window') => {
      const button = screen.getByRole('button', { name });
      await act(async () => fireEvent.click(button));
    },
  };
}

describe('HumanTakeoverCard', () => {
  it.each([
    ['completed', '✓已交回核验并继续执行'],
    ['stopped', '−已请求停止'],
    ['cancelled', '−请求已结束'],
  ])('shows only the receipt for %s', (status, text) => {
    render(
      <HumanTakeoverCard
        language="zh"
        status={status}
        reason="Sign in"
        superseded
        onResume={vi.fn()}
      />
    );
    const pill = screen.getByRole('status');
    expect(pill).toHaveClass('ncc-proposal-receipt');
    expect(pill.textContent).toBe(text);
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.queryByText('Sign in')).toBeNull();
  });

  it('verifies after the window opened by this card closes, once', async () => {
    const app = desktop();
    let finish!: (sent: boolean) => void;
    const onResume = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        })
    );
    render(<HumanTakeoverCard language="en" onResume={onResume} />);
    app.emit({ open: false, connected: true });
    expect(onResume).not.toHaveBeenCalled();
    await app.authorize();
    expect(onResume).not.toHaveBeenCalled();
    app.emit({ open: false, hadTakeover: true, connected: true });
    app.emit({ open: false, hadTakeover: true, connected: true });
    await screen.findByText('Verifying status…');
    await waitFor(() => expect(onResume).toHaveBeenCalledExactlyOnceWith(takeoverVerifyReplies.en));
    await act(async () => finish(true));
    expect(screen.getByText('Resumed')).toBeTruthy();
    expect(isTakeoverResumeReply(takeoverVerifyReplies.en)).toBe(true);
    expect(isTakeoverResumeReply(takeoverVerifyReplies.zh)).toBe(true);
    expect(isTakeoverResumeReply(takeoverReplies.zh)).toBe(true);
  });

  it.each(['paused', 'incomplete', 'retry', 'retry_required'])(
    'offers exactly two actions for %s requests',
    async (status) => {
      const app = desktop();
      const onResume = vi.fn(async () => true);
      render(<HumanTakeoverCard language="zh" status={status} onResume={onResume} />);
      expect(screen.getByText('授权尚未核验')).toBeTruthy();
      expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
        '重新授权',
        '停止本次任务',
      ]);
      await app.authorize('重新授权');
      app.emit({ open: false, connected: true });
      await waitFor(() =>
        expect(onResume).toHaveBeenCalledExactlyOnceWith(takeoverVerifyReplies.zh)
      );
    }
  );

  it('sends the stop acknowledgement without opening the authorization window', async () => {
    const app = desktop();
    const onResume = vi.fn(async () => true);
    render(<HumanTakeoverCard language="zh" status="retry_required" onResume={onResume} />);
    fireEvent.click(screen.getByRole('button', { name: '停止本次任务' }));
    await screen.findByText('已请求停止');
    expect(onResume).toHaveBeenCalledExactlyOnceWith(takeoverStopReplies.zh);
    expect(app.sandbox.computerWindowOpen).not.toHaveBeenCalled();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('collapses superseded authorization and ignores the old window close', async () => {
    const app = desktop();
    const onResume = vi.fn(async () => true);
    const card = render(<HumanTakeoverCard language="zh" onResume={onResume} reason="Sign in" />);
    await app.authorize('前往授权');
    card.rerender(
      <HumanTakeoverCard language="zh" onResume={onResume} reason="Sign in" superseded />
    );
    expect(screen.getByRole('status')).toHaveTextContent('已跳过');
    expect(screen.queryByText('Sign in')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    app.emit({ open: false, connected: true });
    expect(onResume).not.toHaveBeenCalled();
  });

  it.each(['disconnected', 'error'])(
    'intercepts a %s companion tunnel on the legacy close payload',
    async (state) => {
      const app = desktop();
      app.sandbox.companionScreenStatus.mockResolvedValue({ state });
      const onResume = vi.fn(async () => true);
      render(<HumanTakeoverCard language="en" onResume={onResume} />);
      await app.authorize();
      app.emit({ open: false });
      expect(await screen.findByRole('button', { name: 'Authorize again' })).toBeEnabled();
      expect(screen.getByText('Authorization unverified')).toBeTruthy();
      expect(onResume).not.toHaveBeenCalled();
    }
  );

  it('reconnects the selected Bot and waits for a connected close before verifying', async () => {
    const app = desktop();
    const onResume = vi.fn(async () => true);
    app.sandbox.companionScreenStatus.mockResolvedValue({ state: 'disconnected' });
    app.getWorkspaceConfig.mockResolvedValue({
      profile: 'writer',
      values: { sshHost: 'companion', sshUser: 'avery', sshPort: 22 },
    });
    render(<HumanTakeoverCard language="en" profile="writer" onResume={onResume} />);
    await app.authorize();
    app.emit({ open: false, hadTakeover: true, connected: false });
    await screen.findByRole('button', { name: 'Authorize again' });
    expect(onResume).not.toHaveBeenCalled();
    await app.authorize('Authorize again');
    expect(app.sandbox.companionScreenConnect).toHaveBeenCalledWith(
      expect.objectContaining({ host: 'companion', user: 'avery', port: 22 })
    );
    app.emit({ open: false, hadTakeover: true, connected: true });
    await screen.findByText('Resumed');
    expect(onResume).toHaveBeenCalledExactlyOnceWith(takeoverVerifyReplies.en);
  });

  it('reconnects to the shared companion when the specialist Bot inherits it', async () => {
    const app = desktop();
    app.sandbox.companionScreenStatus.mockResolvedValue({ state: 'disconnected' });
    app.getWorkspaceConfig.mockImplementation(async ({ profile }) => ({
      profile,
      values:
        profile === null
          ? { sshHost: 'shared.example', sshUser: 'builder', sshPort: 2202, remoteVncPort: 5901 }
          : { sshHost: '' },
    }));
    render(<HumanTakeoverCard language="en" profile="writer" onResume={vi.fn()} />);
    await app.authorize();
    app.emit({ open: false, hadTakeover: true, connected: false });
    await screen.findByRole('button', { name: 'Authorize again' });
    await app.authorize('Authorize again');
    expect(app.sandbox.companionScreenConnect).toHaveBeenCalledExactlyOnceWith({
      host: 'shared.example',
      user: 'builder',
      port: 2202,
      remoteVncPort: 5901,
      keyPath: undefined,
    });
  });

  it('treats a failed open as offline even if a close event arrives during load', async () => {
    const app = desktop();
    app.sandbox.computerWindowOpen.mockImplementationOnce(async () => {
      app.emit({ open: true });
      app.emit({ open: false, connected: true });
      throw new Error('Failed to load');
    });
    const onResume = vi.fn(async () => true);
    render(<HumanTakeoverCard language="en" onResume={onResume} />);
    await app.authorize();
    expect(await screen.findByRole('button', { name: 'Authorize again' })).toBeEnabled();
    expect(onResume).not.toHaveBeenCalled();
  });

  it('lets the user reopen while verification waits for the current turn to settle', async () => {
    const app = desktop();
    const onResume = vi.fn(async () => true);
    const view = render(<HumanTakeoverCard language="en" resumeDisabled onResume={onResume} />);
    await app.authorize();
    app.emit({ open: false, connected: true });
    await screen.findByRole('button', { name: 'Authorize again' });
    expect(onResume).not.toHaveBeenCalled();
    await app.authorize('Authorize again');
    view.rerender(<HumanTakeoverCard language="en" onResume={onResume} />);
    expect(onResume).not.toHaveBeenCalled();
    app.emit({ open: false, connected: true });
    await screen.findByText('Resumed');
    expect(onResume).toHaveBeenCalledExactlyOnceWith(takeoverVerifyReplies.en);
  });

  it('ignores the close after the conversation unmounts and allows a new card to claim the window', async () => {
    const app = desktop();
    const onResume = vi.fn(async () => true);
    const oldCard = render(<HumanTakeoverCard language="en" onResume={onResume} />);
    await app.authorize();
    oldCard.unmount();
    const resumeNext = vi.fn(async () => true);
    render(<HumanTakeoverCard language="en" onResume={resumeNext} />);
    app.emit({ open: false, connected: true });
    expect(onResume).not.toHaveBeenCalled();
    expect(resumeNext).not.toHaveBeenCalled();
    await app.authorize();
    app.emit({ open: false }); // Older hosts can omit connection metadata.
    await screen.findByText('Resumed');
    expect(resumeNext).toHaveBeenCalledExactlyOnceWith(takeoverVerifyReplies.en);
  });
});
