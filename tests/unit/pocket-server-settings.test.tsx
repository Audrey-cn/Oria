import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PocketServerSettingsSection } from '../../src/widgets/settings-shell/ui/PocketServerSettingsSection';

describe('Pocket Server settings', () => {
  it('shows the brand, offline checklist and commands', () => {
    render(<PocketServerSettingsSection language="zh" />);
    expect(screen.getByAltText('Omarchy Android').getAttribute('src')).toContain(
      'omarchy-android-icon'
    );
    expect(screen.getByText(/独立移动开发机器/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /GitHub/ })).toBeTruthy();
    expect(screen.getByText(/原生客户端兼容信息/)).toBeTruthy();
    for (const text of [
      '安装 Omarchy Android',
      '手机防休眠必做清单',
      '开启 Tailscale 异地/局域网组网',
      '启动常驻模式',
    ])
      expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByText(/git clone https:/)).toBeTruthy();
    expect(
      screen.getAllByText(/\.\/scripts\/home-server-mode\.sh --with-vnc/).length
    ).toBeGreaterThan(0);
    expect(screen.getByText(/max_phantom_processes 2147483647/)).toBeTruthy();
  });
  it('copies a command and gives feedback', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<PocketServerSettingsSection language="zh" />);
    fireEvent.click(screen.getAllByRole('button', { name: '复制' })[0]);
    await waitFor(() => expect(screen.getByText('已复制')).toBeTruthy());
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('git clone'));
    vi.unstubAllGlobals();
  });
  it('hands off both guided tasks', () => {
    const onGuide = vi.fn();
    render(<PocketServerSettingsSection language="zh" onGuide={onGuide} />);
    fireEvent.click(screen.getByRole('button', { name: '让 Oria 引导首次打通 SSH' }));
    expect(onGuide).toHaveBeenLastCalledWith(expect.stringMatching(/Tailscale[\s\S]*SSH/));
    fireEvent.click(screen.getByRole('button', { name: '已连 SSH？让 Bot 打通桌面与 Tailscale' }));
    expect(onGuide).toHaveBeenLastCalledWith(
      expect.stringMatching(/127\.0\.0\.1:5901[\s\S]*Tailscale/)
    );
  });
});
