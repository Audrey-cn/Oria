import { readFileSync } from 'node:fs';
import { parse, type Declaration, type Rule } from 'postcss';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ShellModeTabs } from '../../src/modules/bot-shell/components/ShellModeTabs';
import { SidebarFooter } from '../../src/widgets/codex-shell/ui/SidebarFooter';
import { BotListSidebar } from '../../src/modules/bot-shell/components/BotListSidebar';
import type { AppSettings } from '../../src/types';

const themeTokens = readFileSync('src/styles/obsidian-tokens.css', 'utf8');
const styles = readFileSync('src/modules/bot-shell/components/bot-shell.css', 'utf8');

function mountDock(surface: 'workbench' | 'bots', collapsed = false) {
  const onOpenSettings = vi.fn();
  const onSwitchToWorkbench = vi.fn();
  const view = render(
    <>
      <style>{themeTokens + styles}</style>
      {surface === 'workbench' ? (
        <SidebarFooter
          settings={{ language: 'en', userName: 'Avery' } as AppSettings}
          onOpenSettings={onOpenSettings}
          modeToggle={<ShellModeTabs mode="workbench" language="en" onSelect={vi.fn()} />}
        />
      ) : (
        <BotListSidebar
          language="en"
          cards={[]}
          search=""
          selectedProfile={null}
          onSearch={vi.fn()}
          onSelect={vi.fn()}
          onCreate={vi.fn(async () => true)}
          canCreate={false}
          creating={false}
          loading={false}
          onSwitchToWorkbench={onSwitchToWorkbench}
          userName="Avery"
          onOpenSettings={onOpenSettings}
          collapsed={collapsed}
        />
      )}
      <button type="button">Outside dock</button>
    </>
  );
  const identity = screen.getByRole('button', {
    name: collapsed ? 'Settings · ⌘,' : 'Avery · Settings · ⌘,',
  });
  const dock = identity.closest<HTMLElement>('.shell-bottom-dock')!;
  return { ...view, dock, identity, onOpenSettings, onSwitchToWorkbench };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe.each(['workbench', 'bots'] as const)('%s quiet sidebar dock', (surface) => {
  it('keeps a 30px avatar and compact mode track inside full-height hit targets', () => {
    const { dock, identity, onOpenSettings } = mountDock(surface);
    expect(getComputedStyle(dock).height).toBe('62px');
    const row = dock.querySelector('.shell-dock-user-row')!;
    expect(getComputedStyle(row).height).toBe('44px');
    expect(getComputedStyle(row).gap).toBe('8px');
    expect(getComputedStyle(dock).padding).toBe('0px 12px 16px');
    expect(getComputedStyle(dock).borderTopWidth).toBe('0px');
    expect(getComputedStyle(dock).boxShadow).toBe('none');
    const modes = within(dock).getByRole('group', { name: 'Shell mode' });
    expect(identity.nextElementSibling).toBe(modes);
    expect(within(dock).getAllByRole('button')).toEqual([
      identity,
      ...within(modes).getAllByRole('button'),
    ]);
    expect(dock.querySelector('.shell-dock-mode-tray')).toBeNull();
    expect(dock.querySelector('.lucide-settings')).toBeNull();
    const name = within(identity).getByText('Avery');
    expect(getComputedStyle(name).display).toBe('none');
    expect(getComputedStyle(modes).maxWidth).toBe('180px');
    expect(getComputedStyle(modes).height).toBe('36px');
    expect(getComputedStyle(identity).width).toBe('44px');
    expect(getComputedStyle(identity).height).toBe('44px');
    expect(getComputedStyle(within(modes).getAllByRole('button')[0]).height).toBe('44px');
    const avatar = within(identity).getByRole('img', { name: 'Avery' });
    expect(getComputedStyle(avatar).width).toBe('30px');
    expect(getComputedStyle(avatar).height).toBe('30px');
    expect(getComputedStyle(avatar).borderRadius).toBe('50%');
    fireEvent.click(identity);
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it('keeps hover and keyboard focus quiet without revealing extra controls', () => {
    vi.useFakeTimers();
    const { dock, identity } = mountDock(surface);
    const buttons = within(dock).getAllByRole('button');
    expect(buttons).toHaveLength(3);
    fireEvent.mouseEnter(dock);
    act(() => identity.focus());
    expect(document.activeElement).toBe(identity);
    expect(within(dock).getAllByRole('button')).toEqual(buttons);
    expect(dock.querySelector('.shell-dock-mode-tray')).toBeNull();
    fireEvent.mouseLeave(dock);
    act(() => screen.getByRole('button', { name: 'Outside dock' }).focus());
    act(() => vi.advanceTimersByTime(200));
    expect(within(dock).getAllByRole('button')).toEqual(buttons);
    expect(dock.hasAttribute('data-mode-switcher-open')).toBe(false);
  });
});

it('removes the Workbench identity hover plate, keeping text-only hover feedback', () => {
  // jsdom never applies :hover, so assert the scoped override that outranks the
  // shared `.shell-dock-user-button:hover` plate in bot-shell.css.
  const overrides = parse(readFileSync('src/index.css', 'utf8')).nodes.filter(
    (node): node is Rule =>
      node.type === 'rule' && node.selector === '[data-shell-sidebar] .shell-dock-user-button:hover'
  );
  expect(overrides).toHaveLength(1);
  const declarations = overrides[0].nodes.filter(
    (node): node is Declaration => node.type === 'decl'
  );
  expect(declarations.map((decl) => [decl.prop, decl.value])).toEqual([
    ['background', 'transparent'],
  ]);
});

it('keeps one usable Workbench switch above the avatar in the collapsed Bots rail', () => {
  const { dock, identity, onSwitchToWorkbench, onOpenSettings } = mountDock('bots', true);
  const mode = within(dock).getByRole('button', { name: 'Back to Workbench' });
  const create = within(dock).getByRole('button', { name: 'New Bot / Group' });
  expect(within(dock).getAllByRole('button')).toEqual([create, mode, identity]);
  expect(mode.getAttribute('data-shell-mode-toggle')).toBe('workbench');
  expect(within(dock).queryByRole('group')).toBeNull();
  fireEvent.click(mode);
  expect(onSwitchToWorkbench).toHaveBeenCalledOnce();
  fireEvent.click(identity);
  expect(onOpenSettings).toHaveBeenCalledOnce();
});
