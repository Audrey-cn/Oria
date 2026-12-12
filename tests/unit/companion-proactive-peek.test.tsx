import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CompanionMicroPanel } from '../../src/companion/CompanionMicroPanel';
import { CompanionOrbStage } from '../../src/companion/CompanionOrbStage';

const panelProps = {
  snapshot: null,
  onRestore: vi.fn(),
};
const stageProps = {
  expanded: false,
  onToggle: vi.fn(),
  onRestore: vi.fn(),
  onMove: vi.fn(),
  onSnap: vi.fn(),
  onMenu: vi.fn(),
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('Companion proactive peek', () => {
  it('sends dropped error text with the selected action', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('electronAPI', { companion: { sendQuickMessageWithContext: send } });
    render(<CompanionMicroPanel {...panelProps} />);
    fireEvent.drop(screen.getByRole('region', { name: '桌面伙伴' }), {
      dataTransfer: { files: [], getData: () => 'TypeError: broken' },
    });
    const action = await screen.findByRole('button', { name: '解释错误' });
    fireEvent.click(action);
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('TypeError: broken') })
      )
    );
    expect(send.mock.calls[0][0].message).toContain('</oria-attached-material>');
    expect(screen.getByText(/📎 选中的文字/)).toBeTruthy();
    expect(screen.queryByText(/TypeError: broken/)).toBeNull();
    expect(screen.queryByRole('button', { name: '解释错误' })).toBeNull();
  });

  it('offers image actions for a dropped screenshot', async () => {
    render(<CompanionMicroPanel {...panelProps} />);
    const file = new File(['image'], 'screen.png', { type: 'image/png' });
    fireEvent.drop(screen.getByRole('region', { name: '桌面伙伴' }), {
      dataTransfer: { files: [file], getData: () => '' },
    });
    expect(await screen.findByRole('button', { name: '描述图片' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '提取文字' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '分析问题' })).toBeTruthy();
  });

  it('shows pending approval status only when quiet mode is off', () => {
    const snapshot = {
      runningCount: 0,
      pendingApprovalCount: 1,
      deliveredCount: 0,
      chiefBotAppearance: { silhouette: 'luma', accentColor: '#aaa', name: 'Oria' },
      items: [{ id: '1', title: 'Review', status: 'pending-approval' as const }],
    };
    const { rerender } = render(
      <CompanionOrbStage {...stageProps} snapshot={snapshot} quietMode={false} />
    );
    expect(screen.getByRole('button', { name: /等待审批/ })).toBeTruthy();
    rerender(<CompanionOrbStage {...stageProps} snapshot={snapshot} quietMode />);
    expect(screen.queryByRole('button', { name: /等待审批/ })).toBeNull();
  });
});

it('hands an orb drop to the panel and expands it', async () => {
  const setExpanded = vi.fn().mockResolvedValue(undefined);
  const { CompanionApp } = await import('../../src/companion/CompanionApp');
  let staged: unknown;
  let receive: ((layout: { expanded: boolean }) => void) | undefined;
  setExpanded.mockImplementation(async () => receive?.({ expanded: true }));
  vi.stubGlobal('electronAPI', {
    companion: {
      surface: 'companion',
      setExpanded,
      stageDrop: async (drop: unknown) => {
        staged = drop;
        return true;
      },
      takeDrop: async () => {
        const drop = staged;
        staged = null;
        return drop;
      },
      onLayoutState: (listener: typeof receive) => {
        receive = listener;
        return () => {};
      },
    },
  });
  render(
    <>
      <CompanionApp />
      <CompanionMicroPanel {...panelProps} />
    </>
  );
  fireEvent.drop(screen.getByRole('button', { name: 'Oria' }), {
    dataTransfer: { files: [], getData: () => 'Error: handoff' },
  });
  await waitFor(() => expect(setExpanded).toHaveBeenCalledWith(true));
  expect(await screen.findByText('Error: handoff')).toBeTruthy();
  expect(localStorage.getItem('oria.companion.pendingPeek')).toBeNull();
});

it('persists quiet mode and restores it on reopening', () => {
  const { unmount } = render(<CompanionMicroPanel {...panelProps} />);
  fireEvent.click(screen.getByRole('button', { name: '免打扰' }));
  expect(localStorage.getItem('oria.companion.quietMode')).toBe('true');
  unmount();
  render(<CompanionMicroPanel {...panelProps} />);
  expect(screen.getByRole('button', { name: '免打扰' }).getAttribute('aria-pressed')).toBe('true');
});

it('caps dropped text and preserves it for custom questions', async () => {
  const send = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('electronAPI', { companion: { sendQuickMessageWithContext: send } });
  render(<CompanionMicroPanel {...panelProps} />);
  fireEvent.drop(screen.getByRole('region', { name: '桌面伙伴' }), {
    dataTransfer: { files: [], getData: () => 'x'.repeat(5000) },
  });
  await screen.findByRole('button', { name: '解释错误' });
  fireEvent.change(screen.getByRole('textbox', { name: '给 Oria 发消息' }), {
    target: { value: '怎么解决？' },
  });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  await waitFor(() => expect(send).toHaveBeenCalled());
  expect(send.mock.calls[0][0].message).toContain('怎么解决？');
  expect(send.mock.calls[0][0].message.match(/x/g)).toHaveLength(4000);
});

it('sends the image attachment with the chosen action', async () => {
  const send = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('electronAPI', { companion: { sendQuickMessageWithContext: send } });
  render(<CompanionMicroPanel {...panelProps} />);
  fireEvent.drop(screen.getByRole('region', { name: '桌面伙伴' }), {
    dataTransfer: {
      files: [new File(['image'], 'screen.png', { type: 'image/png' })],
      getData: () => '',
    },
  });
  fireEvent.click(await screen.findByRole('button', { name: '描述图片' }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        message: '描述图片',
        imageTitle: 'screen.png',
        imageDataUrl: expect.stringMatching(/^data:image\/png;base64,/),
      })
    )
  );
});

it('uses English for approval, peek actions, errors, and orb status', async () => {
  localStorage.setItem('new-cc-settings', JSON.stringify({ language: 'en' }));
  const send = vi.fn().mockRejectedValue(new Error('failed'));
  vi.stubGlobal('electronAPI', { companion: { sendQuickMessageWithContext: send } });
  const snapshot = {
    runningCount: 0,
    pendingApprovalCount: 1,
    deliveredCount: 0,
    chiefBotAppearance: { silhouette: 'luma', accentColor: '#aaa', name: 'Oria' },
    items: [{ id: '1', title: 'Review', status: 'pending-approval' as const }],
  };
  render(
    <>
      <CompanionMicroPanel {...panelProps} snapshot={snapshot} />
      <CompanionOrbStage {...stageProps} snapshot={snapshot} />
    </>
  );
  fireEvent.click(screen.getByTitle('Review'));
  expect(screen.getByRole('button', { name: 'Inspect' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Awaiting approval' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Quiet mode' })).toBeTruthy();
  fireEvent.drop(screen.getByRole('region', { name: 'Desktop companion' }), {
    dataTransfer: { files: [], getData: () => 'Error: broken' },
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Explain error' }));
  expect(await screen.findByText(/Failed to send/)).toBeTruthy();
  expect(send.mock.calls[0][0].message).toContain('<oria-attached-material title="Selected text">');
});
