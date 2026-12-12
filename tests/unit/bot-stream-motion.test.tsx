import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as motion from '../../src/modules/bot-shell/model/botMotion';
import * as live from '../../src/modules/bot-shell/components/BotLiveStatusStrip';
import type { BotGroupState } from '../../src/modules/bot-shell/model/groupTypes';
import type { BotHostEvent } from '../../src/modules/bot-shell/model/types';

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, 'electronAPI');
  vi.useRealTimers();
});

// Optional calls make the pre-implementation RED an observable wrong result.
const streamState = (...args: Parameters<typeof motion.botStreamMotionState>) =>
  motion.botStreamMotionState?.(...args) ?? args[0];

describe('current Bot stream motion', () => {
  it.each([
    ['browser_preview', 'previewing'],
    ['mcp__browser__take_screenshot', 'previewing'],
    ['read_file', 'inspecting'],
    ['browser_snapshot', 'inspecting'],
    ['web_search', 'searching'],
    ['mcp__tools__grep', 'searching'],
    ['delegate_task', 'handoff'],
    ['message_agent', 'handoff'],
    ['terminal', 'executing'],
  ] as const)('refines a current %s call to %s', (tool, expected) => {
    expect(streamState('executing', tool)).toBe(expected);
  });

  it('retains blocking priorities and ignores names when the turn is no longer active', () => {
    for (const base of ['error', 'awaiting-approval', 'overnight', 'idle', 'delivered'] as const)
      expect(streamState(base, 'web_search', 'Research')).toBe(base);
    expect(streamState('thinking', 'web_search')).toBe('searching');
    expect(streamState('collaborating', null, 'Research')).toBe('handoff');
    expect(streamState('thinking')).toBe('thinking');
  });

  it('selects only an active group tool, ignoring queued and completed activity', () => {
    const state = {
      driver_status: {
        member_activity: [
          { member_id: 'done', status: 'completed', tool: 'browser_preview' },
          { member_id: 'queued', status: 'queued', tool: 'read_file' },
          { member_id: 'live', status: 'running', tool: 'web_search' },
        ],
      },
    } as BotGroupState;
    expect(motion.botGroupActiveToolName?.(state)).toBe('web_search');
  });

  it('selects a live delegation target and skips recovered receipts', () => {
    expect(
      motion.botActiveHandoffTarget?.([
        { id: 'done', sessionId: 's', target: 'Old', status: 'recovered', summary: '' },
        { id: 'live', sessionId: 's', target: 'Research', status: 'running', summary: '' },
      ])
    ).toBe('Research');
    expect(
      motion.botActiveHandoffTarget?.([
        { id: 'done', sessionId: 's', target: 'Old', status: 'recovered', summary: '' },
      ])
    ).toBeNull();
  });
});

describe('browser and computer-use tool name space', () => {
  // Every browser_*/computer_use_* name the classifier's own rules claim, plus the
  // host families the fallback covers. Left out as unsettled: `browser_get_text` and
  // `browser_list` (no rule claims `get_text` or `list`) and `browser_open_file`
  // (both the previewing `browser_open` and the inspecting `open_file` claim it).
  const toolNameMotion = [
    ['browser_preview', 'previewing'],
    ['browser_navigate', 'previewing'],
    ['browser_open', 'previewing'],
    ['browser_screenshot', 'previewing'],
    ['browser__take_screenshot', 'previewing'],
    ['mcp__browser__take_screenshot', 'previewing'],
    ['computer_use_screenshot', 'previewing'],
    ['computer_use_desktop_screenshot', 'previewing'],
    ['web_view', 'previewing'],
    ['browser_click', 'previewing'],
    ['browser_type', 'previewing'],
    ['browser_scroll', 'previewing'],
    ['browser_hover', 'previewing'],
    ['browser_fill', 'previewing'],
    ['browser_press_key', 'previewing'],
    ['browser_select_option', 'previewing'],
    ['browser_set_viewport', 'previewing'],
    ['browser_set_input_files', 'previewing'],
    ['browser_pointer', 'previewing'],
    ['browser_dialog', 'previewing'],
    ['browser_visibility', 'previewing'],
    ['browser_evaluate', 'previewing'],
    ['browser_exec', 'previewing'],
    ['browser_state', 'previewing'],
    ['browser_prepare', 'previewing'],
    ['browser_finalize', 'previewing'],
    ['browser_download', 'previewing'],
    ['browser_download_url', 'previewing'],
    ['browser_mock', 'previewing'],
    ['browser_use', 'previewing'],
    ['browser_list_page_assets', 'previewing'],
    ['cua_click', 'previewing'],
    ['cua_get_window_state', 'previewing'],
    ['cua_move_cursor', 'previewing'],
    ['cua_kill_app', 'previewing'],
    ['cua_health_report', 'previewing'],
    ['browser_search', 'searching'],
    ['browser_find', 'searching'],
    ['browser_query', 'searching'],
    ['browser_fetch', 'searching'],
    ['browser_grep', 'searching'],
    ['browser_glob', 'searching'],
    ['browser_list_files', 'searching'],
    ['playwright_search', 'searching'],
    ['web_search', 'searching'],
    ['search_web', 'searching'],
    ['mcp__tools__grep', 'searching'],
    ['browser_read', 'inspecting'],
    ['browser_snapshot', 'inspecting'],
    ['browser_dom_snapshot', 'inspecting'],
    ['browser_inspect', 'inspecting'],
    ['browser_view', 'inspecting'],
    ['browser_diff', 'inspecting'],
    ['browser_git_diff', 'inspecting'],
    ['browser_git_status', 'inspecting'],
    ['computer_use_read_screen', 'inspecting'],
    ['playwright_snapshot', 'inspecting'],
    ['read_file', 'inspecting'],
    ['open_file', 'inspecting'],
    ['git_diff', 'inspecting'],
    ['git_status', 'inspecting'],
    ['computer_use_click', 'executing'],
    ['computer_use_type', 'executing'],
    ['computer_use_scroll', 'executing'],
    ['terminal', 'executing'],
    ['delegate_task', 'handoff'],
    ['message_agent', 'handoff'],
    ['spawn_agent', 'handoff'],
    ['task_start', 'handoff'],
  ] as const;

  it.each(toolNameMotion)('classifies a current %s call as %s', (tool, expected) => {
    expect(streamState('executing', tool)).toBe(expected);
    expect(streamState('thinking', tool)).toBe(expected);
    expect(streamState('collaborating', tool)).toBe(expected);
  });

  it.each(toolNameMotion)('ignores the %s name once the turn is idle', (tool) => {
    expect(streamState('idle', tool)).toBe('idle');
  });
});

