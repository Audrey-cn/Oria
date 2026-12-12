import { useRef, useState } from 'react';
import { ContextMenu } from '../../../shared/ui/ContextMenu';
import { fileExtensionOf, previewKindForPath } from '../../../shared/lib/artifactPreviewKind';
import { openWithDefaultApp } from '../../../shared/ui/ArtifactQuickLook';
import { FileTypeIcon } from '../../../shared/ui/FileTypeIcon';
import {
  artifactPathIdentity,
  resolveArtifactPath,
  isDeliverableArtifactPath,
} from '../../../shared/lib/localArtifacts';
import { Copy, ExternalLink, Globe, MoreHorizontal, Terminal } from 'lucide-react';
import { TurnDiffSummaryCard } from './TurnDiffSummaryCard';
import type { DiffSummary, DiffSummaryFile } from '../../../entities/run';
import type { ProjectItem } from '../../../entities/session';
import type { OutcomeArtifact, TurnOutcome } from '../../../entities/run';
import { extractLegacyOutcomeArtifacts } from '../../../entities/run';
import type { WorkspaceTarget } from './workspaceNavigation';

/** Compatibility shape for persisted messages that predate structured outcomes. */
export type OutputArtifact =
  | {
      kind: 'change';
      fileCount: number;
      additions: number;
      deletions: number;
      files: DiffSummaryFile[];
      stepIds?: string[];
      reviewStatus?: DiffSummary['reviewStatus'];
    }
  | {
      kind: 'file' | 'url' | 'remote-file';
      path?: string;
      url?: string;
      label?: string;
      mimeType?: string;
    };

interface OutputArtifactsProps {
  taskSessionId: string;
  outcome: TurnOutcome;
  language: 'zh' | 'en';
  selectedProject?: ProjectItem;
  workspaceRoot?: string;
  excludedPaths?: ReadonlySet<string>;
  explicitPreviews?: OutcomeArtifact[];
  /** File identities already shown inline by the assistant message text. */
  inlinePaths?: ReadonlySet<string>;
  onOpenPreview?: (filePath: string) => void;
  onNavigateWorkspace?: (target: WorkspaceTarget) => void;
  /** Open full right-rail preview from Quick Look chrome (optional). */
  onOpenInSidePanel?: (filePath: string) => void;
}

const copy = {
  zh: {
    generatedFile: '已生成文件',
    generatedUrl: '已生成链接',
    generatedPreview: '已生成预览',
    generatedCode: '代码产物',
    generatedImage: '已生成图片',
    remoteFile: '远程文件',
    remoteScript: '远程脚本',
    terminal: '终端结果',
  },
  en: {
    generatedFile: 'Generated file',
    generatedUrl: 'Generated link',
    generatedPreview: 'Generated preview',
    generatedCode: 'Code artifact',
    generatedImage: 'Generated image',
    remoteFile: 'Remote file',
    remoteScript: 'Remote script',
    terminal: 'Terminal output',
  },
} as const;

const SCRIPT_EXTS = new Set([
  'sh',
  'bash',
  'zsh',
  'fish',
  'ps1',
  'bat',
  'cmd',
  'py',
  'rb',
  'pl',
  'js',
  'mjs',
  'cjs',
  'ts',
]);

function isStandaloneRichDeliverable(artifact: OutcomeArtifact): boolean {
  return (
    artifact.kind === 'preview' ||
    artifact.kind === 'url' ||
    artifact.kind === 'remote-file' ||
    artifact.id.startsWith('preview:') ||
    ((artifact.kind === 'file' || artifact.kind === 'image') &&
      isDeliverableArtifactPath(artifact.value))
  );
}

export function OutputArtifacts({
  outcome,
  taskSessionId,
  language,
  onOpenPreview,
  onNavigateWorkspace,
  onOpenInSidePanel,
  workspaceRoot,
  selectedProject,
  excludedPaths,
  explicitPreviews = [],
  inlinePaths,
}: OutputArtifactsProps) {
  const changes = outcome.changes?.hasChanges ? outcome.changes : undefined;
  const workspace = workspaceRoot ?? selectedProject?.rootPath;
  const isInline = (artifact: OutcomeArtifact) =>
    inlinePaths?.has(artifactPathIdentity(artifact.value, workspace)) ?? false;
  const visibleOutputs = [
    ...outcome.outputs.filter(
      (artifact) =>
        isStandaloneRichDeliverable(artifact) &&
        !isInline(artifact) &&
        !excludedPaths?.has(artifactPathIdentity(artifact.value, workspace))
    ),
    ...explicitPreviews.filter(
      (artifact) => isStandaloneRichDeliverable(artifact) && !isInline(artifact)
    ),
  ];
  if (!changes && visibleOutputs.length === 0) return null;

  return (
    <div
      className="mx-auto mt-2 w-full max-w-[var(--thread-content-max-width)] space-y-1"
      data-output-outcome-card
    >
      {visibleOutputs.length > 0 &&
        (outcome.status === 'error' || outcome.status === 'cancelled') && (
          <p className="text-xs text-text-400">
            {language === 'zh' ? '已保存的文件与结果' : 'Saved files and results'}
          </p>
        )}
      {visibleOutputs.map((artifact) => (
        <OutcomeArtifactRow
          key={artifact.id}
          artifact={artifact}
          sessionId={taskSessionId}
          workspace={workspace}
          language={language}
          onOpenPreview={onOpenInSidePanel ?? onOpenPreview}
          onNavigateWorkspace={onNavigateWorkspace}
        />
      ))}
      {changes && (
        <TurnDiffSummaryCard
          changes={changes}
          language={language}
          stepIds={changes.stepIds}
          onNavigateWorkspace={onNavigateWorkspace}
        />
      )}
    </div>
  );
}

