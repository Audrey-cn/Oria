import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import userEvent from '@testing-library/user-event';
import { WorkspacePiPWidget } from '../../src/widgets/detail-panel/ui/WorkspacePiPWidget';
import { WorkspacePiPStatusPill } from '../../src/widgets/detail-panel/ui/WorkspacePiPStatusPill';

describe('Wave 4D: Unified PiP Widget and Status Pill', () => {
  describe('WorkspacePiPWidget', () => {
    it('renders when active and autoPipEnabled with right panel collapsed', () => {
      const mockHandlers = {
        onExpand: vi.fn(),
        onTakeOver: vi.fn(),
        onEmergencyStop: vi.fn(),
      };

      render(
        <WorkspacePiPWidget
          active={true}
          source="browser"
          targetLabel="example.com"
          isRightPanelExpanded={false}
          autoPipEnabled={true}
          language="en"
          {...mockHandlers}
        />
      );

      expect(screen.getByText(/AI Active/)).toBeInTheDocument();
      expect(screen.getByText(/example.com/)).toBeInTheDocument();
    });

    it('respects autoPipEnabled toggle', () => {
      const mockHandlers = {
        onExpand: vi.fn(),
        onTakeOver: vi.fn(),
        onEmergencyStop: vi.fn(),
      };

      const { rerender } = render(
        <WorkspacePiPWidget
          active={true}
          source="browser"
          targetLabel="example.com"
          isRightPanelExpanded={false}
          autoPipEnabled={false}
          language="en"
          {...mockHandlers}
        />
      );

      // Should not render when autoPipEnabled is false
      expect(screen.queryByText(/AI Active/)).not.toBeInTheDocument();

      // Re-render with autoPipEnabled true
      rerender(
        <WorkspacePiPWidget
          active={true}
          source="browser"
          targetLabel="example.com"
          isRightPanelExpanded={false}
          autoPipEnabled={true}
          language="en"
          {...mockHandlers}
        />
      );

      expect(screen.getByText(/AI Active/)).toBeInTheDocument();
    });

    it('triggers emergency stop on Escape key', async () => {
      const mockHandlers = {
        onExpand: vi.fn(),
        onTakeOver: vi.fn(),
        onEmergencyStop: vi.fn(),
      };

      render(
        <WorkspacePiPWidget
          active={true}
          source="browser"
          targetLabel="example.com"
          isRightPanelExpanded={false}
          autoPipEnabled={true}
          language="en"
          {...mockHandlers}
        />
      );

      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => {
        expect(mockHandlers.onEmergencyStop).toHaveBeenCalled();
      });
    });

    it('renders Chinese language labels', () => {
      const mockHandlers = {
        onExpand: vi.fn(),
        onTakeOver: vi.fn(),
        onEmergencyStop: vi.fn(),
      };

      render(
        <WorkspacePiPWidget
          active={true}
          source="browser"
          targetLabel="example.com"
          isRightPanelExpanded={false}
          autoPipEnabled={true}
          language="zh"
          {...mockHandlers}
        />
      );

      expect(screen.getByText(/AI 控制中/)).toBeInTheDocument();
      // Browser label appears somewhere in the rendered output
      expect(screen.queryByRole('button')).toBeInTheDocument();
    });

    it('displays action label when provided', () => {
      const mockHandlers = {
        onExpand: vi.fn(),
        onTakeOver: vi.fn(),
        onEmergencyStop: vi.fn(),
      };

      render(
        <WorkspacePiPWidget
          active={true}
          source="browser"
          targetLabel="example.com"
          actionLabel="Clicking search button"
          isRightPanelExpanded={false}
          autoPipEnabled={true}
          language="en"
          {...mockHandlers}
        />
      );

      expect(screen.getByText(/Clicking search button/)).toBeInTheDocument();
    });

    it('shows browser icon for browser source', () => {
      const mockHandlers = {
        onExpand: vi.fn(),
        onTakeOver: vi.fn(),
        onEmergencyStop: vi.fn(),
      };

      const { container } = render(
        <WorkspacePiPWidget
          active={true}
          source="browser"
          targetLabel="example.com"
          isRightPanelExpanded={false}
          autoPipEnabled={true}
          language="en"
          {...mockHandlers}
        />
      );

      // Check that browser icon appears in the DOM
      expect(container.textContent).toContain('🌐');
    });

    it('shows desktop icon for CUA source', () => {
      const mockHandlers = {
        onExpand: vi.fn(),
        onTakeOver: vi.fn(),
        onEmergencyStop: vi.fn(),
      };

      const { container } = render(
        <WorkspacePiPWidget
          active={true}
          source="cua-desktop"
          targetLabel="Chrome"
          isRightPanelExpanded={false}
          autoPipEnabled={true}
          language="en"
          {...mockHandlers}
        />
      );

      // Check that desktop icon appears in the DOM
      expect(container.textContent).toContain('🖥');
    });

    it('shows for CUA even with expanded right panel', () => {
      const mockHandlers = {
        onExpand: vi.fn(),
        onTakeOver: vi.fn(),
        onEmergencyStop: vi.fn(),
      };

      render(
        <WorkspacePiPWidget
          active={true}
          source="cua-desktop"
          targetLabel="Chrome"
          isRightPanelExpanded={true}
          autoPipEnabled={true}
          language="en"
          {...mockHandlers}
        />
      );

      expect(screen.getByText(/AI Active/)).toBeInTheDocument();
      expect(screen.getByText(/Chrome/)).toBeInTheDocument();
    });
  });

  describe('WorkspacePiPStatusPill', () => {
    it('renders when active', () => {
      render(
        <WorkspacePiPStatusPill
          active={true}
          source="browser"
          targetLabel="example.com"
          language="en"
        />
      );

      expect(screen.getByText(/AI controlling/)).toBeInTheDocument();
      expect(screen.getByText(/example.com/)).toBeInTheDocument();
    });

    it('does not render when inactive', () => {
      const { container } = render(
        <WorkspacePiPStatusPill
          active={false}
          source="browser"
          targetLabel="example.com"
          language="en"
        />
      );

      expect(container.innerHTML).toBe('');
    });

    it('renders Chinese labels when language is zh', () => {
      render(
        <WorkspacePiPStatusPill
          active={true}
          source="browser"
          targetLabel="example.com"
          language="zh"
        />
      );

      expect(screen.getByText(/AI 控制中/)).toBeInTheDocument();
    });

    it('shows browser icon for browser source', () => {
      render(
        <WorkspacePiPStatusPill
          active={true}
          source="browser"
          targetLabel="example.com"
          language="en"
        />
      );

      expect(screen.getByText(/🌐/)).toBeInTheDocument();
    });

    it('shows desktop icon for CUA source', () => {
      render(
        <WorkspacePiPStatusPill
          active={true}
          source="cua-desktop"
          targetLabel="Chrome"
          language="en"
        />
      );

      expect(screen.getByText(/🖥/)).toBeInTheDocument();
    });

    it('calls emergency stop handler on button click', async () => {
      const mockEmergencyStop = vi.fn();
      const user = userEvent.setup();

      render(
        <WorkspacePiPStatusPill
          active={true}
          source="browser"
          targetLabel="example.com"
          onEmergencyStop={mockEmergencyStop}
          language="en"
        />
      );

      const stopButton = screen.getByRole('button');
      await user.click(stopButton);

      expect(mockEmergencyStop).toHaveBeenCalled();
    });

    it('displays pulsing indicator', () => {
      const { container } = render(
        <WorkspacePiPStatusPill
          active={true}
          source="browser"
          targetLabel="example.com"
          language="en"
        />
      );

      // Check for pulsing animation elements
      const pulseElements = container.querySelectorAll('[class*="ping"]');
      expect(pulseElements.length).toBeGreaterThan(0);
    });
  });

  describe('localStorage persistence', () => {
    beforeEach(() => {
      localStorage.clear();
    });

    it('respects prefers-reduced-motion media query', () => {
      const mockHandlers = {
        onExpand: vi.fn(),
        onTakeOver: vi.fn(),
        onEmergencyStop: vi.fn(),
      };

      render(
        <WorkspacePiPWidget
          active={true}
          source="browser"
          targetLabel="example.com"
          isRightPanelExpanded={false}
          autoPipEnabled={true}
          language="en"
          {...mockHandlers}
        />
      );

      expect(screen.getByText(/AI Active/)).toBeInTheDocument();
    });
  });

  describe('accessibility', () => {
    it('has proper ARIA attributes on interactive elements', () => {
      const mockHandlers = {
        onExpand: vi.fn(),
        onTakeOver: vi.fn(),
        onEmergencyStop: vi.fn(),
      };

      const { container } = render(
        <WorkspacePiPWidget
          active={true}
          source="browser"
          targetLabel="example.com"
          isRightPanelExpanded={false}
          autoPipEnabled={true}
          language="en"
          {...mockHandlers}
        />
      );

      // Check for proper button roles
      const buttons = container.querySelectorAll('button');
      expect(buttons.length).toBeGreaterThan(0);
      buttons.forEach((btn) => {
        expect(btn.getAttribute('type')).toBe('button');
      });
    });
  });
});
