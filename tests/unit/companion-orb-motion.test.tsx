import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CompanionLayoutState,
  CompanionMissionSnapshot,
} from '../../electron/shared/companion';
import { CompanionOrbStage } from '../../src/companion/CompanionOrbStage';
import { objectCompanions } from '../../src/shared/constants/objectCompanions';
import { setReducedMotionPreference } from '../../src/shared/motion/useReducedMotion';

const props = {
  expanded: false,
  onToggle: vi.fn(),
  onMove: vi.fn(),
  onSnap: vi.fn(),
  onRestore: vi.fn(),
  onMenu: vi.fn(),
  onHoverChange: vi.fn(),
  onOpenDreamBubble: vi.fn(),
};
const idle: CompanionMissionSnapshot = {
  pendingApprovalCount: 0,
  runningCount: 0,
  deliveredCount: 0,
  items: [],
  chiefBotAppearance: { name: 'Oria', silhouette: 'paper-boat', accentColor: '#888' },
};
const idea = { id: 'idea', sparkId: 'spark', text: '把周报里的风险按紧急程度排个序' };
const completed = (id: string): CompanionMissionSnapshot => ({
  ...idle,
  deliveredCount: 1,
  items: [{ id, title: '一项已经结束的任务', status: 'delivered' }],
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('desktop orb motion', () => {
  it('keeps the nine original portraits and their working gestures, including an active turn without a task', () => {
    const { container, rerender } = render(<CompanionOrbStage {...props} snapshot={idle} />);
    const stage = container.querySelector('.companion-stage');
    expect(stage).toHaveAttribute('data-motion', 'idle');
    expect(container.querySelector('.companion-plinth')).toBeInTheDocument();
    for (const { id } of objectCompanions) {
      rerender(
        <CompanionOrbStage
          {...props}
          snapshot={{ ...idle, chiefBotAppearance: { ...idle.chiefBotAppearance, silhouette: id } }}
          fallbackTurnState={{ status: 'thinking' }}
        />
      );
      const portrait = container.querySelector('[data-object-companion]');
      expect(portrait).toHaveAttribute('data-object-companion', id);
      expect(portrait).toHaveAttribute('data-pose', 'act');
      expect(portrait?.querySelector('svg .gaze')).toBeInTheDocument();
      expect(stage).toHaveAttribute('data-motion', 'running');
      expect(screen.getByText('执行中')).toBeInTheDocument();
    }
  });

  it('prioritizes approval, then work, then completion, then a short idea label', () => {
    vi.useFakeTimers();
    const snapshot = {
      ...completed('1'),
      pendingApprovalCount: 2,
      runningCount: 1,
      items: [
        { id: '2', title: '不要在浮球中显示这段很长的任务标题', status: 'running' as const },
        ...completed('1').items,
      ],
    };
    const draw = (next: CompanionMissionSnapshot) => (
      <CompanionOrbStage {...props} snapshot={next} dreamBubble={idea} />
    );
    const { container, rerender } = render(draw(snapshot));
    const stage = container.querySelector('.companion-stage');
    expect(stage).toHaveAttribute('data-motion', 'approval');
    expect(stage).toHaveTextContent(/^等待审批$/);
    fireEvent.click(screen.getByText('等待审批'));
    expect(props.onToggle).toHaveBeenCalledOnce();
    rerender(draw({ ...snapshot, pendingApprovalCount: 0 }));
    expect(stage).toHaveTextContent(/^执行中$/);
    rerender(draw(completed('2')));
    expect(stage).toHaveTextContent(/^已完成$/);
    expect(stage).toHaveAttribute('data-motion', 'delivered');
    act(() => vi.advanceTimersByTime(900));
    expect(stage).toHaveAttribute('data-motion', 'idle');
    expect(stage).toHaveTextContent(/^已完成$/);
    rerender(draw(completed('2')));
    act(() => vi.advanceTimersByTime(5100));
    expect(stage).toHaveTextContent(/^新灵感$/);
    expect(screen.getByRole('button', { name: idea.text })).toHaveTextContent('新灵感');
    fireEvent.click(screen.getByText('新灵感'));
    expect(props.onOpenDreamBubble).toHaveBeenCalledWith('spark');
    expect(props.onRestore).not.toHaveBeenCalled();
    expect(screen.queryByText('新灵感')).toBeNull();
    rerender(draw(completed('3')));
    expect(stage).toHaveAttribute('data-motion', 'delivered');
  });

  it('does not reset the nine-second reminder on equivalent mission updates', () => {
    vi.useFakeTimers();
    const { rerender } = render(
      <CompanionOrbStage {...props} snapshot={idle} dreamBubble={idea} />
    );
    act(() => vi.advanceTimersByTime(8000));
    rerender(<CompanionOrbStage {...props} snapshot={{ ...idle }} dreamBubble={{ ...idea }} />);
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByText('新灵感')).toBeNull();
  });

  it('stops gaze and motion in quiet or reduced motion mode, retaining status only for the latter', () => {
    const off = vi.fn();
    let gaze!: (point: { tx: number; ty: number }) => void;
    vi.stubGlobal('electronAPI', {
      companion: {
        surface: 'companion',
        onCursorGaze: (onGaze: typeof gaze) => {
          gaze = onGaze;
          return off;
        },
      },
    });
    const snapshot = { ...idle, runningCount: 1 };
    const { container, rerender } = render(<CompanionOrbStage {...props} snapshot={snapshot} />);
    const stage = container.querySelector('.companion-stage');
    const portrait = container.querySelector<HTMLElement>('[data-object-companion]')!;
    act(() => gaze({ tx: 1, ty: -1 }));
    expect(portrait.style.getPropertyValue('--object-gaze')).toContain('5px');
    rerender(<CompanionOrbStage {...props} snapshot={snapshot} quietMode dreamBubble={idea} />);
    expect(off).toHaveBeenCalledOnce();
    expect(stage).toHaveAttribute('data-motion', 'still');
    expect(stage?.textContent).toBe('');
    expect(portrait.style.getPropertyValue('--object-gaze')).toBe('');
    expect(portrait).toHaveAttribute('data-animated', 'false');
    act(() => setReducedMotionPreference(true));
    rerender(<CompanionOrbStage {...props} snapshot={snapshot} />);
    expect(stage).toHaveAttribute('data-motion', 'still');
    expect(portrait).toHaveAttribute('data-interactive', 'false');
    expect(stage).toHaveTextContent(/^执行中$/);
  });

  it('reveals a whole label on stage hover, ignores stale layout and holds while crossing to the label', async () => {
    let layout!: (state: CompanionLayoutState) => void;
    let resolve!: (state: CompanionLayoutState) => void;
    const pending = new Promise<CompanionLayoutState>((done) => {
      resolve = done;
    });
    vi.stubGlobal('electronAPI', {
      companion: {
        surface: 'companion',
        onLayoutState: (change: typeof layout) => {
          layout = change;
        },
        getLayoutState: () => pending,
      },
    });
    const { container } = render(
      <CompanionOrbStage {...props} snapshot={idle} dreamBubble={idea} />
    );
    const stage = container.querySelector('.companion-stage')!;
    const state: CompanionLayoutState = {
      dock: { edge: 'left', halfHidden: true, yRatio: 0.5 },
      expanded: false,
      verticalAlign: 'up',
      orbOffsetY: 0,
    };
    act(() => layout(state));
    await act(async () => resolve({ ...state, dock: { ...state.dock, halfHidden: false } }));
    expect(stage).toHaveAttribute('data-peek-edge', 'right');
    expect(screen.queryByText('新灵感')).toBeNull();
    fireEvent.pointerOver(stage);
    const label = screen.getByText('新灵感');
    fireEvent.pointerOut(screen.getByRole('button', { name: 'Oria' }), { relatedTarget: label });
    expect(props.onHoverChange.mock.calls).toEqual([[true]]);
    fireEvent.pointerOut(label);
    expect(props.onHoverChange.mock.calls).toEqual([[true], [false]]);
    expect(screen.queryByText('新灵感')).toBeNull();
  });
});
