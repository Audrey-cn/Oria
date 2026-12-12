import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  classifySshLatencyUi,
  SshLatencyBadge,
} from '../../src/features/ssh-connection/ui/SshLatencyBadge';

describe('SshLatencyBadge', () => {
  it('classifies RTT latency into healthy, degraded, poor, and offline bands', () => {
    expect(classifySshLatencyUi(42)).toBe('healthy');
    expect(classifySshLatencyUi(220)).toBe('degraded');
    expect(classifySshLatencyUi(620)).toBe('poor');
    expect(classifySshLatencyUi(null)).toBe('offline');
  });

  it('renders ms badge for connected hosts and reconnecting pill during drops', () => {
    const { rerender } = render(<SshLatencyBadge rttMs={38.4} phase="connected" language="zh" />);
    expect(screen.getByText('38 ms')).toBeTruthy();

    rerender(<SshLatencyBadge rttMs={null} phase="reconnecting" language="zh" />);
    expect(screen.getByText('重连中')).toBeTruthy();
  });
});
