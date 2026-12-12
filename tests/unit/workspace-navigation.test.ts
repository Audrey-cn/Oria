import { describe, expect, it } from 'vitest';
import {
  changesTargetForFile,
  isWorkspacePanelView,
  targetForOutcome,
  targetForOutcomeArtifact,
  targetForPatchFile,
  targetForRunThreadItem,
  targetForRunThreadItemTarget,
  workspaceOpenRequestForTarget,
} from '../../src/modules/chat-shell/components/workspaceNavigation';
import type { RunThreadItemView } from '../../src/features/run-activity';

describe('workspace navigation targets', () => {
  it('opens generated files in a dedicated file details tab', () => {
    expect(
      workspaceOpenRequestForTarget({
        view: 'file',
        source: 'task-outcome',
        artifact: { type: 'file', path: '/tmp/final-report.txt' },
      })
    ).toEqual({
      kind: 'file',
      mode: 'ensure',
      title: 'final-report.txt',
      props: { path: '/tmp/final-report.txt' },
      source: 'artifact',
    });
  });

  it('exposes timeline as an explorer target without expanding legacy panel views', () => {
    expect(isWorkspacePanelView('changes')).toBe(true);
    expect(isWorkspacePanelView('preview')).toBe(true);
    expect(isWorkspacePanelView('terminal')).toBe(true);
    expect(isWorkspacePanelView('files')).toBe(true);
    expect(isWorkspacePanelView('timeline')).toBe(false);
    expect(
      workspaceOpenRequestForTarget({
        view: 'timeline',
        source: 'run-row',
        eventId: 'step:tool-1',
      })
    ).toMatchObject({
      kind: 'timeline',
      mode: 'ensure',
      state: { selectedEventKey: 'step:tool-1' },
    });
  });

  it('turns patch files into change targets with file artifacts', () => {
    const target = targetForPatchFile(
      {
        path: 'src/app.tsx',
        kind: 'modified',
        additions: 12,
        deletions: 3,
        status: 'pending',
      },
      ['step-1']
    );

    expect(target.view).toBe('changes');
    expect(target.selectedChangeFile).toBe('src/app.tsx');
    expect(target.stepIds).toEqual(['step-1']);
    expect(target.artifact).toEqual({
      type: 'file',
      path: 'src/app.tsx',
      diffKind: 'modified',
    });
  });

  it('routes command activity to the bottom terminal', () => {
    const item = {
      id: 'thread-item:cmd',
      kind: 'command',
      status: 'complete',
      title: 'Ran command',
      action: 'terminal',
      targets: ['npm run test'],
      defaultExpanded: false,
      emphasis: 'normal',
      stepIds: ['cmd-1'],
    } satisfies RunThreadItemView;

    const target = targetForRunThreadItem(item);

    expect(target.view).toBe('terminal');
    expect(target.placement).toBe('right');
    expect(target.stepIds).toEqual(['cmd-1']);
    expect(target.artifact).toEqual({
      type: 'terminal',
      command: 'npm run test',
    });
  });

  it('routes individual command target chips to the terminal', () => {
    const item = {
      id: 'thread-item:cmd',
      kind: 'command',
      status: 'complete',
      title: 'Ran command',
      action: 'terminal',
      targets: ['npm run build'],
      defaultExpanded: false,
      emphasis: 'normal',
      stepIds: ['cmd-2'],
    } satisfies RunThreadItemView;

    const target = targetForRunThreadItemTarget(item, 'npm run build');

    expect(target.view).toBe('terminal');
    expect(target.placement).toBe('right');
    expect(target.source).toBe('run-target');
    expect(target.artifact).toEqual({
      type: 'terminal',
      command: 'npm run build',
    });
  });

  it('routes preview url target chips to a preview artifact', () => {
    const item = {
      id: 'thread-item:preview',
      kind: 'preview',
      status: 'complete',
      title: 'Checked preview',
      action: 'preview',
      targets: ['http://127.0.0.1:4188/'],
      defaultExpanded: false,
      emphasis: 'normal',
      stepIds: ['preview-1'],
    } satisfies RunThreadItemView;

    const target = targetForRunThreadItemTarget(item, 'http://127.0.0.1:4188/');

    expect(target.view).toBe('preview');
    expect(target.source).toBe('run-target');
    expect(target.previewUrl).toBe('http://127.0.0.1:4188/');
    expect(target.artifact).toEqual({
      type: 'preview',
      url: 'http://127.0.0.1:4188/',
    });
  });

  it('routes individual changed-file target chips to that file in changes', () => {
    const item = {
      id: 'thread-item:patch',
      kind: 'patch',
      status: 'complete',
      title: 'File changes detected',
      action: 'changes',
      targets: ['src/app.tsx'],
      patchFiles: [
        {
          path: 'src/app.tsx',
          kind: 'modified',
          additions: 4,
          deletions: 1,
          status: 'pending',
        },
      ],
      defaultExpanded: false,
      emphasis: 'normal',
      stepIds: ['diff-1'],
    } satisfies RunThreadItemView;

    const target = targetForRunThreadItemTarget(item, 'src/app.tsx');

    expect(target.view).toBe('changes');
    expect(target.source).toBe('run-target');
    expect(target.selectedChangeFile).toBe('src/app.tsx');
    expect(target.artifact).toEqual({
      type: 'file',
      path: 'src/app.tsx',
      diffKind: 'modified',
    });
  });

  it('routes generic run activity to the Timeline workspace tab', () => {
    const item = {
      id: 'thread-item:tool',
      kind: 'tool',
      status: 'complete',
      title: 'Called tool',
      action: undefined,
      defaultExpanded: false,
      emphasis: 'normal',
      stepIds: ['tool-1'],
    } satisfies RunThreadItemView;

    const target = targetForRunThreadItem(item);

    expect(target.view).toBe('timeline');
    expect(target.stepIds).toEqual(['tool-1']);
    expect(target.artifact).toEqual({
      type: 'run-step',
      stepIds: ['tool-1'],
    });
  });

  it('routes outcomes with changed files to the first changed file', () => {
    const target = targetForOutcome({
      id: 'outcome:run-1',
      status: 'complete',
      title: 'Task complete',
      changedFiles: [
        {
          path: 'src/main.ts',
          kind: 'added',
          additions: 4,
          deletions: 0,
          status: 'pending',
        },
      ],
      hasErrors: false,
    });

    expect(target.view).toBe('changes');
    expect(target.source).toBe('task-outcome');
    expect(target.selectedChangeFile).toBe('src/main.ts');
  });

  it('routes outcomes without changed files to their first artifact', () => {
    const target = targetForOutcome({
      id: 'outcome:run-2',
      status: 'complete',
      title: 'Task complete',
      changedFiles: [],
      artifacts: [
        {
          id: 'preview:local',
          type: 'url',
          title: 'Preview',
          value: 'http://127.0.0.1:4188/',
        },
      ],
      hasErrors: false,
    });

    expect(target.view).toBe('preview');
    expect(target.previewUrl).toBe('http://127.0.0.1:4188/');
    expect(target.artifact).toEqual({
      type: 'preview',
      url: 'http://127.0.0.1:4188/',
    });
  });

  it('routes outcome terminal artifacts to the bottom terminal', () => {
    const target = targetForOutcomeArtifact({
      id: 'terminal:build',
      type: 'terminal',
      title: 'Build command',
      value: 'npm run build',
    });

    expect(target.view).toBe('terminal');
    expect(target.placement).toBe('right');
    expect(target.artifact).toEqual({
      type: 'terminal',
      command: 'npm run build',
    });
  });

  it('routes outcomes without artifacts to timeline', () => {
    const target = targetForOutcome({
      id: 'outcome:empty',
      status: 'complete',
      title: 'Task complete',
      changedFiles: [],
      artifacts: [],
      hasErrors: false,
    });

    expect(target.view).toBe('timeline');
    expect(target.source).toBe('task-outcome');
  });

  it('can create a generic changes target without a file', () => {
    expect(changesTargetForFile(undefined, { source: 'folded-activity' })).toEqual({
      view: 'changes',
      source: 'folded-activity',
    });
  });
});
