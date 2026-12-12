import { describe, expect, it } from 'vitest';
import {
  SIDEBAR_NARROW_COLLAPSE_WIDTH,
  shouldCollapseSidebarForNarrowShell,
} from '../../src/modules/chat-shell/components/ChatShell.utils';

describe('shouldCollapseSidebarForNarrowShell', () => {
  it('collapses on first measurement inside the narrow breakpoint', () => {
    expect(shouldCollapseSidebarForNarrowShell(0, SIDEBAR_NARROW_COLLAPSE_WIDTH)).toBe(true);
    expect(shouldCollapseSidebarForNarrowShell(0, 480)).toBe(true);
  });

  it('collapses when crossing from wide to narrow', () => {
    expect(
      shouldCollapseSidebarForNarrowShell(
        SIDEBAR_NARROW_COLLAPSE_WIDTH + 1,
        SIDEBAR_NARROW_COLLAPSE_WIDTH
      )
    ).toBe(true);
    expect(shouldCollapseSidebarForNarrowShell(1280, 700)).toBe(true);
  });

  it('keeps the sidebar state while staying narrow or staying wide', () => {
    expect(shouldCollapseSidebarForNarrowShell(700, 640)).toBe(false);
    expect(shouldCollapseSidebarForNarrowShell(1280, 1000)).toBe(false);
    expect(shouldCollapseSidebarForNarrowShell(700, 700)).toBe(false);
  });

  it('never collapses above the breakpoint or before measurement', () => {
    expect(shouldCollapseSidebarForNarrowShell(0, SIDEBAR_NARROW_COLLAPSE_WIDTH + 1)).toBe(false);
    expect(shouldCollapseSidebarForNarrowShell(700, 900)).toBe(false);
    expect(shouldCollapseSidebarForNarrowShell(0, 0)).toBe(false);
  });
});
