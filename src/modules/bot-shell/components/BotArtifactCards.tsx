import { formatBotUserError } from '../model/botErrorFormatting';
import { useContext, useEffect, useId, useState } from 'react';
import { ExternalLink, FolderOpen } from 'lucide-react';
import {
  ArtifactQuickLook,
  localizePathAccessError,
  openWithDefaultApp,
  type ArtifactQuickLookTarget,
} from '../../../shared/ui/ArtifactQuickLook';
import { extractClaimedInlineArtifactPaths } from '../../../shared/lib/proposal';
import { richArtifactKind } from '../../../shared/lib/artifactSnippet';
import { ArtifactPreviewCard } from '../../../shared/ui/ArtifactPreviewCard';
import { FileTypeIcon } from '../../../shared/ui/FileTypeIcon';
import { BotStageCanvasContext, type BotStageCanvasTarget } from './BotStageCanvasContext';
import { isHttpOrHttpsUrl, previewKindForPath } from '../../../shared/lib/artifactPreviewKind';
import {
  artifactPathIdentity,
  artifactPathIdentities,
  deliverableKindLabel,
  findExplicitFileUrls,
  isDeliverableArtifactPath,
  resolveArtifactPath,
  toolArtifactPaths,
} from '../../../shared/lib/localArtifacts';
import type { BotLanguage } from '../model/types';
import './bot-interactive-cards.css';

export function collectBotArtifacts(
  text: string,
  outputs?: unknown,
  workspace?: string | null
): string[] {
  // Only promote explicitly written/exported tool outputs or explicit file:// deliverables —
  // never casual prose mentions or config/JSON/code noise.
  const paths = [...toolArtifactPaths(outputs), ...findExplicitFileUrls(text)];
  const resolved = paths.map((path) => resolveArtifactPath(path, workspace));
  const seen = artifactPathIdentities(extractClaimedInlineArtifactPaths(text), workspace);
  return resolved.filter((path) => {
    const identity = artifactPathIdentity(path);
    if (!isDeliverableArtifactPath(path) || seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

export function useBotArtifactPreview(
  language: BotLanguage,
  sessionId?: string,
  openStageCanvas?: ((target: BotStageCanvasTarget) => void) | null
) {
  const [target, setTarget] = useState<ArtifactQuickLookTarget | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setTarget(null);
    setError('');
  }, [sessionId]);
  async function openDefault(path: string) {
    try {
      const result = await openWithDefaultApp(path, language, sessionId);
      setError(result.ok ? '' : localizePathAccessError(language, result));
    } catch (cause) {
      setError(formatBotUserError(cause, language));
    }
  }
  function preview(path: string) {
    setError('');
    if (previewKindForPath(path) !== 'unsupported') {
      if (openStageCanvas) openStageCanvas({ kind: 'file', path, sessionId });
      else setTarget({ path, sessionId });
    } else void openDefault(path);
  }
  async function reveal(path: string) {
    try {
      const result = await window.electronAPI?.showItemInFolder?.(path, sessionId);
      if (!result)
        throw new Error(language === 'zh' ? '文件服务不可用。' : 'File service unavailable.');
      setError(result.ok ? '' : localizePathAccessError(language, result, 'reveal'));
    } catch (cause) {
      setError(formatBotUserError(cause, language));
    }
  }
  return {
    preview,
    stageAvailable: !!openStageCanvas,
    openDefault,
    reveal,
    overlay: (
      <>
        <ArtifactQuickLook target={target} language={language} onClose={() => setTarget(null)} />
        {error && (
          <p role="alert" className="bot-interactive-error">
            {error}
          </p>
        )}
      </>
    ),
  };
}

export function BotArtifactCards({
  text = '',
  outputs,
  paths: suppliedPaths,
  previewPaths = [],
  language,
  sessionId,
  workspace,
}: {
  text?: string;
  outputs?: unknown;
  paths?: string[];
  previewPaths?: string[];
  language: BotLanguage;
  sessionId?: string;
  workspace?: string | null;
}) {
  const openStageCanvas = useContext(BotStageCanvasContext);
  const viewer = useBotArtifactPreview(language, sessionId, openStageCanvas);
  const [expanded, setExpanded] = useState(false);
  const gridId = useId();
  const explicitPreviews = artifactPathIdentities(previewPaths, workspace);
  const byIdentity = new Map<string, string>();
  for (const path of [
    ...previewPaths,
    ...(suppliedPaths ?? collectBotArtifacts(text, outputs, workspace)),
  ]) {
    const identity = artifactPathIdentity(path, workspace);
    const displayPath = isHttpOrHttpsUrl(path)
      ? path
      : resolveArtifactPath(path, workspace).replace(/[\\/]+$/, '');
    const resolvedDisplay = displayPath || path;
    if (byIdentity.has(identity)) continue;
    byIdentity.set(identity, resolvedDisplay);
  }
  const total = byIdentity.size;
  const paths = [...byIdentity].slice(0, expanded ? total : 3);
  if (!paths.length) return null;
  return (
    <>
      <div
        className="bot-artifact-cards"
        id={gridId}
        data-bot-artifacts
        data-multi={paths.length >= 2}
        aria-label={language === 'zh' ? '产物' : 'Artifacts'}
      >
        {paths.map(([identity, path]) => {
          const name = path.replaceAll('\\', '/').split('/').at(-1) || path;
          const kind = previewKindForPath(path);
          if (explicitPreviews.has(identity) || richArtifactKind(path)) {
            return (
              <ArtifactPreviewCard
                key={path}
                path={path}
                language={language}
                sessionId={sessionId}
                onOpenPreview={viewer.stageAvailable ? viewer.preview : undefined}
              />
            );
          }
          const kindLabel = deliverableKindLabel(path, language);
          return (
            <div className="bot-artifact-card" key={path} data-artifact-kind={kind}>
              <button
                type="button"
                className="bot-artifact-main"
                aria-label={`${name} ${path}`}
                title={path}
                onClick={() => viewer.preview(path)}
              >
                <span className="ncc-card-icon-badge" aria-hidden="true">
                  <FileTypeIcon path={path} />
                </span>
                <span className="bot-artifact-meta">
                  <strong>{name}</strong>
                  <small>{kindLabel}</small>
                </span>
                <span className="bot-artifact-open-label">
                  {language === 'zh' ? '打开' : 'Open'}
                </span>
              </button>
              <span className="bot-artifact-actions">
                <button
                  type="button"
                  aria-label={`${language === 'zh' ? '用默认应用打开' : 'Open with default app'} ${name}`}
                  title={language === 'zh' ? '用默认应用打开' : 'Open with default app'}
                  onClick={() => void viewer.openDefault(path)}
                >
                  <ExternalLink size={14} />
                </button>
                <button
                  type="button"
                  aria-label={`${language === 'zh' ? '在文件夹中显示' : 'Show in folder'} ${name}`}
                  title={language === 'zh' ? '在文件夹中显示' : 'Show in folder'}
                  onClick={() => void viewer.reveal(path)}
                >
                  <FolderOpen size={14} />
                </button>
              </span>
            </div>
          );
        })}
      </div>
      {total > 3 && (
        <button
          type="button"
          aria-controls={gridId}
          aria-expanded={expanded}
          className="self-start rounded-md border border-border-subtle px-2.5 py-1 text-xs text-text-300 hover:bg-control-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded
            ? language === 'zh'
              ? '收起'
              : 'Show fewer'
            : language === 'zh'
              ? `展开全部 ${total} 项`
              : `Show all ${total}`}
        </button>
      )}
      {viewer.overlay}
    </>
  );
}