function OutcomeArtifactRow({
  artifact,
  sessionId,
  workspace,
  language,
  onOpenPreview,
  onNavigateWorkspace,
}: {
  artifact: OutcomeArtifact;
  sessionId: string;
  workspace?: string;
  language: 'zh' | 'en';
  onOpenPreview?: (filePath: string) => void;
  onNavigateWorkspace?: (target: WorkspaceTarget) => void;
}) {
  const t = copy[language];
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [actionError, setActionError] = useState('');
  const menuButton = useRef<HTMLButtonElement>(null);
  const ext = fileExtensionOf(artifact.value);
  const local = artifact.kind === 'file' || artifact.kind === 'image';
  const remote =
    artifact.kind === 'url' || artifact.kind === 'remote-file' || artifact.kind === 'preview';
  const systemOnly = local && previewKindForPath(artifact.value) === 'unsupported';
  const openLabel = remote
    ? language === 'zh'
      ? '在浏览器打开'
      : 'Open in browser'
    : language === 'zh'
      ? '用系统应用打开'
      : 'Open with default app';
  const actionPath = local ? resolveArtifactPath(artifact.value, workspace) : artifact.value;
  const openExternal = async () => {
    const failed = language === 'zh' ? '无法打开此项。' : 'Could not open this item.';
    try {
      const result = await openWithDefaultApp(actionPath, language, sessionId);
      setActionError(result.ok ? '' : result.error || failed);
    } catch {
      setActionError(failed);
    }
  };
  const copyPath = async () => {
    try {
      if (window.electronAPI?.writeClipboard) {
        const result = await window.electronAPI.writeClipboard(actionPath);
        if (!result.ok) throw new Error();
      } else {
        await navigator.clipboard.writeText(actionPath);
      }
      setActionError('');
    } catch {
      setActionError(language === 'zh' ? '复制失败，请重试。' : 'Could not copy. Try again.');
    }
  };
  const remoteScript = artifact.kind === 'remote-file' && Boolean(ext && SCRIPT_EXTS.has(ext));
  const openMode =
    artifact.kind === 'file' || artifact.kind === 'image'
      ? 'file'
      : artifact.kind === 'code'
        ? 'artifact'
        : artifact.kind === 'terminal'
          ? 'terminal'
          : 'preview';
  const label =
    artifact.kind === 'file'
      ? t.generatedFile
      : artifact.kind === 'image'
        ? t.generatedImage
        : artifact.kind === 'code'
          ? t.generatedCode
          : artifact.kind === 'preview'
            ? t.generatedPreview
            : artifact.kind === 'terminal'
              ? t.terminal
              : artifact.kind === 'remote-file'
                ? remoteScript
                  ? t.remoteScript
                  : t.remoteFile
                : t.generatedUrl;

  const handleSingleClick = () => {
    if (systemOnly) {
      void openExternal();
      return;
    }
    if (local) {
      if (onOpenPreview) {
        onOpenPreview(artifact.value);
      } else if (onNavigateWorkspace) {
        onNavigateWorkspace({
          view: 'file',
          source: 'task-outcome',
          artifact: { type: 'file', path: artifact.value },
        });
      }
      return;
    }
    if (artifact.kind === 'code') {
      onNavigateWorkspace?.({
        view: 'artifact',
        source: 'task-outcome',
        artifact: { type: 'artifact', artifactId: artifact.value },
      });
      return;
    }
    if (artifact.kind === 'terminal') {
      onNavigateWorkspace?.({
        view: 'terminal',
        source: 'task-outcome',
        artifact: { type: 'terminal', command: artifact.value },
      });
      return;
    }
    if (onNavigateWorkspace) {
      onNavigateWorkspace({
        view: 'preview',
        previewUrl: artifact.value,
        placement: 'right',
        source: 'task-outcome',
      });
      return;
    }
    if (onOpenPreview) {
      onOpenPreview(artifact.value);
      return;
    }
  };

  const basename =
    artifact.title.replaceAll('\\', '/').split('/').at(-1) || artifact.title || artifact.value;
  const fileLike = artifact.kind !== 'url' && artifact.kind !== 'preview';
  const formatLabel = (ext ?? artifact.kind).toUpperCase();
  return (
    <>
      <div className="group flex items-center gap-1 rounded-[var(--oria-card-radius-inner)] border border-[var(--oria-border-hairline)] bg-[var(--oria-card-surface)] hover:bg-[var(--oria-surface-card-hover)]">
        <button
          type="button"
          onClick={(event) => {
            if (event.detail <= 1) handleSingleClick();
          }}
          data-deliverable-pill
          data-artifact-kind={artifact.kind}
          data-artifact-open-mode={openMode}
          title={artifact.value}
          aria-label={
            systemOnly
              ? `${basename} ${openLabel} ${formatLabel}`
              : `${label}: ${basename} ${formatLabel}`
          }
          className="flex min-w-0 flex-1 items-center gap-2 rounded-[inherit] px-2.5 py-1.5 text-left"
        >
          <span className="flex h-4 w-4 shrink-0 items-center justify-center text-text-400">
            {artifact.kind === 'terminal' ? (
              <Terminal size={16} aria-hidden="true" />
            ) : fileLike ? (
              <FileTypeIcon path={artifact.value} size={16} />
            ) : (
              <Globe size={16} aria-hidden="true" />
            )}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-text-200">
            {basename}
          </span>
          {systemOnly && <span className="text-[10px] text-text-300"> {openLabel}</span>}
          <span className="shrink-0 rounded-full border border-border-subtle bg-control px-1.5 py-px text-[9px] font-medium uppercase tracking-wide text-text-300">
            {' '}
            {formatLabel}
          </span>
        </button>
        {(local || remote) && (
          <button
            type="button"
            ref={menuButton}
            aria-label={(language === 'zh' ? '更多操作 · ' : 'More actions · ') + basename}
            aria-haspopup="menu"
            aria-expanded={Boolean(menu)}
            className="mr-1 grid h-7 w-7 shrink-0 place-items-center rounded-[var(--oria-card-radius-control)] text-text-400 hover:bg-control-hover focus-visible:outline-accent-ring"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu({ x: rect.left, y: rect.bottom });
            }}
          >
            <MoreHorizontal size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      {menu && (
        <ContextMenu
          position={menu}
          onClose={() => {
            setMenu(null);
            menuButton.current?.focus({ preventScroll: true });
          }}
          items={[
            { label: openLabel, icon: ExternalLink, onClick: () => void openExternal() },
            {
              label: remote
                ? language === 'zh'
                  ? '复制链接'
                  : 'Copy link'
                : language === 'zh'
                  ? '复制路径'
                  : 'Copy path',
              icon: Copy,
              onClick: () => void copyPath(),
            },
          ]}
        />
      )}
      {actionError && (
        <p role="alert" className="text-xs text-danger">
          {actionError}
        </p>
      )}
    </>
  );
}

