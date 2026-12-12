import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  readBotPanelState,
  writeBotPanelState,
} from '../../src/modules/bot-shell/model/botPanelState';

const key = 'new-cc-bot-panels:v1';
beforeEach(() => localStorage.removeItem(key));
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(key);
});

describe('Bot panel preferences', () => {
  it('opens Activity on first use and respects an explicitly closed drawer afterward', () => {
    expect(readBotPanelState(true)).toEqual({ sidebarCollapsed: false, drawerTab: 'tasks' });
    writeBotPanelState({ sidebarCollapsed: true, drawerTab: null });
    expect(readBotPanelState(true)).toEqual({ sidebarCollapsed: true, drawerTab: null });
  });

  it.each(['settings', 'tasks', null] as const)(
    'restores the %s drawer and sidebar state from storage',
    (drawerTab) => {
      writeBotPanelState({ sidebarCollapsed: true, drawerTab });
      expect(readBotPanelState()).toEqual({ sidebarCollapsed: true, drawerTab });
    }
  );

  it.each(['{broken', 'null', '[]', '42', '{"sidebarCollapsed":"false","drawerTab":"unknown"}'])(
    'falls back to usable defaults for invalid stored data: %s',
    (stored) => {
      localStorage.setItem(key, stored);
      expect(readBotPanelState()).toEqual({ sidebarCollapsed: false, drawerTab: null });
    }
  );

  it('tolerates unavailable storage on reads and writes', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('Blocked');
    });
    expect(readBotPanelState()).toEqual({ sidebarCollapsed: false, drawerTab: null });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Full');
    });
    expect(() => writeBotPanelState({ sidebarCollapsed: true, drawerTab: 'tasks' })).not.toThrow();
  });
});
