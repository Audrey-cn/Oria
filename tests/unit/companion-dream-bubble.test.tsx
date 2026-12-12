import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCompanionMissionBridge } from '../../electron/modules/companion-window/mission-bridge';
import type { CompanionMissionSnapshot } from '../../electron/shared/companion';
import { CompanionApp } from '../../src/companion/CompanionApp';

const snapshot: CompanionMissionSnapshot = {
  runningCount: 0,
  pendingApprovalCount: 0,
  deliveredCount: 0,
  items: [],
  chiefBotAppearance: { silhouette: 'saturn', accentColor: '#abcdef', name: 'Oria' },
  dreamBubble: {
    id: 'dream:spark-1',
    text: '刚整理出一条关于「星图」的小灵感 ✨',
    sparkId: 'spark-1',
  },
};

function fakeWindow() {
  const send = vi.fn();
  return {
    send,
    window: { isDestroyed: () => false, webContents: { isDestroyed: () => false, send } },
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('Companion dream bubble', () => {
  it('includes the active dreamBubble in emitted mission snapshots', () => {
    const main = fakeWindow();
    const bridge = createCompanionMissionBridge(
      () => main.window as never,
      () => null
    );
    const base = { ...snapshot, dreamBubble: null };

    bridge.update(base);
    expect(main.send).toHaveBeenLastCalledWith(
      'companion:mission-state',
      expect.not.objectContaining({ dreamBubble: expect.anything() })
    );

    bridge.setDreamBubble(snapshot.dreamBubble);
    expect(bridge.getSnapshot()?.dreamBubble).toEqual(snapshot.dreamBubble);
    expect(main.send).toHaveBeenLastCalledWith(
      'companion:mission-state',
      expect.objectContaining({ dreamBubble: snapshot.dreamBubble })
    );

    // A later renderer mission update must not drop the bubble.
    bridge.update({ ...base, runningCount: 1 });
    expect(bridge.getSnapshot()?.dreamBubble).toEqual(snapshot.dreamBubble);

    bridge.dismissDreamBubbleForToday();
    expect(bridge.getSnapshot()?.dreamBubble).toBeUndefined();
  });

  it('opens a new idea inside the popover without raising the main window', async () => {
    const setExpanded = vi.fn();
    const restoreMain = vi.fn();
    vi.stubGlobal('electronAPI', {
      companion: {
        surface: 'companion',
        getMissionState: async () => snapshot,
        setExpanded,
        restoreMain,
      },
    });
    render(<CompanionApp />);
    fireEvent.click(await screen.findByRole('button', { name: snapshot.dreamBubble!.text }));
    expect(setExpanded).toHaveBeenCalledWith(true, 'idea');
    expect(restoreMain).not.toHaveBeenCalled();
  });

  it('renders the snapshot bubble and mutes it for the day', async () => {
    const restoreMain = vi.fn().mockResolvedValue(undefined);
    const api = {
      surface: 'companion',
      getMissionState: vi.fn().mockResolvedValue(snapshot),
      onMissionState: vi.fn(() => () => {}),
      getLayoutState: vi.fn().mockResolvedValue({
        dock: { edge: 'right', yRatio: 0.7 },
        expanded: false,
        verticalAlign: 'down',
        orbOffsetY: 0,
      }),
      onLayoutState: vi.fn(() => () => {}),
      onTurnStatus: vi.fn(() => () => {}),
      setExpanded: vi.fn().mockResolvedValue(undefined),
      restoreMain,
      setQuietMode: vi.fn().mockResolvedValue(undefined),
      movePosition: vi.fn().mockResolvedValue(undefined),
      snapToEdge: vi.fn().mockResolvedValue(undefined),
      showContextMenu: vi.fn().mockResolvedValue(undefined),
    };
    vi.stubGlobal('electronAPI', { companion: api });

    render(<CompanionApp />);
    const bubble = await screen.findByRole('button', { name: snapshot.dreamBubble!.text });
    expect(bubble).toHaveTextContent(/^新灵感$/);
    expect(screen.queryByText(snapshot.dreamBubble!.text)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '今日不再提醒' }));
    expect(screen.queryByText('新灵感')).toBeNull();
    expect(localStorage.getItem('oria.companion.dreamMutedDay')).toBe(
      new Date().toLocaleDateString('sv-SE')
    );
  });
});