/** @deprecated Use `buildTurnOutcomeIndex`; kept only for persisted legacy messages. */
export function extractOutputArtifacts(
  content: string,
  runBlocks?: Array<{
    id?: string;
    kind: string;
    title: string;
    result?: string;
    diffSummary?: DiffSummary;
  }>
): OutputArtifact[] {
  const outputs: OutputArtifact[] = [];
  const latestDiff = [...(runBlocks ?? [])]
    .reverse()
    .find((block) => block.diffSummary?.hasChanges);
  if (latestDiff?.diffSummary?.hasChanges) {
    outputs.push({
      kind: 'change',
      fileCount: latestDiff.diffSummary.fileCount,
      additions: latestDiff.diffSummary.additions,
      deletions: latestDiff.diffSummary.deletions,
      files: latestDiff.diffSummary.files,
      stepIds: latestDiff.id ? [latestDiff.id] : undefined,
      reviewStatus: latestDiff.diffSummary.reviewStatus,
    });
  }

  for (const block of runBlocks ?? []) {
    const path = block.result?.trim();
    if (block.kind !== 'artifact' || !path || !/^(?:\/|[a-z]:[\\/]|file:\/\/)/i.test(path)) {
      continue;
    }
    const fileName = path.replaceAll('\\', '/').split('/').at(-1) || path;
    if (block.title !== fileName) continue;
    outputs.push({ kind: 'file', path, label: block.title });
  }

  extractLegacyOutcomeArtifacts(content).forEach((artifact) => {
    if (artifact.kind === 'file' || artifact.kind === 'image') {
      if (!outputs.some((output) => output.kind === 'file' && output.path === artifact.value)) {
        outputs.push({ kind: 'file', path: artifact.value, label: artifact.value });
      }
    } else if (artifact.kind === 'url' || artifact.kind === 'remote-file') {
      const kind = artifact.kind;
      if (!outputs.some((output) => output.kind === kind && output.url === artifact.value)) {
        outputs.push({
          kind,
          url: artifact.value,
          ...(kind === 'remote-file' ? { label: artifact.title } : {}),
        });
      }
    }
  });
  return outputs;
}
