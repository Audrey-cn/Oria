import { describe, expect, it } from 'vitest';
import type { RunContextItem } from '../../src/entities/run';
import {
  WORKSPACE_PANEL_VIEWS,
  contextItemWorkspaceView,
  normalizeWorkspaceState,
} from '../../src/modules/chat-shell/components/ChatShell.utils';
import { workspaceOpenRequestForTarget } from '../../src/modules/chat-shell/components/workspaceNavigation';
import { contextWorkspaceOpenRequest } from '../../src/modules/chat-shell/components/workspaceNavigation';
import { createWorkspacePanelState } from '../../src/widgets/codex-shell/model/workspace-tab-controller';

type LegacyWorkspaceState = Parameters<typeof normalizeWorkspaceState>[0];

function contextItem(
  partial: Partial<RunContextItem> & Pick<RunContextItem, 'kind'>
): RunContextItem {
  return {
    id: partial.id ?? `ctx-${partial.kind}`,
    kind: partial.kind,
    title: partial.title ?? partial.kind,
    estimatedTokens: partial.estimatedTokens ?? 10,
    source: partial.source,
    target: partial.target,
  };
}

describe('context routing', () => {
  it('keeps legacy view normalization stable while opening Context through the tab controller', () => {
    const legacyContextState = {
      view: 'context',
      openViews: ['context', 'files'],
    } as unknown as LegacyWorkspaceState;

    const normalized = normalizeWorkspaceState(legacyContextState);

    expect(WORKSPACE_PANEL_VIEWS).not.toContain('context');
    expect(normalized).toMatchObject({
      view: 'changes',
      selectedChangeFile: '',
      openViews: ['files'],
    });
    expect(normalized.panelState.tabs).toEqual([]);
    expect(contextWorkspaceOpenRequest()).toMatchObject({
      kind: 'context',
      mode: 'ensure',
      source: 'manual',
    });
  });

  it('derives legacy open views from the authoritative tab state', () => {
    const normalized = normalizeWorkspaceState({
      view: 'files',
      openViews: [],
      panelState: createWorkspacePanelState({
        isOpen: true,
        activeTabId: 'review',
        tabs: [
          {
            id: 'review',
            kind: 'review',
            title: 'Review',
            source: 'manual',
            closable: true,
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'browser:http://localhost:4188',
            kind: 'browser',
            title: 'http://localhost:4188',
            props: { url: 'http://localhost:4188' },
            source: 'artifact',
            closable: true,
            createdAt: 2,
            updatedAt: 2,
          },
        ],
      }),
    });

    expect(normalized.view).toBe('changes');
    expect(normalized.openViews).toEqual(['changes', 'preview']);
  });

  it('converts workspace targets into tab-controller requests', () => {
    expect(
      workspaceOpenRequestForTarget({
        view: 'changes',
        source: 'run-row',
        selectedChangeFile: 'src/App.tsx',
        stepIds: ['step-1'],
      })
    ).toMatchObject({
      kind: 'review',
      mode: 'ensure',
      source: 'run-step',
      state: { selectedPath: 'src/App.tsx', stepIds: ['step-1'] },
    });

    expect(
      workspaceOpenRequestForTarget({
        view: 'preview',
        source: 'task-outcome',
        previewUrl: 'http://localhost:4188',
      })
    ).toMatchObject({
      kind: 'browser',
      mode: 'ensure',
      source: 'artifact',
      props: { url: 'http://localhost:4188' },
    });
  });

  it('routes file and workspace context to Files', () => {
    expect(
      contextItemWorkspaceView(
        contextItem({
          kind: 'active-request',
          target: { type: 'file', relativePath: 'src/App.tsx' },
        })
      )
    ).toBe('files');

    expect(
      contextItemWorkspaceView(
        contextItem({
          kind: 'project-instruction',
          target: { type: 'workspace', rootPath: '/workspace' },
        })
      )
    ).toBe('files');
  });

  it('routes every context item to one Context singleton using the original item id', () => {
    const compactSummary = contextItem({
      id: 'stable-summary',
      kind: 'compact-summary',
      source: 'session:current',
      target: {
        type: 'message-range',
        sessionId: 'session-1',
        rangeStartMessageId: 'message-1',
      },
    });
    const toolDigest = contextItem({
      id: 'stable-tool',
      kind: 'tool-digest',
      target: { type: 'tool', toolDigestId: 'tool-1' },
    });

    expect(contextWorkspaceOpenRequest(compactSummary)).toMatchObject({
      kind: 'context',
      id: 'context',
      state: { selectedItemId: 'stable-summary' },
    });
    expect(contextWorkspaceOpenRequest(toolDigest)).toMatchObject({
      kind: 'context',
      id: 'context',
      state: { selectedItemId: 'stable-tool' },
    });
  });
});