describe('rich live strip', () => {
  it.each([
    ['en', 'Running web_search…'],
    ['zh', '正在调用 web_search…'],
  ] as const)('shows the actual current tool in %s', (language, text) => {
    render(
      <live.BotLiveStatusStrip
        motionState="executing"
        language={language}
        activeToolName="web_search"
      />
    );
    expect(screen.getByText(new RegExp(text))).toBeTruthy();
  });

  it.each([
    ['en', 'Handing off to Research…'],
    ['zh', '正在交接给 Research…'],
  ] as const)('shows a delegation target and tool mascot in %s', (language, text) => {
    const { container } = render(
      <live.BotLiveStatusStrip motionState="handoff" language={language} handoffTarget="Research" />
    );
    expect(screen.getByText(new RegExp(text))).toBeTruthy();
    expect(
      container.querySelector('[data-oria-mascot]')?.getAttribute('data-oria-mascot-state')
    ).toBe('tool');
  });

  it('renders all extended states and retains the generic fallback and idle collapse', () => {
    const { container, rerender } = render(
      <live.BotLiveStatusStrip motionState="executing" language="en" />
    );
    expect(screen.getByText(/Running tools/)).toBeTruthy();
    for (const state of ['previewing', 'inspecting', 'searching', 'handoff'] as const) {
      rerender(<live.BotLiveStatusStrip motionState={state} language="en" />);
      expect(container.querySelector('[data-bot-live-status]')?.textContent?.trim()).toMatch(
        /\S.* · 0s/
      );
    }
    rerender(<live.BotLiveStatusStrip motionState="idle" language="en" />);
    expect(container.innerHTML).toBe('');
  });
});

