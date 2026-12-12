import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProgressInspectorContent } from '../../src/widgets/codex-shell/ui/ProgressInspectorContent';
import { SummaryActivityBadge } from '../../src/widgets/codex-shell/ui/SummaryActivityBadge';
import { buildOriaCoreSubagentSummaries } from '../../src/modules/oria-shell/model/oriaCoreSubagentSummaries';
import {
  emptyOriaCoreSubagentActivityProjection,
  projectOriaCoreSubagentActivity,
} from '../../src/modules/oria-shell/model/projectOriaCoreSubagentActivity';
import { focusOriaCoreWorkspaceProcess } from '../../src/modules/oria-shell/model/oriaCoreWorkbenchNavigation';
import {
  loadSubagentSnapshot,
  saveSubagentSnapshot,
} from '../../src/modules/oria-shell/model/oriaCoreSubagentSnapshot';

const digest = {
  tone: 'idle' as const,
  title: 'Idle',
  highlights: [],
  hiddenCount: 0,
  hasActivity: false,
  hasActionRequired: false,
};
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('electronAPI', {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Workbench radar drill-down', () => {
  it('passes the exact interactive or agent process identity, without treating it as a command', async () => {
    const onOpenProcess = vi.fn();
    const onOpenTerminal = vi.fn();
    const onActionClose = vi.fn();
    await act(async () =>
      render(
        <ProgressInspectorContent
          language="en"
          sessionId="s"
          statusDigest={digest}
          workspaceKind="projectless"
          subagents={[]}
          processes={[
            { id: 'terminal-2', name: 'Build output', status: 'running' },
            { id: 'agent:42', name: 'Agent output', status: 'running' },
          ]}
          onOpenProcess={onOpenProcess}
          onOpenTerminal={onOpenTerminal}
          onActionClose={onActionClose}
        />
      )
    );
    fireEvent.click(screen.getByText('Build output'));
    fireEvent.click(screen.getByText('Agent output'));
    expect(onOpenProcess.mock.calls).toEqual([['terminal-2'], ['agent:42']]);
    expect(onOpenTerminal).not.toHaveBeenCalled();
    expect(onActionClose).toHaveBeenCalledTimes(2);
  });

  it('retains tool evidence through completion and exposes it with status, task and result', () => {
    let projection = emptyOriaCoreSubagentActivityProjection();
    const project = (type: string, payload: Record<string, unknown>, receivedAt: number) => {
      projection = projectOriaCoreSubagentActivity(projection, {
        ownerId: 1,
        session_id: 's',
        type,
        payload: { subagent_id: 'worker', ...payload },
        receivedAt,
      });
    };
    project('subagent.start', { text: 'Reviewer', goal: 'Inspect changes' }, 1);
    project('subagent.tool', { tool_name: 'read_file', tool_preview: 'src/main.ts' }, 2);
    project('subagent.complete', { status: 'done', summary: 'Review complete' }, 3);
    const { rerender } = render(
      <ProgressInspectorContent
        language="en"
        sessionId="s"
        statusDigest={digest}
        workspaceKind="projectless"
        subagents={buildOriaCoreSubagentSummaries(projection)}
      />
    );
    fireEvent.click(document.querySelector('[data-status-inspector-section-toggle="agents"]')!);
    fireEvent.click(screen.getByRole('button', { name: 'Inspect changes' }));
    expect(screen.getByRole('heading', { name: 'Task' }).nextElementSibling?.textContent).toBe(
      'Inspect changes'
    );
    expect(screen.getByText('Review complete')).toBeTruthy();
    expect(screen.getByText('read_file')).toBeTruthy();
    expect(screen.getByText('src/main.ts')).toBeTruthy();
    expect(document.querySelector('[data-subagent-detail]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to summary' }));
    expect(document.querySelector('[data-subagent-detail]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Inspect changes' }));
    rerender(
      <ProgressInspectorContent
        language="en"
        sessionId="other"
        statusDigest={digest}
        workspaceKind="projectless"
        subagents={[]}
      />
    );
    expect(document.querySelector('[data-subagent-detail]')).toBeNull();
  });

  it('keeps an attention badge when active count becomes zero and respects reduced motion', () => {
    const { container, rerender } = render(
      <SummaryActivityBadge count={0} language="en" needsAttention />
    );
    const badge = screen.getByRole('status', { name: 'Background activity needs attention' });
    expect(badge.textContent).toBe('!');
    expect(badge.className).toContain('motion-safe:animate-pulse');
    expect(badge.className).toContain('motion-reduce:animate-none');
    rerender(<SummaryActivityBadge count={0} language="en" />);
    expect(container.querySelector('[data-summary-activity-badge]')).toBeNull();
  });

  it('focuses the matching terminal and opens the panel, ignoring closed process identities', () => {
    const ports = {
      interactiveTerminalIds: ['terminal-2'],
      agentProcessIds: ['42'],
      selectInteractiveTerminal: vi.fn(),
      selectTerminal: vi.fn(),
      openTerminal: vi.fn(),
    };
    expect(focusOriaCoreWorkspaceProcess('terminal-2', ports)).toBe(true);
    expect(ports.selectInteractiveTerminal).toHaveBeenCalledWith('terminal-2');
    expect(ports.selectTerminal).toHaveBeenLastCalledWith('terminal-2');
    expect(focusOriaCoreWorkspaceProcess('agent:42', ports)).toBe(true);
    expect(ports.selectTerminal).toHaveBeenLastCalledWith('42');
    expect(ports.openTerminal).toHaveBeenCalledTimes(2);
    expect(focusOriaCoreWorkspaceProcess('closed', ports)).toBe(false);
    expect(ports.openTerminal).toHaveBeenCalledTimes(2);
  });

  it('restores bounded subagent tool evidence after switching sessions', () => {
    const toolCalls = Array.from({ length: 110 }, (_, index) => ({
      name: `tool-${index}`,
      preview: 'x'.repeat(5000),
    }));
    saveSubagentSnapshot('s', {
      open: [{ id: 'worker', displayName: 'Worker', status: 'done', toolCalls }],
      groups: [],
    });
    const restored = loadSubagentSnapshot('s');
    expect(restored?.open[0].toolCalls).toHaveLength(100);
    expect(restored?.open[0].toolCalls?.[0].name).toBe('tool-10');
    expect(restored?.open[0].toolCalls?.[0].preview).toHaveLength(4000);
    expect(buildOriaCoreSubagentSummaries(restored!)[0].toolCalls?.at(-1)?.name).toBe('tool-109');
  });
});
