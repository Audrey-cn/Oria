import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, cleanup } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { OriaCoreWorkspaceTabStrip } from '../../src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip';

afterEach(cleanup);
it('places the add button after tabs and portals its menu outside clipping ancestors', () => {
  const props = {
    language: 'en' as const,
    tabs: [
      {
        id: 'files',
        kind: 'files' as const,
        title: 'Files',
        source: 'manual' as const,
        closable: true,
        createdAt: 0,
        updatedAt: 0,
      },
    ],
    activeTabId: 'files',
    onActivateTab: vi.fn(),
    onCloseTab: vi.fn(),
    showAddButton: true,
  };
  const { container, rerender } = render(
    <div style={{ overflow: 'hidden' }}>
      <OriaCoreWorkspaceTabStrip {...props} />
    </div>
  );
  const tab = container.querySelector('[data-oria-core-workspace-tab-item]')!;
  const add = screen.getByTestId('add-workspace-tab');
  expect(tab.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(add);
  rerender(
    <div style={{ overflow: 'hidden' }}>
      <OriaCoreWorkspaceTabStrip {...props} addMenuOpen />
    </div>
  );
  const menu = screen.getByRole('menu');
  expect(menu.parentElement).toBe(document.body);
  expect(menu).toHaveClass('fixed');
});