describe('current session tool event tracking', () => {
  function harness() {
    const listeners = new Set<(event: BotHostEvent) => void>();
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        oriaCore: {
          onEvent: (listener: (event: BotHostEvent) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        },
      },
    });
    function Current({
      sessionId = 's',
      ids = ['a', 'b'],
      running = true,
    }: {
      sessionId?: string;
      ids?: string[];
      running?: boolean;
    }) {
      const name = live.useBotActiveToolName?.(sessionId, ids, running) ?? null;
      return <output>{name ?? 'none'}</output>;
    }
    const view = render(<Current />);
    const emit = (type: string, payload: Record<string, unknown> = {}, sessionId = 's') =>
      act(() => {
        listeners.forEach((listener) =>
          listener({ type, payload, session_id: sessionId, ownerId: 1, receivedAt: Date.now() })
        );
      });
    return { ...view, emit, Current, listeners };
  }

  it('keeps the remaining concurrent tool name and ignores unrelated or delayed progress', () => {
    const { emit } = harness();
    emit('tool.start', { tool_id: 'x', name: 'wrong' }, 'other');
    expect(screen.getByText('none')).toBeTruthy();
    emit('tool.start', { tool_id: 'a', name: 'read_file' });
    expect(screen.getByText('read_file')).toBeTruthy();
    emit('tool.start', { tool_id: 'b', tool_name: 'web_search' });
    expect(screen.getByText('web_search')).toBeTruthy();
    emit('tool.complete', { tool_id: 'b' });
    expect(screen.getByText('read_file')).toBeTruthy();
    emit('tool.complete', { tool_id: 'a' });
    emit('tool.progress', { tool_id: 'a', name: 'read_file' });
    expect(screen.getByText('none')).toBeTruthy();
  });

  it.each([
    'message.start',
    'message.complete',
    'turn.completed',
    'turn.error',
    'host.runtime-exit',
  ])('clears names on %s', (boundary) => {
    const { emit } = harness();
    emit('tool.start', { tool_id: 'a', name: 'read_file' });
    expect(screen.getByText('read_file')).toBeTruthy();
    emit(boundary);
    expect(screen.getByText('none')).toBeTruthy();
  });

  it('filters inactive IDs, stops immediately, and clears across session switches', () => {
    const { emit, rerender, Current } = harness();
    emit('tool.start', { tool_id: 'a', name: 'read_file' });
    rerender(<Current ids={[]} />);
    expect(screen.getByText('none')).toBeTruthy();
    rerender(<Current running={false} />);
    expect(screen.getByText('none')).toBeTruthy();
    rerender(<Current sessionId="other" />);
    expect(screen.getByText('none')).toBeTruthy();
    emit('tool.start', { tool_id: 'a', name: 'web_search' }, 'other');
    expect(screen.getByText('web_search')).toBeTruthy();
  });

  it('does not revive an old name when a stopped turn reuses the same tool ID', () => {
    const { emit, rerender, Current } = harness();
    emit('tool.start', { tool_id: 'a', name: 'read_file' });
    rerender(<Current running={false} />);
    rerender(<Current />);
    expect(screen.getByText('none')).toBeTruthy();
  });

  it('forgets names removed from the current live ID set', () => {
    const { emit, rerender, Current } = harness();
    emit('tool.start', { tool_id: 'a', name: 'read_file' });
    rerender(<Current ids={[]} />);
    rerender(<Current />);
    expect(screen.getByText('none')).toBeTruthy();
  });

  it('restores a still-running tool when returning from another session', () => {
    const { emit, rerender, Current } = harness();
    emit('tool.start', { tool_id: 'a', name: 'read_file' });
    rerender(<Current sessionId="other" ids={[]} running={false} />);
    expect(screen.getByText('none')).toBeTruthy();
    rerender(<Current />);
    expect(screen.getByText('read_file')).toBeTruthy();
  });

  it('tracks starts and completions in a background session', () => {
    const { emit, rerender, Current } = harness();
    rerender(<Current sessionId="other" ids={[]} running={false} />);
    emit('tool.start', { tool_id: 'a', name: 'read_file' });
    emit('tool.start', { tool_id: 'b', name: 'web_search' });
    emit('tool.complete', { tool_id: 'b' });
    rerender(<Current />);
    expect(screen.getByText('read_file')).toBeTruthy();
    emit('tool.complete', { tool_id: 'a' });
  });

  it('retains a live tool across unmount and remount and releases the idle listener', () => {
    const { emit, unmount, Current, listeners } = harness();
    emit('tool.start', { tool_id: 'a', name: 'read_file' });
    unmount();
    expect(listeners.size).toBe(1);
    const next = render(<Current />);
    expect(screen.getByText('read_file')).toBeTruthy();
    emit('tool.complete', { tool_id: 'a' });
    next.unmount();
    expect(listeners.size).toBe(0);
  });

  it.each(['tool.complete', 'message.complete', 'turn.completed', 'host.runtime-exit'])(
    'forgets a tool on %s while unmounted',
    (boundary) => {
      const { emit, unmount, Current, listeners } = harness();
      emit('tool.start', { tool_id: 'a', name: 'read_file' });
      unmount();
      expect(listeners.size).toBe(1);
      emit(boundary, { tool_id: 'a' });
      expect(listeners.size).toBe(0);
      render(<Current />);
      expect(screen.getByText('none')).toBeTruthy();
    }
  );

  it('ignores tool payloads owned by a different session than the envelope', () => {
    const { emit } = harness();
    emit('tool.start', { tool_id: 'a', name: 'wrong', session_id: 'child' });
    expect(screen.getByText('none')).toBeTruthy();
    emit('tool.start', { tool_id: 'a', name: 'wrong', sessionId: 'child' });
    expect(screen.getByText('none')).toBeTruthy();
  });

  it('works without an available bridge', () => {
    function Current() {
      return <output>{live.useBotActiveToolName?.('s', ['a'], true) ?? 'none'}</output>;
    }
    render(<Current />);
    expect(screen.getByText('none')).toBeTruthy();
  });

  it('keeps the optional name observer from crashing when the bridge rejects subscription', () => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        oriaCore: {
          onEvent: () => {
            throw new Error('Observer disconnected');
          },
        },
      },
    });
    function Current() {
      return <output>{live.useBotActiveToolName('s', ['a'], true) ?? 'none'}</output>;
    }
    expect(() => render(<Current />)).not.toThrow();
    expect(screen.getByText('none')).toBeTruthy();
  });
});
