import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotComputerQuickStartCards } from '../../src/widgets/settings-shell/ui/BotComputerQuickStartCards';

afterEach(cleanup);

describe('Bot Computer quick start', () => {
  it('opens both paths for an unconfigured host and collapses them for a configured host', () => {
    const { unmount } = render(
      <BotComputerQuickStartCards zh={false} hasConfiguredHosts={false} />
    );
    expect(screen.getByText('Deploy Clean Docker Environment')).toBeTruthy();
    expect(screen.getByText('Old Android Pocket Server')).toBeTruthy();
    unmount();
    render(<BotComputerQuickStartCards zh={false} hasConfiguredHosts />);
    expect(screen.queryByText('Deploy Clean Docker Environment')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Deploy a Bot Computer' }));
    expect(screen.getByText('Old Android Pocket Server')).toBeTruthy();
  });

  it('updates the initial state when host configuration arrives asynchronously', () => {
    const { rerender } = render(
      <BotComputerQuickStartCards zh={false} hasConfiguredHosts={false} />
    );
    rerender(<BotComputerQuickStartCards zh={false} hasConfiguredHosts />);
    expect(screen.queryByText('Old Android Pocket Server')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Deploy a Bot Computer' }));
    rerender(<BotComputerQuickStartCards zh={false} hasConfiguredHosts={false} />);
    expect(screen.getByText('Old Android Pocket Server')).toBeTruthy();
  });

  it('passes selected desktop style and profiles to Oria', () => {
    const onGuide = vi.fn();
    render(<BotComputerQuickStartCards zh={false} hasConfiguredHosts={false} onGuide={onGuide} />);
    fireEvent.click(screen.getByRole('button', { name: /Omarchy/ }));
    fireEvent.click(screen.getByRole('button', { name: /Browser/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Let Oria guide deployment' }));
    expect(onGuide).toHaveBeenCalledWith(
      expect.stringMatching(/Docker[\s\S]*omarchy[\s\S]*browser/i)
    );
  });

  it('shows the four Android steps and anti-sleep checklist without fetching them', () => {
    render(<BotComputerQuickStartCards zh hasConfiguredHosts={false} />);
    fireEvent.click(screen.getByRole('button', { name: '查看 4 步离线指南' }));
    expect(screen.getAllByRole('button', { expanded: true, name: /指南/ })).toHaveLength(1);
    expect(screen.getByText(/home-server-mode\.sh --with-vnc/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '文档与表格' })).toBeTruthy();
    expect(screen.getByText(/安装 Android Omarchy/)).toBeTruthy();
    expect(screen.getByText(/充电常亮.*后台加锁.*电池优化/)).toBeTruthy();
    expect(screen.getByText(/开启 Tailscale/)).toBeTruthy();
    expect(screen.getByText(/home-server-mode\.sh/)).toBeTruthy();
  });
});
