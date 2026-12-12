import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BotListSidebar,
  type BotListSidebarProps,
} from '../../src/modules/bot-shell/components/BotListSidebar';
import type { BotCardView } from '../../src/modules/bot-shell/model/types';

const sidebarStyles = readFileSync('src/modules/bot-shell/components/bot-shell.css', 'utf8');
// jsdom has no pointer layout; map the hover selector to an explicit pointer state.
const pointerStyles = sidebarStyles.replaceAll(':hover', '[data-test-hover]');

const card = (
  id: string,
  profile: string | null,
  subtitle: string,
  kind: BotCardView['kind'] = 'direct'
): BotCardView => ({
  id,
  profile,
  displayName: id,
  subtitle,
  kind,
  updatedAt: null,
  running: false,
  linkedSessionCount: 1,
  linkedRoutineCount: 0,
});

const cards = [
  card('Chief', null, 'Chief recent conversation'),
  card('Alpha', 'alpha', 'Alpha recent conversation'),
  card('Research circle', 'research', 'Group recent conversation', 'group'),
];

function mountSidebar(overrides: Partial<BotListSidebarProps> = {}) {
  return render(
    <>
      <style>{pointerStyles}</style>
      <BotListSidebar
        language="en"
        cards={cards}
        selectedProfile={null}
        search=""
        onSearch={vi.fn()}
        onSelect={vi.fn()}
        onCreate={vi.fn(async () => true)}
        canCreate={false}
        creating={false}
        loading={false}
        onSwitchToWorkbench={vi.fn()}
        {...overrides}
      />
    </>
  );
}

afterEach(cleanup);

describe('sidebar canvas', () => {
  it('localizes the collapsed chief biography and normalizes the default name', () => {
    mountSidebar({ language: 'zh', collapsed: true, cards: [card('Default', null, 'Ready')] });
    fireEvent.focus(screen.getByRole('button', { name: /Default/ }));
    const tooltip = screen.getByRole('tooltip');
    expect(within(tooltip).getByText('Oria')).toBeTruthy();
    expect(within(tooltip).getByText('首席')).toBeTruthy();
    expect(within(tooltip).queryByText('Default')).toBeNull();
  });

  it.each([
    { selected: false, hovered: false },
    { selected: false, hovered: true },
    { selected: true, hovered: false },
    { selected: true, hovered: true },
  ])(
    'keeps the Chief hero on the canvas with selected=$selected and hovered=$hovered',
    ({ selected, hovered }) => {
      mountSidebar({ selectedProfile: selected ? null : 'alpha' });
      const chief = screen.getByRole('button', { name: 'Select Bot Chief' });
      if (hovered) chief.setAttribute('data-test-hover', '');

      const style = getComputedStyle(chief);
      expect(style.backgroundColor).toBe('rgba(0, 0, 0, 0)');
      expect(style.borderTopWidth).toBe('0px');
      expect(style.borderRightWidth).toBe('0px');
      expect(style.borderBottomWidth).toBe('0px');
      expect(style.borderLeftWidth).toBe('0px');
      expect(style.boxShadow).toBe('none');
      const orb = chief.querySelector('.bot-orb--hero')!;
      expect(getComputedStyle(orb).width).toBe('128px');
      expect(within(chief).getByText('Chief', { selector: '.bot-chief-badge' })).toBeTruthy();
    }
  );

  it('removes the Chief preview while preserving existing group and compact Bot rows', () => {
    mountSidebar();
    const chief = screen.getByRole('button', { name: 'Select Bot Chief' });
    expect(chief.querySelector('.bot-card-preview')).toBeNull();
    expect(chief.textContent).not.toContain('Chief recent conversation');
    const group = screen.getByRole('button', { name: 'Select Bot Research circle' });
    expect(group.querySelector('.bot-card-preview')).toBeNull();
    expect(within(group).getByText('Research circle')).toBeTruthy();
    const alpha = screen.getByRole('button', { name: 'Select Bot Alpha' });
    expect(alpha.querySelector('.bot-card-preview')).toBeNull();
  });

  it('keeps the named fallback Chief hero on the canvas without a preview', () => {
    mountSidebar({ cards: [cards[1]], selectedProfile: 'alpha' });
    const alpha = screen.getByRole('button', { name: 'Select Bot Alpha' });
    expect(alpha.querySelector('.bot-card-preview')).toBeNull();
    const style = getComputedStyle(alpha);
    expect(style.backgroundColor).toBe('rgba(0, 0, 0, 0)');
    expect(style.borderTopWidth).toBe('0px');
    expect(style.boxShadow).toBe('none');
  });

  it.each([false, true])(
    'keeps the Bots dock free of a top divider when collapsed=%s',
    (collapsed) => {
      const { container } = mountSidebar({ collapsed });
      const dock = container.querySelector('.shell-bottom-dock')!;
      expect(getComputedStyle(dock).borderTopWidth).toBe('0px');
      expect(getComputedStyle(dock).boxShadow).toBe('none');
    }
  );

  it('separates the pinned Chief from other collapsed Bots with a centered hairline', () => {
    const { container } = mountSidebar({ collapsed: true });
    const chief = screen.getByRole('button', { name: 'Select Bot Chief' });
    const divider = container.querySelector<HTMLElement>('[data-bot-chief-divider]')!;
    expect(divider).toBeTruthy();
    expect(divider.previousElementSibling).toBe(chief.parentElement);
    expect(chief.parentElement?.classList.contains('bot-hero-spotlight-slot')).toBe(true);
    expect(divider.previousElementSibling?.contains(chief)).toBe(true);
    expect(divider.getAttribute('aria-hidden')).toBe('true');
    expect(getComputedStyle(divider).width).toBe('24px');
    expect(getComputedStyle(divider).height).toBe('1px');
    expect(getComputedStyle(divider).alignSelf).toBe('center');
    expect(
      chief.compareDocumentPosition(screen.getByRole('button', { name: 'Select Bot Alpha' })) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('places the collapsed create action first in the bottom dock and keeps it usable', () => {
    const { container } = mountSidebar({ collapsed: true, canCreate: true });
    const create = screen.getByRole('button', { name: 'New Bot / Group', exact: true });
    const dock = container.querySelector('.shell-bottom-dock')!;
    expect(create.closest('[data-shell-sidebar-topbar]')).toBeNull();
    expect(dock.querySelector('[data-bot-collapsed-tools]')?.firstElementChild).toBe(
      create.closest('.bot-sidebar-create-anchor')
    );
    fireEvent.click(create);
    fireEvent.click(screen.getByRole('menuitem', { name: 'New Bot' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('keeps Bot labels mounted while the rail fades between widths', () => {
    const { rerender } = mountSidebar({ search: 'alpha' });
    const alpha = screen.getByRole('button', { name: 'Select Bot Alpha' });
    const label = alpha.querySelector('.bot-card-copy')!;
    expect(screen.queryByRole('searchbox')).toBeNull();
    rerender(
      <>
        <style>{pointerStyles}</style>
        <BotListSidebar
          language="en"
          cards={cards}
          selectedProfile={null}
          search="alpha"
          onSearch={vi.fn()}
          onSelect={vi.fn()}
          onCreate={vi.fn(async () => true)}
          canCreate={false}
          creating={false}
          loading={false}
          onSwitchToWorkbench={vi.fn()}
          collapsed
        />
      </>
    );
    expect(screen.getByRole('button', { name: 'Select Bot Alpha' })).toBe(alpha);
    expect(alpha.querySelector('.bot-card-copy')).toBe(label);
    expect(label.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Select Bot Chief' })).toBeTruthy();
  });
});
