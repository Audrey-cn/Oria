import type { DetailPanelView, DiffSummaryFile, RunContextItem } from '../../../entities/run';
import type {
  RunOutcomeArtifactView,
  RunOutcomeView,
  RunPatchFileView,
  RunThreadItemView,
} from '../../../features/run-activity';
import type { TimelineArtifact } from '../../../features/run-activity';
import type { WorkspaceOpenRequest, WorkspaceTabSource } from '../../../widgets/codex-shell';
import { getArtifactRecord } from '../../../stores/useArtifactRegistry';

export type WorkspaceTargetView =
  DetailPanelView | 'file' | 'progress' | 'context' | 'timeline' | 'artifact';
export type WorkspaceTargetPlacement = 'right' | 'bottom';

export type WorkspaceTargetSource =
  | 'run-row'
  | 'run-block'
  | 'run-target'
  | 'patch-file'
  | 'task-outcome'
  | 'folded-activity'
  | 'manual';

export type WorkspaceArtifactRef =
  | {
      type: 'file';
      path: string;
      diffKind?: DiffSummaryFile['kind'];
      line?: number;
      hunkIndex?: number;
    }
  | {
      type: 'preview';
      url?: string;
    }
  | {
      type: 'terminal';
      sessionId?: string;
      command?: string;
    }
  | {
      type: 'run-step';
      stepIds: string[];
    }
  | {
      type: 'artifact';
      artifactId: string;
    };

export interface WorkspaceTarget {
  view: WorkspaceTargetView;
  placement?: WorkspaceTargetPlacement;
  source?: WorkspaceTargetSource;
  selectedChangeFile?: string;
  /** Jump straight to this hunk in the Changes tab (docs/49 G5). */
  hunkIndex?: number;
  /** Jump to the hunk containing this (new-side) line. */
  line?: number;
  stepIds?: string[];
  eventId?: string;
  previewUrl?: string;
  keepContextFocus?: boolean;
  artifact?: WorkspaceArtifactRef;
}

export function isWorkspacePanelView(view: string): view is DetailPanelView {
  return view === 'changes' || view === 'preview' || view === 'terminal' || view === 'files';
}

export function resolveWorkspaceTargetPlacement(placement?: WorkspaceTargetPlacement): 'right' {
  void placement;
  return 'right';
}

function workspaceTabSourceForTarget(source?: WorkspaceTargetSource): WorkspaceTabSource {
  if (!source || source === 'manual') return 'manual';
  if (source === 'task-outcome') return 'artifact';
  if (source === 'folded-activity') return 'live-signal';
  return 'run-step';
}

export function workspaceOpenRequestForTarget(
  target: WorkspaceTarget
): WorkspaceOpenRequest | null {
  const source = workspaceTabSourceForTarget(target.source);
  if (target.view === 'progress') return null;
  if (target.view === 'context') {
    return {
      id: 'context',
      kind: 'context',
      mode: 'ensure',
      title: 'Context',
      state: {
        ...(target.eventId ? { selectedItemId: target.eventId } : {}),
        focusRequest: Date.now(),
      },
      source,
    };
  }
  if (target.view === 'timeline') {
    return {
      id: 'timeline',
      kind: 'timeline',
      mode: 'ensure',
      title: 'Timeline',
      state: {
        ...(target.eventId ? { selectedEventKey: target.eventId } : {}),
        focusRequest: Date.now(),
      },
      source,
    };
  }
  if (target.view === 'changes') {
    const line =
      target.line ?? (target.artifact?.type === 'file' ? target.artifact.line : undefined);
    const hunkIndex =
      target.hunkIndex ??
      (target.artifact?.type === 'file' ? target.artifact.hunkIndex : undefined);
    return {
      kind: 'review',
      mode: 'ensure',
      title: 'Review',
      state: {
        scope: target.stepIds?.length ? 'run-step' : 'last-turn',
        selectedPath: target.selectedChangeFile ?? '',
        stepIds: target.stepIds ?? [],
        // Scroll-to-hunk anchor; navNonce re-triggers the scroll even when
        // the same anchor is requested twice (docs/49 G5).
        ...(line !== undefined ? { line } : {}),
        ...(hunkIndex !== undefined ? { hunkIndex } : {}),
        ...(line !== undefined || hunkIndex !== undefined ? { navNonce: Date.now() } : {}),
      },
      source,
      live: source === 'live-signal',
    };
  }
  if (target.view === 'file' && target.artifact?.type === 'file') {
    const path = target.artifact.path;
    const title = path.replaceAll('\\', '/').split('/').filter(Boolean).at(-1) || path;
    return {
      kind: 'file',
      mode: 'ensure',
      title,
      props: { path },
      source,
    };
  }
  if (target.view === 'artifact') {
    const artifactId = target.artifact?.type === 'artifact' ? target.artifact.artifactId : '';
    const record = artifactId ? getArtifactRecord(artifactId) : null;
    return {
      id: artifactId ? `artifact:${artifactId}` : undefined,
      kind: 'artifact',
      mode: 'ensure',
      title: record?.title || 'Artifact',
      props: artifactId ? { artifactId } : {},
      source,
    };
  }
  if (target.view === 'preview') {
    const url =
      target.previewUrl ?? (target.artifact?.type === 'preview' ? target.artifact.url : undefined);
    return {
      id: url ? undefined : 'browser',
      kind: 'browser',
      mode: 'ensure',
      title: url ?? 'Web',
      props: url ? { url } : {},
      source,
    };
  }
  if (target.view === 'terminal') {
    const sessionId = target.artifact?.type === 'terminal' ? target.artifact.sessionId : undefined;
    return {
      id: sessionId ? undefined : 'terminal',
      kind: 'terminal',
      mode: 'ensure',
      title: 'Terminal',
      props: sessionId ? { sessionId } : {},
      source,
    };
  }
  return {
    kind: 'files',
    mode: 'ensure',
    title: 'Files',
    source,
  };
}

