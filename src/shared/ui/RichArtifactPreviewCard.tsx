import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ExternalLink, FolderOpen, MoreHorizontal } from 'lucide-react';
import { fileExtensionOf, isHttpOrHttpsUrl, previewKindForPath } from '../lib/artifactPreviewKind';
import { formatOriaCoreComposerError } from '../lib/oria-core/composer-errors';
import { artifactDocumentTitle, richArtifactKind } from '../lib/artifactSnippet';
import { localFilePath } from '../lib/localArtifacts';
import { useLivePreviewFile } from '../lib/useLivePreviewFile';
import { FileTypeIcon } from './FileTypeIcon';
import {
  ArtifactQuickLook,
  localizePathAccessError,
  loadQuickLookText,
  openWithDefaultApp,
} from './ArtifactQuickLook';
import './ArtifactPreviewCard.css';
import './RichArtifactPreviewCard.css';

/** Shared by chat and Bots; span markup also fits safely inside Markdown paragraphs. */
export function RichArtifactPreviewCard({
  path,
  language,
  sessionId,
  onOpenPreview,
  title,
  description,
  artifactKind,
  openMode,
  onDoubleClick,
}: {
  path: string;
  language: 'zh' | 'en';
  sessionId?: string;
  onOpenPreview?: (path: string) => void;
  title?: string;
  description?: string;
  artifactKind?: string;
  openMode?: string;
  onDoubleClick?: () => void;
}) {
  const [previewing, setPreviewing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [error, setError] = useState('');
  const menuRef = useRef<HTMLSpanElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const focusLastItem = useRef(false);
  const id = useId();
  const remote = isHttpOrHttpsUrl(path);
  const kind = previewKindForPath(path);
  const richKind = richArtifactKind(path);
  const content = useLivePreviewFile(
    richKind ? (localFilePath(path) ?? path) : null,
    sessionId,
    loadQuickLookText
  );
  const snippet = richKind && content?.trim() ? { kind: richKind, content } : null;
  const pathname = remote ? new URL(path).pathname : path.replaceAll('\\', '/');
  const basename = pathname.split('/').at(-1) || (remote ? new URL(path).hostname : path);
  const name = title ?? basename;
  const documentTitle = snippet ? artifactDocumentTitle(snippet.kind, snippet.content) : undefined;
  const kindLabel = richKind
    ? { html: ['页面', 'Page'], markdown: ['报告', 'Report'], table: ['数据表', 'Table'] }[
        richKind
      ][language === 'zh' ? 0 : 1]
    : null;
  const extension = basename.includes('.') ? fileExtensionOf(path) : undefined;
  const browser = remote || ['html', 'htm', 'svg', 'pdf'].includes(extension ?? '');
  const previewLabel = language === 'zh' ? '预览' : 'Preview';
  const moreLabel = language === 'zh' ? '更多操作' : 'More actions';
  const openLabel = browser
    ? language === 'zh'
      ? '在浏览器中打开'
      : 'Open in browser'
    : language === 'zh'
      ? '用默认应用打开'
      : 'Open with default app';
  const revealLabel = language === 'zh' ? '在文件夹中显示' : 'Show in folder';

  useEffect(() => {
    if (!menuOpen) return;
    const items = menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    items?.[focusLastItem.current ? items.length - 1 : 0]?.focus();
    focusLastItem.current = false;

    const dismissOutside = (event: Event) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const dismissOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setMenuOpen(false);
      menuTriggerRef.current?.focus();
    };
    window.addEventListener('pointerdown', dismissOutside);
    window.addEventListener('mousedown', dismissOutside);
    window.addEventListener('keydown', dismissOnEscape);
    return () => {
      window.removeEventListener('pointerdown', dismissOutside);
      window.removeEventListener('mousedown', dismissOutside);
      window.removeEventListener('keydown', dismissOnEscape);
    };
  }, [menuOpen]);

  async function open() {
    try {
      const result = await openWithDefaultApp(path, language, sessionId);
      setError(result.ok ? '' : localizePathAccessError(language, result));
    } catch (cause) {
      setError(
        formatOriaCoreComposerError(
          cause instanceof Error ? cause.message : String(cause),
          language
        )
      );
    }
  }

  async function reveal() {
    try {
      const result = await window.electronAPI?.showItemInFolder?.(path, sessionId);
      setError(
        result?.ok ? '' : localizePathAccessError(language, result ?? { ok: false }, 'reveal')
      );
    } catch (cause) {
      setError(
        formatOriaCoreComposerError(
          cause instanceof Error ? cause.message : String(cause),
          language
        )
      );
    }
  }

  function preview() {
    setError('');
    setMenuOpen(false);
    if (onOpenPreview) onOpenPreview(path);
    else if (kind === 'unsupported') void open();
    else setPreviewing(true);
  }

  function navigateMenu(event: KeyboardEvent<HTMLSpanElement>) {
    if (event.key === 'Tab') {
      setMenuOpen(false);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = [
      ...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []),
    ];
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }

  return (
    <>
      <span
        className="artifact-preview-card"
        data-preview-card
        data-rich-artifact-card
        data-snippet-kind={richKind ?? undefined}
        data-has-snippet={false}
        data-menu-open={menuOpen}
        onClick={preview}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setMenuOpen(true);
        }}
      >
        <span className="artifact-preview-card-primary">
          <button
            type="button"
            className="artifact-preview-card-open"
            aria-label={`${previewLabel} ${name}`}
            aria-describedby={description || documentTitle ? `${id}-description` : undefined}
            data-artifact-kind={artifactKind ?? kind}
            data-artifact-open-mode={openMode ?? (remote ? 'preview' : 'file')}
            data-artifact-preview-kind={kind}
            title={path}
            onClick={(event) => {
              event.stopPropagation();
              preview();
            }}
            onDoubleClick={
              onDoubleClick
                ? (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setPreviewing(false);
                    onDoubleClick();
                  }
                : undefined
            }
          >
            <span className="ncc-card-icon-badge" aria-hidden="true">
              <FileTypeIcon path={path} />
            </span>
            <span className="rich-artifact-card-meta">
              <span className="artifact-preview-card-name">{documentTitle ?? name}</span>
              {kindLabel && (
                <span className="rich-artifact-card-kind">
                  <span>{kindLabel}</span>
                  {(documentTitle ?? name) !== basename && (
                    <>
                      {' '}
                      · <span>{basename}</span>
                    </>
                  )}
                </span>
              )}
            </span>
            {(description || documentTitle) && (
              <span id={`${id}-description`} className="sr-only">
                {[documentTitle === name ? undefined : documentTitle, description]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            )}
          </button>
          <span
            ref={menuRef}
            className="artifact-preview-card-menu-anchor"
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            <button
              ref={menuTriggerRef}
              type="button"
              className="artifact-preview-card-menu-trigger"
              title={moreLabel}
              aria-label={moreLabel}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-controls={menuOpen ? `${id}-menu` : undefined}
              onClick={() => setMenuOpen((value) => !value)}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
                event.preventDefault();
                focusLastItem.current = event.key === 'ArrowUp';
                setMenuOpen(true);
              }}
            >
              <MoreHorizontal size={14} aria-hidden="true" />
            </button>
            {menuOpen && (
              <span
                id={`${id}-menu`}
                role="menu"
                aria-label={moreLabel}
                className="artifact-preview-card-menu shadow-modal"
                onKeyDown={navigateMenu}
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    menuTriggerRef.current?.focus();
                    void open();
                  }}
                >
                  <ExternalLink size={13} aria-hidden="true" />
                  <span>{openLabel}</span>
                </button>
                {!remote && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      menuTriggerRef.current?.focus();
                      void reveal();
                    }}
                  >
                    <FolderOpen size={13} aria-hidden="true" />
                    <span>{revealLabel}</span>
                  </button>
                )}
              </span>
            )}
          </span>
        </span>
      </span>
      {error && (
        <span role="alert" className="artifact-preview-card-error text-danger">
          {error}
        </span>
      )}
      <ArtifactQuickLook
        target={previewing ? { path, sessionId, title } : null}
        language={language}
        onClose={() => setPreviewing(false)}
      />
    </>
  );
}