export function contextWorkspaceOpenRequest(
  item?: Pick<RunContextItem, 'id'>
): WorkspaceOpenRequest {
  return {
    id: 'context',
    kind: 'context',
    mode: 'ensure',
    title: 'Context',
    state: {
      ...(item ? { selectedItemId: item.id } : {}),
      focusRequest: Date.now(),
    },
    source: item ? 'run-step' : 'manual',
  };
}

export function timelineWorkspaceTargetForArtifact(
  artifact: TimelineArtifact
): WorkspaceTarget | undefined {
  if (artifact.kind === 'file') {
    return {
      view: 'file',
      source: 'run-target',
      artifact: { type: 'file', path: artifact.value },
    };
  }
  if (artifact.kind === 'review') {
    return changesTargetForFile(artifact.value, {
      source: 'run-target',
      line: artifact.line,
      hunkIndex: artifact.hunkIndex,
    });
  }
  if (artifact.kind === 'preview') {
    return {
      view: 'preview',
      source: 'run-target',
      previewUrl: artifact.value,
      artifact: { type: 'preview', url: artifact.value },
    };
  }
  if (artifact.kind === 'terminal') {
    return {
      view: 'terminal',
      source: 'run-target',
      artifact: { type: 'terminal', command: artifact.value },
    };
  }
  return undefined;
}

export function changesTargetForFile(
  filePath?: string,
  options: {
    source?: WorkspaceTargetSource;
    stepIds?: string[];
    diffKind?: DiffSummaryFile['kind'];
    line?: number;
    hunkIndex?: number;
  } = {}
): WorkspaceTarget {
  const target: WorkspaceTarget = {
    view: 'changes',
    source: options.source ?? 'manual',
  };
  if (filePath) {
    const artifact: Extract<WorkspaceArtifactRef, { type: 'file' }> = {
      type: 'file',
      path: filePath,
    };
    if (options.diffKind !== undefined) artifact.diffKind = options.diffKind;
    if (options.line !== undefined) {
      artifact.line = options.line;
      target.line = options.line;
    }
    if (options.hunkIndex !== undefined) {
      artifact.hunkIndex = options.hunkIndex;
      target.hunkIndex = options.hunkIndex;
    }
    target.selectedChangeFile = filePath;
    target.artifact = artifact;
  }
  if (options.stepIds?.length) target.stepIds = options.stepIds;
  return target;
}

export function targetForPatchFile(
  file: Pick<RunPatchFileView, 'path' | 'kind'>,
  stepIds: string[] = []
): WorkspaceTarget {
  return changesTargetForFile(file.path, {
    source: 'patch-file',
    stepIds,
    diffKind: file.kind,
  });
}

export function targetForRunThreadItem(item: RunThreadItemView): WorkspaceTarget {
  const firstPatchFile = item.patchFiles?.[0];

  if (item.action === 'changes') {
    const targetOptions: {
      source: 'run-row';
      stepIds: string[];
      diffKind?: DiffSummaryFile['kind'];
    } = {
      source: 'run-row',
      stepIds: item.stepIds,
    };
    if (firstPatchFile?.kind) targetOptions.diffKind = firstPatchFile.kind;
    return changesTargetForFile(firstPatchFile?.path, targetOptions);
  }

  if (item.action === 'terminal') {
    const artifact: Extract<WorkspaceArtifactRef, { type: 'terminal' }> = {
      type: 'terminal',
    };
    if (item.targets?.[0]) artifact.command = item.targets[0];
    return {
      view: 'terminal',
      placement: 'right',
      source: 'run-row',
      stepIds: item.stepIds,
      artifact,
    };
  }

  if (item.action === 'preview') {
    const previewUrl = item.targets?.find((target) => /^https?:\/\//.test(target));
    const artifact: Extract<WorkspaceArtifactRef, { type: 'preview' }> = {
      type: 'preview',
    };
    if (previewUrl) artifact.url = previewUrl;
    const target: WorkspaceTarget = {
      view: 'preview',
      source: 'run-row',
      stepIds: item.stepIds,
      artifact,
    };
    if (previewUrl) target.previewUrl = previewUrl;
    return {
      ...target,
    };
  }

  return {
    view: 'timeline',
    source: 'run-row',
    stepIds: item.stepIds,
    artifact: {
      type: 'run-step',
      stepIds: item.stepIds,
    },
  };
}

export function targetForRunThreadItemTarget(
  item: RunThreadItemView,
  targetText: string
): WorkspaceTarget {
  const trimmedTarget = targetText.trim();
  const matchingPatchFile = item.patchFiles?.find((file) => file.path === trimmedTarget);

  if (matchingPatchFile) {
    return changesTargetForFile(matchingPatchFile.path, {
      source: 'run-target',
      stepIds: item.stepIds,
      diffKind: matchingPatchFile.kind,
    });
  }

  if (/^https?:\/\//i.test(trimmedTarget)) {
    return {
      view: 'preview',
      source: 'run-target',
      stepIds: item.stepIds,
      previewUrl: trimmedTarget,
      artifact: {
        type: 'preview',
        url: trimmedTarget,
      },
    };
  }

  if (item.action === 'terminal' || item.kind === 'command') {
    return {
      view: 'terminal',
      placement: 'right',
      source: 'run-target',
      stepIds: item.stepIds,
      artifact: {
        type: 'terminal',
        command: trimmedTarget,
      },
    };
  }

  if (item.action === 'changes' || item.kind === 'edit' || item.kind === 'patch') {
    return changesTargetForFile(trimmedTarget, {
      source: 'run-target',
      stepIds: item.stepIds,
    });
  }

  return targetForRunThreadItem(item);
}

export function targetForOutcome(outcome: RunOutcomeView): WorkspaceTarget {
  const firstFile = outcome.changedFiles[0];
  if (firstFile) {
    return changesTargetForFile(firstFile.path, {
      source: 'task-outcome',
      diffKind: firstFile.kind,
    });
  }
  const firstArtifact = outcome.artifacts?.[0];
  if (firstArtifact) return targetForOutcomeArtifact(firstArtifact);
  return {
    view: 'timeline',
    source: 'task-outcome',
  };
}

export function targetForOutcomeArtifact(artifact: RunOutcomeArtifactView): WorkspaceTarget {
  if (artifact.type === 'file') {
    return {
      view: 'file',
      source: 'task-outcome',
      artifact: { type: 'file', path: artifact.value },
    };
  }

  if (artifact.type === 'changes') {
    return changesTargetForFile(undefined, {
      source: 'task-outcome',
    });
  }

  if (artifact.type === 'url' || artifact.type === 'preview') {
    return {
      view: 'preview',
      source: 'task-outcome',
      previewUrl: artifact.value,
      artifact: {
        type: 'preview',
        url: artifact.value,
      },
    };
  }

  if (artifact.type === 'terminal') {
    return {
      view: 'terminal',
      placement: 'right',
      source: 'task-outcome',
      artifact: {
        type: 'terminal',
        command: artifact.value,
      },
    };
  }

  return {
    view: 'progress',
    source: 'task-outcome',
  };
}
