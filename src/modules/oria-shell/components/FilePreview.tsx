import { formatOriaCoreComposerError } from '../../../shared/lib/oria-core/composer-errors';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  AtSign,
  Check,
  ChevronRight,
  Code,
  Columns2,
  Copy,
  ExternalLink,
  Eye,
  FolderOpen,
  Globe,
  Grid2X2,
  Link2,
  Maximize,
  Minus,
  MoreHorizontal,
  PanelLeft,
  Plus,
  Replace,
  Save,
  Search,
  WrapText,
  X,
} from 'lucide-react';
import { tLang } from '../../../shared/i18n';
import { composeHtmlPreviewDocument, copyText, sanitizeSvgPreview } from '../../../shared/utils';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Popover } from '../../../shared/ui/Popover';
import { useFocusTrap } from '../../../shared/hooks/useFocusTrap';
import { EditorView } from '@codemirror/view';
import { OriaCoreCodeMirrorEditor } from './OriaCoreCodeMirrorEditor';
import { OriaCoreProjectFileTree } from './OriaCoreProjectFileTree';
import {
  dispatchComposerDiagnostic,
  dispatchTerminalCommand,
} from '../../../shared/events/workbenchEvents';
import { hasControlCharacter, quotePathForShell } from '../../../widgets/terminal';
import Toast from '../../../shared/ui/Toast';
import {
  oriaCoreFileEditorKey,
  isEditableWorkspacePath,
  useOriaCoreFileEditor,
} from '../hooks/useOriaCoreFileEditor';
import { parseWorkspaceFileLink } from '../../chat-shell';
import { CommentableMarkdown } from './MarkdownComments';
import { ProposalReviewFooter } from '../../../shared/ui/ProposalReviewBar';
import { DocumentReviewActions, useDocumentComments } from '../../../shared/ui/CommentableMarkdown';
import { ProposalOptionPicker, useOriaCoreProposalDecision } from './ProposalReviewActions';
import type { OriaCoreProposalReview } from '../model/oriaCoreProposalPreview';
import { InteractiveDataTable } from '../../../shared/ui/InteractiveDataTable';
import { PdfPreview } from '../../../shared/ui/PdfPreview';
import { isHttpOrHttpsUrl } from '../../../shared/lib/artifactPreviewKind';
import { resolveArtifactPath } from '../../../shared/lib/localArtifacts';
import { localizePathAccessError, openWithDefaultApp } from '../../../shared/ui/ArtifactQuickLook';

export { composeHtmlPreviewDocument, sanitizeSvgPreview } from '../../../shared/utils';

import type { OriaCoreResolvedPreviewTarget } from '../model/desktop-workspace-state';
import { usePreviewFileWatch } from '../hooks/usePreviewFileWatch';
import { highlightPreviewLines, type PreviewCodeToken } from '../model/preview-highlighter';

/**
 * Raster image extensions rendered through the F6 data-URL bridge
 * (`filesystem:readFileDataUrl`). Mirrors the official `MEDIA_MIME_TYPES`
 * image set minus `.svg`, which this component already sanitizes and
 * renders from its text read.
 */
const RASTER_IMAGE_EXTENSIONS = new Set([
  '.avif',
  '.bmp',
  '.gif',
  '.ico',
  '.jpeg',
  '.jpg',
  '.png',
  '.webp',
]);

function isRasterImagePath(filePath: string): boolean {
  const base = filePath.replace(/\\/g, '/');
  const name = base.slice(base.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return false;
  return RASTER_IMAGE_EXTENSIONS.has(name.slice(dot).toLowerCase());
}

interface FilePreviewProps {
  language: 'zh' | 'en';
  target: Extract<OriaCoreResolvedPreviewTarget, { kind: 'file' }>;
  proposalReview?: OriaCoreProposalReview;
  /**
   * Session whose bound workspace root scopes the binary read (F6 image
   * preview). Optional; without it the sender's active workspace root is
   * used.
   */
  sessionId?: string;
  sessionOwnershipPending?: boolean;
  workspaceRoot?: string;
  /** Whether this session can open files; editing additionally requires a matching workspace root. */
  workspaceAvailable?: boolean;
  /**
   * Called when the watched file changes on disk; the parent re-resolves the
   * preview content in place (F4 live reload). Absent = no live reload.
   */
  onReload?: () => void;
  onOpenPreview?: (target: string) => void;
  /**
   * Promote this file to the built-in project preview (server-authorized
   * `preferBrowser` resolution). This is the user-visible escape hatch when a
   * single-file sandboxed render cannot load same-directory images/styles —
   * the project preview has the session's local-project authorization.
   */
  onOpenInProjectPreview?: (target: string) => void;
  /** Queue document feedback in the conversation composer. */
  onSendToAI?: (summary: string) => void | Promise<void>;
  /** Embed the shared source tools in the local HTML preview. */
  sourceOnly?: boolean;
  watchFile?: boolean;
}

type CopyAction = 'path' | 'content';

const copy = {
  zh: {
    view: '查看',
    edit: '编辑',
    editor: '文件编辑器',
    unsaved: '未保存的更改',
    save: '保存',
    saving: '保存中…',
    saved: '文件已保存',
    find: '在文件中查找',
    findReplace: '查找和替换',
    replaceWith: '替换为',
    replace: '替换',
    replaceAll: '全部替换',
    previous: '上一个匹配',
    next: '下一个匹配',
    closeFind: '关闭查找',
    diskChanged: '文件已在磁盘上更改；保存将覆盖磁盘内容。',
    reloadDisk: '从磁盘重新加载',
    overwrite: '覆盖',
    rendered: '渲染',
    source: '源码',
    copyContent: '复制内容',
    copyPath: '复制路径',
    path: '文件路径',
    openDefault: '用默认应用打开',
    openInEditor: '在编辑器中打开',
    reveal: '在 Finder 中显示',
    reference: '引用到对话',
    wordWrap: '自动换行',
    goToLine: '跳转到行…',
    jump: '跳转',
    splitPreview: '分屏预览',
    fileTree: '文件树',
    more: '更多文件操作',
    projectPreview: '用项目预览',
    projectPreviewHint: '有些图片和样式需要用项目预览',
    projectPreviewHintRendered: '有些图片和样式需要用项目预览。此单文件预览为安全受限显示。',
    projectPreviewHintSource: '有些图片和样式需要用项目预览，才能完整显示。',
    projectPreviewUnavailable: '当前对话没有已授权的本地项目，暂不能用项目预览。',
  },
  en: {
    view: 'View',
    edit: 'Edit',
    editor: 'File editor',
    unsaved: 'Unsaved changes',
    save: 'Save',
    saving: 'Saving…',
    saved: 'File saved',
    find: 'Find in file',
    findReplace: 'Find & Replace',
    replaceWith: 'Replace with',
    replace: 'Replace',
    replaceAll: 'Replace All',
    previous: 'Previous match',
    next: 'Next match',
    closeFind: 'Close find',
    diskChanged: 'File changed on disk; saving will replace the disk contents.',
    reloadDisk: 'Reload from Disk',
    overwrite: 'Overwrite',
    rendered: 'Rendered',
    source: 'Source',
    copyContent: 'Copy content',
    copyPath: 'Copy path',
    path: 'File path',
    openDefault: 'Open in default app',
    openInEditor: 'Open in editor',
    reveal: 'Reveal in Finder',
    reference: 'Reference in Chat',
    wordWrap: 'Word Wrap',
    goToLine: 'Go to line…',
    jump: 'Go',
    splitPreview: 'Split Preview',
    fileTree: 'File Tree',
    more: 'More file actions',
    projectPreview: 'Open in Project Preview',
    projectPreviewHint: 'Some images and styles need the project preview',
    projectPreviewHintRendered:
      'Some images and styles need the project preview. This single-file preview is sandboxed.',
    projectPreviewHintSource: 'Some images and styles need the project preview to display fully.',
    projectPreviewUnavailable:
      'This conversation has no authorized local project, so the project preview is unavailable.',
  },
} as const;

const toolbarButtonClass =
  'flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-400 hover:bg-control-hover hover:text-text-100 aria-pressed:bg-control-active aria-pressed:text-text-100 aria-expanded:bg-control-active aria-expanded:text-text-100';
const searchInputClass =
  'min-w-0 flex-1 rounded border border-border-subtle bg-control px-2 py-1 text-xs text-text-200 outline-none focus:border-accent';

function FileActionsPopover({
  label,
  children,
  open,
  setOpen,
}: {
  label: string;
  children: ReactNode;
  open: boolean;
  setOpen: (value: boolean) => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const focus = useFocusTrap<HTMLDivElement>(open);
  const id = useId();
  return (
    <>
      <button
        type="button"
        data-oria-core-file-more
        ref={anchor}
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? id : undefined}
        className={toolbarButtonClass}
        onClick={() => setOpen(!open)}
      >
        <MoreHorizontal size={15} aria-hidden />
      </button>
      <Popover
        isOpen={open}
        anchorRef={anchor}
        onClose={() => setOpen(false)}
        showCloseButton={false}
        viewportBoundary="window"
        sideOffset={4}
      >
        <div
          id={id}
          role="dialog"
          aria-label={label}
          ref={focus}
          className="flex max-h-[min(70dvh,420px)] min-w-48 flex-col gap-1 overflow-auto p-1.5 text-xs"
          onClick={(event) => {
            if ((event.target as Element).closest('button')) setOpen(false);
          }}
        >
          {children}
        </div>
      </Popover>
    </>
  );
}

// The workspace remounts the preview when a file opens in a different tab.
const drawerNavigation = new Map<
  string,
  {
    destination: string;
    editing: boolean;
    directory?: string;
    timeout: ReturnType<typeof setTimeout>;
  }
>();

function findLiteralMatches(content: string, query: string) {
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  return Array.from(content.matchAll(pattern), (match) => ({
    start: match.index!,
    end: match.index! + match[0].length,
  }));
}

function PreviewErrorNotice({
  message,
  language,
  onDismiss,
}: {
  message: string;
  language: 'zh' | 'en';
  onDismiss: () => void;
}) {
  return (
    <div className="flex shrink-0 items-start gap-2 px-3 py-1.5 text-xs text-danger">
      <span role="alert" className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">
        {formatOriaCoreComposerError(message, language)}
      </span>
      <button
        type="button"
        aria-label={language === 'zh' ? '关闭提示' : 'Dismiss notice'}
        className="shrink-0 rounded p-0.5 hover:bg-control-hover"
        onClick={onDismiss}
      >
        <X size={12} />
      </button>
    </div>
  );
}

/** Receives only the data URL returned by the authorized, size-limited binary reader. */
function OriaCoreRasterImagePreview({
  src,
  label,
  language,
  onError,
}: {
  src: string;
  label: string;
  language: 'zh' | 'en';
  onError: () => void;
}) {
  const paneRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const [checkerboard, setCheckerboard] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'copied' | 'error'>('idle');
  const alive = useRef(true);
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  const zh = language === 'zh';
  const labels = {
    controls: zh ? '图片工具' : 'Image controls',
    viewer: zh ? '图片查看器' : 'Image viewer',
    out: zh ? '缩小' : 'Zoom out',
    actual: zh ? '实际大小 (100%)' : 'Actual size (100%)',
    in: zh ? '放大' : 'Zoom in',
    fit: zh ? '适应窗口' : 'Fit image',
    grid: zh ? '透明网格' : 'Transparency grid',
    copy: zh ? '复制图片' : 'Copy image',
    copied: zh ? '图片已复制' : 'Image copied',
    failed: zh ? '无法复制图片。' : 'Unable to copy image.',
  };
  const measure = () => {
    const pane = paneRef.current;
    if (pane) setViewport({ width: pane.clientWidth, height: pane.clientHeight });
  };
  useEffect(() => {
    alive.current = true;
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    if (paneRef.current) observer?.observe(paneRef.current);
    return () => {
      alive.current = false;
      observer?.disconnect();
    };
  }, []);
  const ready = natural.width > 0 && natural.height > 0;
  const fitScale =
    ready && viewport.width > 24 && viewport.height > 24
      ? Math.min(1, (viewport.width - 24) / natural.width, (viewport.height - 24) / natural.height)
      : 1;
  const scale = zoom === 'fit' ? fitScale : zoom;
  const resize = (next: number | 'fit') => {
    setZoom(next);
    const pane = paneRef.current;
    if (pane) {
      pane.scrollLeft = 0;
      pane.scrollTop = 0;
    }
    drag.current = null;
    setDragging(false);
  };
  const copyImage = async () => {
    const image = imageRef.current;
    if (!image || !ready || copyState === 'copying') return;
    setCopyState('copying');
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error();
      // Clipboard image MIME support is narrower than the viewer's. Encode decoded
      // pixels as PNG so ICO, AVIF, JPEG and transparent images share one safe path.
      const canvas = document.createElement('canvas');
      canvas.width = natural.width;
      canvas.height = natural.height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error();
      context.drawImage(image, 0, 0);
      const png = new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error())), 'image/png');
      });
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      if (alive.current) setCopyState('copied');
    } catch {
      if (alive.current) setCopyState('error');
    }
  };
  const buttonClass =
    'flex h-6 shrink-0 items-center justify-center gap-1 rounded px-1.5 text-[11px] text-text-400 hover:bg-control-hover hover:text-text-100 disabled:opacity-40';
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        role="toolbar"
        aria-label={labels.controls}
        className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-border-subtle px-3 py-1.5"
      >
        <button
          type="button"
          aria-label={labels.out}
          title={labels.out}
          disabled={!ready || scale <= 0.1}
          className={buttonClass}
          onClick={() => resize(Math.max(0.1, scale / 1.25))}
        >
          <Minus size={12} />
        </button>
        <button
          type="button"
          aria-label={labels.actual}
          title={labels.actual}
          disabled={!ready}
          className={`${buttonClass} tabular-nums`}
          onClick={() => resize(1)}
        >
          100%
        </button>
        <button
          type="button"
          aria-label={labels.in}
          title={labels.in}
          disabled={!ready || scale >= 8}
          className={buttonClass}
          onClick={() => resize(Math.min(8, scale * 1.25))}
        >
          <Plus size={12} />
        </button>
        <span
          aria-live="polite"
          className="min-w-10 px-1 text-center text-[10px] tabular-nums text-text-500"
        >
          {Math.round(scale * 100)}%
        </span>
        <button
          type="button"
          aria-label={labels.fit}
          title={labels.fit}
          aria-pressed={zoom === 'fit'}
          className={buttonClass}
          onClick={() => resize('fit')}
        >
          <Maximize size={11} />
          {zh ? '适应' : 'Fit'}
        </button>
        <span className="min-w-0 flex-1" />
        <button
          type="button"
          aria-label={labels.grid}
          title={labels.grid}
          aria-pressed={checkerboard}
          className={buttonClass}
          onClick={() => setCheckerboard((value) => !value)}
        >
          <Grid2X2 size={12} />
        </button>
        <button
          type="button"
          aria-label={labels.copy}
          aria-live="polite"
          title={labels.copy}
          disabled={!ready || copyState === 'copying'}
          className={buttonClass}
          onClick={() => void copyImage()}
        >
          {copyState === 'copied' ? <Check size={12} /> : <Copy size={12} />}
          {copyState === 'copied' ? labels.copied : labels.copy}
        </button>
      </div>
      {copyState === 'error' ? (
        <div role="alert" className="shrink-0 px-3 py-1.5 text-xs text-danger">
          {labels.failed}
        </div>
      ) : null}
      <div
        ref={paneRef}
        data-oria-core-file-preview-image-pane
        tabIndex={0}
        role="region"
        aria-label={labels.viewer}
        className="relative min-h-0 flex-1 overflow-auto"
        style={{
          cursor: dragging ? 'grabbing' : 'grab',
          touchAction: 'none',
          backgroundColor: 'var(--oria-surface-canvas)',
          backgroundImage: checkerboard
            ? 'conic-gradient(var(--oria-border-subtle) 25%, transparent 0 50%, var(--oria-border-subtle) 0 75%, transparent 0)'
            : 'none',
          backgroundSize: '16px 16px',
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || !ready) return;
          const pane = event.currentTarget;
          drag.current = {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            left: pane.scrollLeft,
            top: pane.scrollTop,
          };
          pane.setPointerCapture?.(event.pointerId);
          setDragging(true);
          event.preventDefault();
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (!start || start.id !== event.pointerId) return;
          event.currentTarget.scrollLeft = start.left - (event.clientX - start.x);
          event.currentTarget.scrollTop = start.top - (event.clientY - start.y);
        }}
        onPointerUp={(event) => {
          if (drag.current?.id !== event.pointerId) return;
          drag.current = null;
          setDragging(false);
          event.currentTarget.releasePointerCapture?.(event.pointerId);
        }}
        onPointerCancel={() => {
          drag.current = null;
          setDragging(false);
        }}
        onLostPointerCapture={() => {
          drag.current = null;
          setDragging(false);
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            minWidth: '100%',
            minHeight: '100%',
            width: 'max-content',
            height: 'max-content',
            padding: 12,
            boxSizing: 'border-box',
          }}
        >
          <img
            ref={imageRef}
            data-oria-core-file-preview-image
            src={src}
            alt={label}
            title={label}
            draggable={false}
            onError={onError}
            onLoad={(event) => {
              setNatural({
                width: event.currentTarget.naturalWidth,
                height: event.currentTarget.naturalHeight,
              });
              measure();
            }}
            style={{
              display: 'block',
              flexShrink: 0,
              maxWidth: 'none',
              maxHeight: 'none',
              width: ready ? natural.width * scale : undefined,
              height: ready ? natural.height * scale : undefined,
            }}
          />
        </div>
      </div>
    </div>
  );
}

export function FilePreview({
  language,
  target,
  proposalReview,
  sessionId,
  sessionOwnershipPending = false,
  workspaceRoot,
  workspaceAvailable = true,
  onReload,
  onOpenPreview,
  onOpenInProjectPreview,
  onSendToAI,
  sourceOnly = false,
  watchFile = true,
}: FilePreviewProps) {
  // Live reload (official watch-driven right-rail semantics): watch the file
  // while this preview is open, reload on the matching change event, stop the
  // watch on unmount. Text rendering / empty / error states are untouched.
  const text = copy[language];
  const isBinary = target.previewKind === 'binary';
  const isHtml = !isBinary && target.language === 'html';
  const isSvg = !isBinary && (target.language === 'svg' || /\.svg(?:[?#]|$)/i.test(target.path));
  const isMarkdown =
    !isBinary && (target.language === 'markdown' || /\.md(?:own|x)?$/i.test(target.path));
  const isPdf = /\.pdf$/i.test(target.path);
  const isTabular = !isBinary && /\.(?:csv|tsv)$/i.test(target.path);
  const isRenderedMarkup = isHtml || isSvg || isMarkdown || isTabular;
  const renderedLabel = isTabular ? (language === 'zh' ? '表格' : 'Table') : text.rendered;
  const location = parseWorkspaceFileLink(target.source);
  const pathLocation = parseWorkspaceFileLink(target.path);
  const openLinkedPreview = onOpenPreview
    ? (value: string) => {
        if (isHttpOrHttpsUrl(value)) {
          onOpenPreview(value);
          return;
        }
        const file = parseWorkspaceFileLink(value);
        const directory = pathLocation.path.replace(/[^/\\]+$/, '');
        onOpenPreview(`${resolveArtifactPath(file.path, directory)}${file.fragment}`);
      }
    : undefined;
  const lineStart = location.lineStart ?? pathLocation.lineStart;
  const lineEnd = location.lineEnd ?? pathLocation.lineEnd;
  const [mode, setMode] = useState<'rendered' | 'source'>(() =>
    lineStart || target.truncated ? 'source' : 'rendered'
  );
  const editorKey = oriaCoreFileEditorKey(sessionId, workspaceRoot, pathLocation.path);
  const comments = useDocumentComments(editorKey);
  const decision = useOriaCoreProposalDecision(proposalReview, editorKey);
  const sendFeedback =
    onSendToAI ??
    (sessionId
      ? (summary: string) => {
          dispatchComposerDiagnostic({ sessionId, summary });
        }
      : undefined);
  const draft = useOriaCoreFileEditor(editorKey, target.content);
  const [dismissedSaveError, setDismissedSaveError] = useState<string | null>(null);
  useEffect(() => {
    setDismissedSaveError(null);
  }, [editorKey]);
  const canEdit = Boolean(
    sessionId &&
    workspaceAvailable &&
    !target.virtual &&
    !isBinary &&
    !target.truncated &&
    target.utf8Valid !== false &&
    isEditableWorkspacePath(pathLocation.path, workspaceRoot)
  );
  const editing = canEdit && draft.editing;
  const content = canEdit ? draft.content : target.content;
  const [wordWrap, setWordWrap] = useState(false);
  const [splitPreview, setSplitPreview] = useState(false);
  const [drawer, setDrawer] = useState<{ scope: string; directory?: string } | null>(null);
  const drawerId = useId();
  const drawerScope = oriaCoreFileEditorKey(sessionId, workspaceRoot, '');
  const drawerOpen = drawer?.scope === drawerScope;
  const setDraftEditing = draft.setEditing;
  useEffect(() => {
    const navigation = drawerNavigation.get(drawerScope);
    if (navigation?.destination !== editorKey) return;
    clearTimeout(navigation.timeout);
    drawerNavigation.delete(drawerScope);
    setDrawer({ scope: drawerScope, directory: navigation.directory });
    if (navigation.editing && canEdit && !editing) setDraftEditing(true);
  }, [drawerScope, editorKey, canEdit, editing, setDraftEditing]);
  const sourceRef = useRef<HTMLPreElement | null>(null);
  const editorRef = useRef<EditorView | null>(null);
  const sourceScroll = useRef({ top: 0, left: 0 });
  const [selectedLines, setSelectedLines] = useState<{
    anchor: number;
    start: number;
    end: number;
  } | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const [narrowPane, setNarrowPane] = useState(false);
  const [menuFile, setMenuFile] = useState<string | null>(null);
  const menuOpen = menuFile === editorKey;
  // Keep the popover mounted if the split finishes expanding during a click.
  const compactTools = narrowPane || menuOpen;
  const pathRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const path = pathRef.current;
    if (!path || compactTools) return;
    // The filename takes priority over the start of a long directory path.
    const alignEnd = () => {
      path.scrollLeft = path.scrollWidth;
    };
    alignEnd();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(alignEnd);
    observer.observe(path);
    return () => observer.disconnect();
  }, [compactTools, editorKey]);
  useLayoutEffect(() => {
    const pane = previewRef.current;
    if (!pane) return;
    // Split panes can be resized without changing the application window.
    const update = (width: number) => {
      if (width > 0) setNarrowPane(width < (language === 'zh' ? 630 : 720));
    };
    update(pane.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) update(entry.contentRect.width);
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, [language]);

  const searchRef = useRef<HTMLInputElement | null>(null);
  const goToLineRef = useRef<HTMLInputElement | null>(null);
  const jumpToken = useRef(0);
  const [lineInput, setLineInput] = useState<string | null>(null);
  const goToLineOpen = lineInput !== null;
  const [lineRequest, setLineRequest] = useState<{
    key: string;
    line: number;
    token: number;
    editing: boolean;
  } | null>(null);
  const activeKeyRef = useRef(editorKey);
  activeKeyRef.current = editorKey;
  const mountedRef = useRef(false);
  const [copiedKeys, setCopiedKeys] = useState<Partial<Record<CopyAction, string>>>({});
  const copyTimeouts = useRef<Partial<Record<CopyAction, ReturnType<typeof setTimeout>>>>({});
  useEffect(() => {
    mountedRef.current = true;
    const timeouts = copyTimeouts.current;
    return () => {
      mountedRef.current = false;
      Object.values(timeouts).forEach((timeout) => clearTimeout(timeout));
    };
  }, []);
  const [savedToast, setSavedToast] = useState<{ key: string; id: number } | null>(null);
  const [searchMode, setSearchMode] = useState<'find' | 'replace' | null>(null);
  const searchOpen = searchMode !== null;
  const replaceOpen = editing && searchMode === 'replace';
  const [replacement, setReplacement] = useState('');
  const [query, setQuery] = useState('');
  const [matchIndex, setMatchIndex] = useState(0);
  const matches = useMemo(() => {
    if (!searchOpen || !query) return [];
    // CodeMirror uses LF offsets even when the draft was opened with CRLF.
    return findLiteralMatches(editing ? content.replace(/\r\n?/g, '\n') : content, query);
  }, [content, editing, query, searchOpen]);
  const currentMatchIndex = matches.length
    ? ((matchIndex % matches.length) + matches.length) % matches.length
    : 0;
  const currentMatch = matches[currentMatchIndex];
  const lines = useMemo(() => content.split(/\r?\n/), [content]);
  const lineOffsets = useMemo(
    () => [0, ...[...content.matchAll(/\n/g)].map((match) => match.index! + 1)],
    [content]
  );
  useEffect(() => {
    setSearchMode(null);
    setQuery('');
    setReplacement('');
    setMatchIndex(0);
    setSavedToast(null);
    setSelectedLines(null);
    setLineInput(null);
    setLineRequest(null);
    sourceScroll.current = { top: 0, left: 0 };
  }, [editorKey]);
  useEffect(() => {
    if (!searchMode) return;
    searchRef.current?.focus();
    searchRef.current?.select();
  }, [searchMode]);
  useEffect(() => {
    if (goToLineOpen) goToLineRef.current?.focus();
  }, [goToLineOpen]);
  // Re-resolve dirty files too: the draft store keeps their buffer and records the conflict.
  usePreviewFileWatch(onReload && watchFile && !target.virtual ? target.path : null, () =>
    onReload?.()
  );
  const save = async () => {
    if (!canEdit) return;
    setDismissedSaveError(null);
    const key = editorKey;
    const saved = await draft.save(async (buffer) => {
      const write = window.electronAPI?.filesystem?.writeFile;
      if (!write) throw new Error(language === 'zh' ? '无法保存文件。' : 'Unable to save file.');
      return write(pathLocation.path, buffer, sessionId);
    });
    if (saved && mountedRef.current && activeKeyRef.current === key) {
      setSavedToast((previous) => ({ key, id: (previous?.id ?? 0) + 1 }));
      onReload?.();
    }
  };
  const openSearch = (nextMode: 'find' | 'replace') => {
    setLineInput(null);
    setSearchMode(nextMode);
    setMode('source');
    searchRef.current?.focus();
    searchRef.current?.select();
  };
  const focusPreviewContent = () => {
    if (editing) editorRef.current?.focus();
    else previewRef.current?.focus();
  };
  const closeSearch = () => {
    setSearchMode(null);
    focusPreviewContent();
  };
  const replaceMatches = (all: boolean) => {
    const editor = editorRef.current;
    if (!replaceOpen || !editor || !currentMatch) return;
    editor.dispatch({
      changes: (all ? matches : [currentMatch]).map(({ start, end }) => ({
        from: start,
        to: end,
        insert: replacement,
      })),
    });
    const nextIndex = all
      ? 0
      : findLiteralMatches(editor.state.doc.toString(), query).findIndex(
          ({ start }) => start >= currentMatch.start + replacement.length
        );
    setMatchIndex(Math.max(0, nextIndex));
  };
  const jumpToLine = () => {
    if (lineInput === null || !/^-?\d+$/.test(lineInput.trim())) return;
    const line = Number(lineInput);
    if (!Number.isFinite(line)) return;
    setLineInput(null);
    setSearchMode(null);
    if (!editing) setMode('source');
    setLineRequest({ key: editorKey, line, token: ++jumpToken.current, editing });
  };
  const setEditing = (value: boolean) => {
    if (value !== editing) setLineRequest(null);
    if (!value && replaceOpen) setSearchMode(null);
    setDraftEditing(value);
  };
  const renderSearchText = (value: string, start: number) => {
    if (!matches.length) return value;
    const end = start + value.length;
    const pieces = [];
    let cursor = 0;
    matches.forEach((match, index) => {
      if (match.start >= end || match.end <= start) return;
      const from = Math.max(start, match.start) - start;
      const to = Math.min(end, match.end) - start;
      if (from > cursor) pieces.push(value.slice(cursor, from));
      pieces.push(
        <mark
          key={index}
          data-search-match={index}
          data-search-current={index === currentMatchIndex || undefined}
          className={
            index === currentMatchIndex
              ? 'bg-accent/30 text-text-100 outline outline-1 outline-accent'
              : 'bg-warning/20 text-text-100'
          }
        >
          {value.slice(from, to)}
        </mark>
      );
      cursor = to;
    });
    if (cursor < value.length) pieces.push(value.slice(cursor));
    return pieces.length ? pieces : value;
  };
  const syntaxLanguage =
    target.language === 'text' ? (target.path.split('.').at(-1) ?? 'text') : target.language;
  const [syntax, setSyntax] = useState<{
    content: string;
    language: string;
    lines: PreviewCodeToken[][];
  } | null>(null);
  useEffect(() => {
    if (isBinary || editing) return;
    let cancelled = false;
    void highlightPreviewLines(content, syntaxLanguage).then((tokens) => {
      if (!cancelled)
        setSyntax(tokens ? { content, language: syntaxLanguage, lines: tokens } : null);
    });
    return () => {
      cancelled = true;
    };
  }, [content, syntaxLanguage, isBinary, editing]);
  const tokenLines =
    syntax?.content === content && syntax.language === syntaxLanguage ? syntax.lines : null;
  const [actionError, setActionError] = useState<string | null>(null);
  useEffect(() => {
    setActionError(null);
  }, [editorKey]);
  // Include room for the shared 12px padding and divider, even at 3+ digits.
  const gutterWidth = `${Math.max(3, String(lines.length).length) + 3}ch`;
  const normalizedPath = pathLocation.path.replaceAll('\\', '/');
  const normalizedRoot = workspaceRoot?.replaceAll('\\', '/').replace(/\/+$/, '');
  const parentDirectory = normalizedPath.replace(/[^/]*$/, '').replace(/([^/:])\/$/, '$1');
  const drawerDirectory =
    drawerOpen && drawer.directory && isEditableWorkspacePath(normalizedPath, drawer.directory)
      ? drawer.directory
      : undefined;
  const drawerRoot =
    workspaceAvailable && !target.virtual
      ? drawerDirectory || workspaceRoot || parentDirectory
      : null;
  const canOpenDrawer = Boolean(drawerRoot && sessionId && onOpenPreview);
  const openDrawerFile = (path: string) => {
    const previous = drawerNavigation.get(drawerScope);
    if (previous) {
      clearTimeout(previous.timeout);
      drawerNavigation.delete(drawerScope);
    }
    const destination = oriaCoreFileEditorKey(
      sessionId,
      workspaceRoot,
      parseWorkspaceFileLink(path).path
    );
    if (destination !== editorKey) {
      drawerNavigation.set(drawerScope, {
        destination,
        editing,
        directory: drawerDirectory,
        timeout: setTimeout(() => drawerNavigation.delete(drawerScope), 30_000),
      });
    }
    return onOpenPreview?.(path);
  };
  const insideWorkspace = isEditableWorkspacePath(normalizedPath, workspaceRoot);
  const breadcrumbOffset =
    insideWorkspace && normalizedRoot ? normalizedRoot.lastIndexOf('/') + 1 : 0;
  const breadcrumbPath = target.virtual ? target.label : normalizedPath.slice(breadcrumbOffset);
  const breadcrumbs = Array.from(breadcrumbPath.matchAll(/[^/]+/g), (part) => ({
    label: part[0],
    path: normalizedPath
      .slice(0, breadcrumbOffset + part.index! + part[0].length)
      .replace(/^([a-z]:)$/i, '$1/'),
  }));
  useEffect(() => {
    setMode(lineStart || target.truncated ? 'source' : 'rendered');
  }, [target.path, target.source, target.truncated, lineStart]);

  // F6 binary-read bridge: raster images are read through
  // `filesystem:readFileDataUrl` (workspace-scoped, size-budgeted in main)
  // instead of the text path. Fail-closed: a missing bridge, a refused read
  // (outside workspace, oversize, unreadable) or a thrown error falls back
  // to the existing binary/text/empty states below.
  const isRasterImage = !isSvg && isRasterImagePath(target.path);
  const [imagePreview, setImagePreview] = useState<{ key: string; src: string } | null>(null);
  const imageDataUrl = imagePreview?.key === editorKey ? imagePreview.src : null;

  useEffect(() => {
    if (!isRasterImage) return;
    let cancelled = false;
    setImagePreview(null);
    const readFileDataUrl =
      typeof window !== 'undefined' ? window.electronAPI?.filesystem?.readFileDataUrl : undefined;
    if (!readFileDataUrl) return;
    readFileDataUrl(target.path, sessionId)
      .then((result) => {
        // A refused read (outside workspace, oversize, unreadable) or a
        // thrown error leaves imageDataUrl null — the render below falls
        // back to the existing binary/text/empty states.
        if (!cancelled && result?.ok && result.dataUrl) {
          setImagePreview({ key: editorKey, src: result.dataUrl });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isRasterImage, target.path, sessionId, editorKey]);
  const showRendered = !sourceOnly && !editing && isRenderedMarkup && mode === 'rendered';

  // Single-file rendered preview is sandboxed (`srcDoc` + no same-directory
  // resource access): images/styles referenced by the document resolve
  // relative to the sandbox, not the file's folder, so they cannot load here.
  // This notice makes that limitation understandable and offers the existing
  // built-in project preview (server-authorized `preferBrowser` local-project
  // preview) as the explicit entry — never by relaxing sandbox or CSP.
  const projectPreviewNoticeId = useId();
  const requestProjectPreview = useCallback(() => {
    if (!onOpenInProjectPreview) return;
    onOpenInProjectPreview(pathLocation.path);
  }, [onOpenInProjectPreview, pathLocation.path]);
  const projectPreviewUnavailable = !onOpenInProjectPreview || !workspaceAvailable;
  const projectPreviewHint =
    showRendered && isRenderedMarkup
      ? text.projectPreviewHintRendered
      : text.projectPreviewHintSource;
  // Only HTML/SVG actually reference same-directory images/styles that a
  // single-file sandboxed render cannot load — the hint is about that gap.
  const projectPreviewRelevant = isHtml || isSvg;
  const showProjectPreviewHint = !target.virtual && projectPreviewRelevant && !proposalReview;
  useEffect(() => {
    if (!currentMatch || !searchOpen) return;
    if (editing) {
      const editor = editorRef.current;
      editor?.dispatch({
        selection: { anchor: currentMatch.start, head: currentMatch.end },
        effects: EditorView.scrollIntoView(currentMatch.start, { y: 'center' }),
      });
    } else {
      sourceRef.current
        ?.querySelector('[data-search-current]')
        ?.scrollIntoView?.({ block: 'center' });
    }
  }, [currentMatch, editing, searchOpen, content]);
  useEffect(() => {
    if (editing || !sourceRef.current) return;
    sourceRef.current.scrollTop = sourceScroll.current.top;
    sourceRef.current.scrollLeft = sourceScroll.current.left;
  }, [editing, editorKey]);
  useEffect(() => {
    if (!lineStart || showRendered || isBinary) return;
    sourceRef.current
      ?.querySelector(`[data-line-number="${lineStart}"]`)
      ?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [lineStart, lineEnd, target.path, target.content, showRendered, isBinary]);
  useEffect(() => {
    if (!lineRequest || lineRequest.key !== editorKey || lineRequest.editing || !sourceRef.current)
      return;
    const line = Math.max(1, Math.min(lines.length, lineRequest.line));
    sourceRef.current
      .querySelector(`[data-line-number="${line}"]`)
      ?.scrollIntoView?.({ block: 'center' });
    previewRef.current?.focus({ preventScroll: true });
    setLineRequest(null);
  }, [editorKey, lineRequest, lines.length, showRendered]);
  const sanitizedSvg = useMemo(
    () => (isSvg && showRendered ? sanitizeSvgPreview(content) : null),
    [isSvg, showRendered, content]
  );

  const copyPreviewText = async (action: CopyAction, value: string) => {
    const clipboardBridge = window.electronAPI?.writeClipboard;
    const bridgeResult = clipboardBridge
      ? await clipboardBridge(value).catch(() => undefined)
      : undefined;
    const succeeded = bridgeResult?.ok || (await copyText(value));
    if (!succeeded || !mountedRef.current || activeKeyRef.current !== editorKey) return;
    setCopiedKeys((previous) => ({ ...previous, [action]: editorKey }));
    clearTimeout(copyTimeouts.current[action]);
    copyTimeouts.current[action] = setTimeout(() => {
      setCopiedKeys((previous) => ({ ...previous, [action]: undefined }));
    }, 1500);
  };
  const openDrawerTerminal = (directory: string) => {
    if (!sessionId || hasControlCharacter(directory)) return;
    const windows = navigator.platform.startsWith('Win');
    const path = quotePathForShell(directory, windows ? 'powershell' : 'sh');
    if (path) {
      dispatchTerminalCommand({
        sessionId,
        command: windows ? `Set-Location -LiteralPath ${path}` : `cd -- ${path}`,
      });
    }
  };
  const canReference = !target.virtual && Boolean(sendFeedback);
  const referenceInChat = async () => {
    const view = editing ? editorRef.current : null;
    const selection = view?.state.selection.main;
    const start =
      view && selection
        ? view.state.doc.lineAt(selection.from).number
        : (selectedLines?.start ?? lineStart);
    const end =
      view && selection
        ? view.state.doc.lineAt(
            selection.empty || selection.to === view.state.doc.length
              ? selection.to
              : selection.to - 1
          ).number
        : (selectedLines?.end ?? lineEnd ?? start);
    try {
      await sendFeedback?.(`@${pathLocation.path}${start ? `:${start}-${end}` : ''}`);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  };
  const canOpenDefault = !target.virtual && !proposalReview;
  const defaultOpenError =
    language === 'zh'
      ? '无法用默认应用打开此文件，请重试。'
      : 'Could not open this file with the default app. Try again.';
  const openDefault = () => {
    const key = editorKey;
    setActionError(null);
    void openWithDefaultApp(target.path, language, sessionId)
      .then((result) => {
        if (!mountedRef.current || activeKeyRef.current !== key || result.ok) return;
        setActionError(
          result.code === 'missing' || result.code === 'outside-workspace'
            ? localizePathAccessError(language, result, 'open')
            : defaultOpenError
        );
      })
      .catch(() => {
        if (mountedRef.current && activeKeyRef.current === key) setActionError(defaultOpenError);
      });
  };
  const openInEditor = async () => {
    const key = editorKey;
    const message =
      language === 'zh' ? '无法在编辑器中打开此文件。' : 'Could not open this file in the editor.';
    try {
      const result = await window.electronAPI?.filesystem?.openInEditor?.(
        target.path,
        'auto',
        sessionId
      );
      if (mountedRef.current && activeKeyRef.current === key) {
        setActionError(result?.ok ? null : message);
      }
    } catch {
      if (mountedRef.current && activeKeyRef.current === key) setActionError(message);
    }
  };
  const reveal = async () => {
    const key = editorKey;
    const message =
      language === 'zh' ? '无法在文件夹中显示此文件。' : 'Could not show this file in its folder.';
    try {
      const result = await window.electronAPI?.showItemInFolder?.(target.path, sessionId);
      if (!mountedRef.current || activeKeyRef.current !== key) return;
      setActionError(
        result && typeof result === 'object' && 'ok' in result && !result.ok
          ? localizePathAccessError(
              language,
              { ok: false, code: 'code' in result ? String(result.code) : undefined },
              'reveal'
            )
          : null
      );
    } catch {
      if (mountedRef.current && activeKeyRef.current === key) setActionError(message);
    }
  };

  const proposalFooter = decision.active && (
    <ProposalReviewFooter>
      <DocumentReviewActions
        language={language}
        comments={comments}
        path={target.label}
        onProceed={decision.proceed}
        proceedLabel={decision.proceedLabel(language)}
        onSend={decision.revise}
        disabled={decision.disabled}
      />
    </ProposalReviewFooter>
  );

  const renderMarkdown = (split: boolean) => (
    <article
      aria-label={split ? text.splitPreview : undefined}
      className={`min-h-0 min-w-0 flex-1 overflow-auto px-5 py-4 ${split ? 'basis-0 border-l border-border-subtle' : ''}`}
    >
      {!split && <ProposalOptionPicker language={language} review={proposalReview} />}
      <CommentableMarkdown
        documentKey={editorKey}
        comments={comments}
        enabled={!proposalReview || decision.active}
        content={content}
        language={language}
        sessionId={sessionId}
        allowProposals={false}
        onOpenFile={openLinkedPreview}
        onNavigateWorkspace={
          openLinkedPreview
            ? (navigation) => {
                if (navigation.view === 'preview' && navigation.previewUrl)
                  openLinkedPreview(navigation.previewUrl);
                else if (navigation.artifact?.type === 'file')
                  openLinkedPreview(navigation.artifact.path);
              }
            : undefined
        }
        rootClassName="text-[14.5px] leading-7 text-text-200"
      />
    </article>
  );

  const secondaryButtonClass = compactTools
    ? 'flex h-8 shrink-0 items-center gap-2 rounded-md px-2 text-text-200 hover:bg-control-hover aria-pressed:bg-control-active'
    : toolbarButtonClass;
  const secondaryActions = (
    <>
      {canReference && (
        <button
          type="button"
          aria-label={text.reference}
          aria-keyshortcuts="Meta+L Control+L"
          title={`${text.reference} (⌘L)`}
          onClick={() => void referenceInChat()}
          className={secondaryButtonClass}
        >
          <AtSign size={13} aria-hidden />
          {compactTools && text.reference}
        </button>
      )}
      {!target.virtual && !proposalReview ? (
        <button
          type="button"
          data-oria-core-file-preview-copy-path
          title={text.copyPath}
          aria-label={text.copyPath}
          onClick={() => void copyPreviewText('path', pathLocation.path)}
          className={secondaryButtonClass}
        >
          {copiedKeys.path === editorKey ? <Check size={12} /> : <Link2 size={12} />}
          {compactTools && text.copyPath}
        </button>
      ) : null}
      {!isBinary && !isPdf && !showRendered && (
        <button
          type="button"
          aria-label={text.wordWrap}
          aria-pressed={wordWrap}
          title={text.wordWrap}
          onClick={() => setWordWrap((wrap) => !wrap)}
          className={secondaryButtonClass}
        >
          <WrapText size={13} aria-hidden />
          {compactTools && text.wordWrap}
        </button>
      )}

      {editing && isMarkdown && (
        <button
          type="button"
          aria-label={text.splitPreview}
          aria-pressed={splitPreview}
          title={text.splitPreview}
          onClick={() => setSplitPreview((split) => !split)}
          className={secondaryButtonClass}
        >
          <Columns2 size={13} aria-hidden />
          {compactTools && text.splitPreview}
        </button>
      )}
      {editing && (
        <button
          type="button"
          aria-label={text.findReplace}
          aria-expanded={replaceOpen}
          aria-keyshortcuts="Meta+H Control+H"
          title={`${text.findReplace} (⌘H / Ctrl+H)`}
          onClick={() => (replaceOpen ? closeSearch() : openSearch('replace'))}
          className={secondaryButtonClass}
        >
          <Replace size={13} aria-hidden />
          {compactTools && text.findReplace}
        </button>
      )}
      {isRenderedMarkup && !editing && !sourceOnly ? (
        <div
          role="group"
          aria-label={tLang(language, 'oriaCore.previewMode')}
          className="flex shrink-0 items-center rounded-md border border-[var(--oria-border-hairline)] [&>button]:flex-1 [&>button]:justify-center"
        >
          <button
            type="button"
            data-oria-core-file-preview-mode="rendered"
            aria-pressed={showRendered}
            onClick={() => setMode('rendered')}
            title={renderedLabel}
            className={`flex h-6 items-center gap-1 rounded-l-md px-2 text-xs ${
              showRendered ? 'bg-control-active text-text-100' : 'text-text-400 hover:text-text-100'
            }`}
          >
            <Eye size={11} />
            {renderedLabel}
          </button>
          <button
            type="button"
            data-oria-core-file-preview-mode="source"
            aria-pressed={!showRendered}
            onClick={() => setMode('source')}
            title={text.source}
            className={`flex h-6 items-center gap-1 rounded-r-md px-2 text-xs ${
              !showRendered
                ? 'bg-control-active text-text-100'
                : 'text-text-400 hover:text-text-100'
            }`}
          >
            <Code size={11} />
            {text.source}
          </button>
        </div>
      ) : null}
      {!isBinary && !proposalReview ? (
        <button
          type="button"
          data-oria-core-file-preview-copy
          onClick={() => void copyPreviewText('content', content)}
          title={text.copyContent}
          aria-label={text.copyContent}
          className={secondaryButtonClass}
        >
          {copiedKeys.content === editorKey ? <Check size={12} /> : <Copy size={12} />}
          {compactTools && text.copyContent}
        </button>
      ) : null}
      {!target.virtual && !proposalReview ? (
        <button
          type="button"
          data-oria-core-file-preview-open-editor
          onClick={openInEditor}
          title={text.openInEditor}
          aria-label={text.openInEditor}
          className={secondaryButtonClass}
        >
          <ExternalLink size={12} />
          {compactTools && text.openInEditor}
        </button>
      ) : null}
      {!target.virtual && !proposalReview ? (
        <button
          type="button"
          data-oria-core-file-preview-reveal
          onClick={reveal}
          title={text.reveal}
          aria-label={text.reveal}
          className={secondaryButtonClass}
        >
          <FolderOpen size={12} />
          {compactTools && text.reveal}
        </button>
      ) : null}
    </>
  );
  const hasSecondaryActions =
    canReference || canOpenDefault || (!isBinary && (!proposalReview || !isPdf));
  return (
    <div
      ref={previewRef}
      data-oria-core-file-preview
      tabIndex={0}
      onKeyDownCapture={(event) => {
        if (
          !editing ||
          !(event.metaKey || event.ctrlKey) ||
          event.altKey ||
          event.shiftKey ||
          event.nativeEvent.isComposing ||
          event.key.toLowerCase() !== 'h' ||
          (event.target as HTMLElement).closest('[data-oria-core-file-drawer]')
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        openSearch('replace');
      }}
      onKeyDown={(event) => {
        if ((event.target as HTMLElement).closest('[data-oria-core-file-drawer]')) return;
        if ((event.metaKey || event.ctrlKey) && !event.altKey) {
          const key = event.key.toLowerCase();
          if (key === 'f' && !isBinary) {
            event.preventDefault();
            event.stopPropagation();
            openSearch('find');
          }
          if (key === 'g' && !isBinary && !isPdf) {
            event.preventDefault();
            event.stopPropagation();
            setSearchMode(null);
            setLineInput('');
            goToLineRef.current?.focus();
          }
          if (key === 's' && canEdit) {
            event.preventDefault();
            event.stopPropagation();
            void save();
          }
          if (key === 'l' && canReference) {
            event.preventDefault();
            event.stopPropagation();
            void referenceInChat();
          }
        }
        if (
          event.key === 'e' &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          canEdit &&
          !editing &&
          !(event.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')
        ) {
          event.preventDefault();
          setEditing(true);
        }
        if (event.key === 'Escape') {
          if (goToLineOpen) {
            event.preventDefault();
            event.stopPropagation();
            setLineInput(null);
            focusPreviewContent();
          } else if (searchOpen) {
            event.preventDefault();
            event.stopPropagation();
            closeSearch();
          } else if (editing) {
            event.preventDefault();
            setEditing(false);
            previewRef.current?.focus();
          }
        }
      }}
      className="flex h-full min-h-0 flex-col overflow-hidden outline-none"
    >
      <div
        data-oria-core-file-toolbar
        className="flex h-[38px] shrink-0 items-center gap-1 whitespace-nowrap border-b border-[var(--oria-border-hairline)] px-2.5"
      >
        {canOpenDrawer && (
          <button
            type="button"
            aria-label={text.fileTree}
            aria-expanded={drawerOpen}
            aria-controls={drawerOpen ? drawerId : undefined}
            title={text.fileTree}
            onClick={() => setDrawer(drawerOpen ? null : { scope: drawerScope })}
            className={toolbarButtonClass}
          >
            <PanelLeft size={13} aria-hidden />
          </button>
        )}
        <div className="min-w-0 flex-1">
          <nav
            aria-label={text.path}
            title={pathLocation.path}
            ref={pathRef}
            data-oria-core-file-breadcrumb
            className="flex min-w-0 items-center gap-1 overflow-x-auto whitespace-nowrap text-xs text-text-500 scrollbar-hide"
          >
            {compactTools ? (
              <span aria-current="page" className="truncate font-medium text-text-200">
                {breadcrumbs.at(-1)?.label || target.label}
              </span>
            ) : (
              breadcrumbs.map((part, index) => {
                const isFile = index === breadcrumbs.length - 1;
                const canBrowse =
                  !isFile &&
                  canOpenDrawer &&
                  (!workspaceRoot || insideWorkspace) &&
                  !/^\/\/[^/]+$/.test(part.path) &&
                  isEditableWorkspacePath(normalizedPath, part.path);
                return (
                  <span key={index} className="flex shrink-0 items-center gap-1">
                    {index > 0 ? <ChevronRight size={11} aria-hidden /> : null}
                    {canBrowse ? (
                      <button
                        type="button"
                        title={part.path}
                        aria-controls={drawerOpen ? drawerId : undefined}
                        aria-expanded={drawerOpen && drawerRoot === part.path}
                        onClick={() => setDrawer({ scope: drawerScope, directory: part.path })}
                        className="rounded px-0.5 hover:bg-control-hover hover:text-text-100 aria-expanded:text-text-100"
                      >
                        {part.label}
                      </button>
                    ) : (
                      <span
                        className={isFile ? 'font-medium text-text-200' : ''}
                        aria-current={isFile ? 'page' : undefined}
                      >
                        {part.label}
                      </span>
                    )}
                  </span>
                );
              })
            )}
          </nav>
        </div>
        {canEdit ? (
          <>
            {draft.dirty ? (
              <span
                role="img"
                aria-label={text.unsaved}
                title={text.unsaved}
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
              />
            ) : null}
            <div
              role="group"
              aria-label={text.editor}
              className="flex shrink-0 items-center rounded-md border border-[var(--oria-border-hairline)]"
            >
              {(compactTools ? [!editing] : [false, true]).map((edit) => (
                <button
                  key={String(edit)}
                  type="button"
                  aria-pressed={editing === edit}
                  onClick={() => setEditing(edit)}
                  className={`h-6 px-2 text-xs ${editing === edit ? 'bg-control-active text-text-100' : 'text-text-400 hover:text-text-100'}`}
                >
                  {edit ? text.edit : text.view}
                </button>
              ))}
            </div>
            {(editing || draft.dirty) && (
              <button
                type="button"
                title={text.save}
                aria-label={draft.saving ? text.saving : text.save}
                disabled={!draft.dirty || draft.saving}
                onClick={() => void save()}
                className={`${toolbarButtonClass} disabled:opacity-40`}
              >
                <Save size={12} />
              </button>
            )}
          </>
        ) : null}

        {!compactTools && secondaryActions}
        {!isBinary && !proposalReview ? (
          <button
            type="button"
            title={text.find}
            aria-label={text.find}
            onClick={() => openSearch('find')}
            className={toolbarButtonClass}
          >
            <Search size={12} />
          </button>
        ) : null}
        {canOpenDefault ? (
          <button
            type="button"
            data-oria-core-file-preview-open
            onClick={openDefault}
            title={text.openDefault}
            aria-label={text.openDefault}
            className={toolbarButtonClass}
          >
            <ArrowUpRight size={12} />
          </button>
        ) : null}
        {compactTools && hasSecondaryActions && (
          <FileActionsPopover
            key={editorKey}
            label={text.more}
            open={menuOpen}
            setOpen={(show) => setMenuFile(show ? editorKey : null)}
          >
            {secondaryActions}
          </FileActionsPopover>
        )}
      </div>
      {showProjectPreviewHint && (
        <div
          data-oria-core-file-preview-project-hint
          id={projectPreviewNoticeId}
          role="note"
          className="flex shrink-0 items-center gap-2 border-b border-[var(--oria-border-hairline)] bg-control/40 px-3 py-1.5 text-xs leading-5 text-text-300"
        >
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{projectPreviewHint}</span>
          {projectPreviewUnavailable ? (
            <span
              data-oria-core-file-preview-project-unavailable
              className="shrink-0 text-text-500"
            >
              {text.projectPreviewUnavailable}
            </span>
          ) : (
            <button
              type="button"
              data-oria-core-file-preview-open-project
              onClick={requestProjectPreview}
              className="flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--oria-border-hairline)] bg-control px-2 text-text-100 hover:bg-control-hover"
            >
              <Globe size={12} aria-hidden />
              {text.projectPreview}
            </button>
          )}
        </div>
      )}
      {!proposalReview && isMarkdown && comments.items.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-b border-[var(--oria-border-hairline)] px-2.5 py-1">
          <DocumentReviewActions
            language={language}
            comments={comments}
            path={target.virtual ? target.label : pathLocation.path}
            onSend={sendFeedback}
          />
        </div>
      )}
      {goToLineOpen && (
        <form
          aria-label={text.goToLine}
          onSubmit={(event) => {
            event.preventDefault();
            jumpToLine();
          }}
          className="flex shrink-0 items-center justify-end gap-2 border-b border-border-subtle px-3 py-1.5"
        >
          <input
            ref={goToLineRef}
            aria-label={text.goToLine}
            placeholder={text.goToLine}
            inputMode="numeric"
            value={lineInput}
            onChange={(event) => setLineInput(event.target.value)}
            className="w-36 rounded border border-border-subtle bg-control px-2 py-1 text-xs text-text-200 outline-none focus:border-accent"
          />
          <button
            type="submit"
            disabled={!/^-?\d+$/.test(lineInput.trim())}
            className="rounded px-2 py-1 text-xs text-text-200 hover:bg-control-hover disabled:opacity-40"
          >
            {text.jump}
          </button>
        </form>
      )}
      {(comments.error || decision.error) && (
        <div role="alert" className="shrink-0 px-3 py-1 text-xs text-danger">
          {formatOriaCoreComposerError(comments.error || decision.error || '', language)}
        </div>
      )}
      {searchOpen && !isBinary ? (
        <div
          role="search"
          aria-label={replaceOpen ? text.findReplace : text.find}
          className="grid shrink-0 gap-1.5 border-b border-border-subtle px-3 py-1.5"
        >
          <div className="flex items-center gap-2">
            <input
              ref={searchRef}
              type="search"
              aria-label={text.find}
              placeholder={text.find}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setMatchIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  setMatchIndex((index) => index + (event.shiftKey ? -1 : 1));
                }
              }}
              className={searchInputClass}
            />
            <span aria-live="polite" className="shrink-0 text-[11px] tabular-nums text-text-500">
              {matches.length ? currentMatchIndex + 1 : 0} / {matches.length}
            </span>
            <button
              type="button"
              aria-label={text.previous}
              title={text.previous}
              disabled={!matches.length}
              onClick={() => setMatchIndex((index) => index - 1)}
              className="text-text-400 hover:text-text-100 disabled:opacity-40"
            >
              <ArrowUp size={13} />
            </button>
            <button
              type="button"
              aria-label={text.next}
              title={text.next}
              disabled={!matches.length}
              onClick={() => setMatchIndex((index) => index + 1)}
              className="text-text-400 hover:text-text-100 disabled:opacity-40"
            >
              <ArrowDown size={13} />
            </button>
            <button
              type="button"
              aria-label={text.closeFind}
              title={text.closeFind}
              onClick={closeSearch}
              className="text-text-400 hover:text-text-100"
            >
              <X size={13} />
            </button>
          </div>
          {replaceOpen && (
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                replaceMatches(false);
              }}
            >
              <input
                aria-label={text.replaceWith}
                placeholder={text.replaceWith}
                value={replacement}
                onChange={(event) => setReplacement(event.target.value)}
                className={searchInputClass}
              />
              <button
                type="submit"
                disabled={!matches.length}
                className="shrink-0 rounded px-2 py-1 text-xs text-accent hover:bg-accent/10 disabled:opacity-40"
              >
                {text.replace}
              </button>
              <button
                type="button"
                disabled={!matches.length}
                onClick={() => replaceMatches(true)}
                className="shrink-0 rounded px-2 py-1 text-xs text-accent hover:bg-accent/10 disabled:opacity-40"
              >
                {text.replaceAll}
              </button>
            </form>
          )}
        </div>
      ) : null}
      {canEdit && draft.diskChanged ? (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 px-3 py-1.5 text-xs text-warning"
        >
          <span className="min-w-0 flex-1">{text.diskChanged}</span>
          <button
            type="button"
            disabled={draft.saving}
            onClick={draft.reloadFromDisk}
            className="shrink-0 rounded px-2 py-1 hover:bg-control-hover disabled:opacity-40"
          >
            {text.reloadDisk}
          </button>
          <button
            type="button"
            disabled={draft.saving}
            onClick={() => void save()}
            className="shrink-0 rounded px-2 py-1 hover:bg-control-hover disabled:opacity-40"
          >
            {text.overwrite}
          </button>
        </div>
      ) : null}
      {canEdit && draft.error && dismissedSaveError !== draft.error ? (
        <PreviewErrorNotice
          language={language}
          message={
            language === 'zh' ? '暂时无法保存文件，请重试。' : 'Could not save the file. Try again.'
          }
          onDismiss={() => setDismissedSaveError(draft.error)}
        />
      ) : null}
      {savedToast?.key === editorKey ? (
        <Toast
          key={savedToast.id}
          message={text.saved}
          type="success"
          onClose={() => setSavedToast(null)}
        />
      ) : null}
      {actionError ? (
        <PreviewErrorNotice
          language={language}
          message={actionError}
          onDismiss={() => setActionError(null)}
        />
      ) : null}
      {!(showRendered && isMarkdown) && (
        <ProposalOptionPicker language={language} review={proposalReview} />
      )}
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {drawerOpen && drawerRoot && sessionId && onOpenPreview && (
          <aside
            id={drawerId}
            aria-label={text.fileTree}
            data-oria-core-file-drawer
            className="w-[220px] max-w-[45%] shrink-0 overflow-hidden border-r border-border-subtle"
          >
            <OriaCoreProjectFileTree
              cwd={drawerRoot}
              sessionId={sessionId}
              workspaceReady={!sessionOwnershipPending}
              language={language}
              activeFilePath={pathLocation.path}
              onOpenFile={openDrawerFile}
              onOpenTerminal={openDrawerTerminal}
              compact
            />
          </aside>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {editing ? (
            <div className="flex min-h-0 min-w-0 flex-1">
              <div className="flex min-h-0 min-w-0 flex-1 basis-0 flex-col">
                <OriaCoreCodeMirrorEditor
                  key={editorKey}
                  label={text.editor}
                  value={draft.content}
                  language={syntaxLanguage}
                  filePath={pathLocation.path}
                  wordWrap={wordWrap}
                  goToLineRequest={
                    lineRequest?.key === editorKey && lineRequest.editing ? lineRequest : null
                  }
                  gutterWidth={gutterWidth}
                  initialScroll={sourceScroll.current}
                  onChange={draft.setContent}
                  onView={(view) => {
                    editorRef.current = view;
                  }}
                  onScroll={(top, left) => {
                    sourceScroll.current = { top, left };
                  }}
                  onSelectLines={(start, end) => setSelectedLines({ anchor: start, start, end })}
                />
              </div>
              {isMarkdown && splitPreview && renderMarkdown(true)}
            </div>
          ) : isRasterImage && imageDataUrl ? (
            <OriaCoreRasterImagePreview
              key={`${editorKey}:${imageDataUrl}`}
              src={imageDataUrl}
              label={target.label}
              language={language}
              onError={() => {
                setImagePreview((current) => (current === imagePreview ? null : current));
              }}
            />
          ) : isPdf ? (
            <PdfPreview
              key={target.path}
              path={target.path}
              sessionId={sessionId}
              language={language}
            />
          ) : isBinary || isRasterImage ? (
            <div className="flex min-h-0 flex-1 items-center justify-center px-5 text-center">
              <div>
                <div className="text-sm leading-5 text-text-300">
                  {language === 'zh'
                    ? '暂时无法在 Oria 中预览此文件。'
                    : 'This file could not be previewed in Oria.'}
                </div>
                {canOpenDefault && (
                  <button
                    type="button"
                    className="mt-2 rounded-md bg-control px-2.5 py-1 text-xs text-text-100 hover:bg-control-hover"
                    onClick={openDefault}
                  >
                    {language === 'zh' ? '用默认应用打开' : 'Open with Default App'}
                  </button>
                )}
              </div>
            </div>
          ) : showRendered && isTabular ? (
            <InteractiveDataTable
              key={target.path}
              content={content}
              delimiter={/\.tsv$/i.test(target.path) ? '\t' : ','}
              language={language}
            />
          ) : showRendered && isMarkdown ? (
            renderMarkdown(false)
          ) : showRendered && isSvg ? (
            sanitizedSvg ? (
              <iframe
                data-oria-core-file-preview-svg
                title={target.label}
                sandbox=""
                srcDoc={sanitizedSvg}
                className="min-h-0 flex-1 border-0 bg-control"
              />
            ) : (
              <div
                data-oria-core-file-preview-svg-error
                className="flex min-h-0 flex-1 items-center justify-center px-5 text-center text-xs leading-5 text-text-500"
              >
                {tLang(language, 'oriaCore.svgUnavailable')}
              </div>
            )
          ) : showRendered ? (
            <iframe
              data-oria-core-file-preview-frame
              title={target.label}
              sandbox="allow-scripts"
              srcDoc={composeHtmlPreviewDocument(content)}
              className="min-h-0 flex-1 border-0 bg-control"
            />
          ) : (
            <>
              {target.truncated ? (
                <div
                  data-oria-core-file-preview-truncated
                  className="shrink-0 border-b border-warning/25 bg-warning/5 px-3 py-1.5 text-[11px] text-warning"
                >
                  {language === 'zh'
                    ? '预览内容已截断；显示 Oria Core 安全读取的部分。'
                    : 'Preview truncated; showing the portion read safely by Oria Core.'}
                </div>
              ) : null}
              <pre
                ref={sourceRef}
                onScroll={(event) => {
                  sourceScroll.current = {
                    top: event.currentTarget.scrollTop,
                    left: event.currentTarget.scrollLeft,
                  };
                }}
                data-oria-core-file-source
                className="min-h-0 flex-1 overflow-auto bg-[var(--oria-surface-canvas)] py-3 font-mono text-[12px] leading-[22px] text-text-200 antialiased [font-variant-ligatures:none]"
              >
                <code className={wordWrap ? 'block' : 'block min-w-full w-max'}>
                  {lines.map((line, index) => {
                    const number = index + 1;
                    const selected = Boolean(
                      selectedLines && number >= selectedLines.start && number <= selectedLines.end
                    );
                    const highlighted =
                      selected ||
                      Boolean(lineStart && number >= lineStart && number <= (lineEnd ?? lineStart));
                    return (
                      <span
                        key={number}
                        data-line-number={number}
                        data-line-highlighted={highlighted || undefined}
                        data-line-selected={selected || undefined}
                        className={`flex min-h-5 border-l-2 ${highlighted ? 'border-accent bg-accent/10' : 'border-transparent'}`}
                      >
                        <button
                          type="button"
                          aria-label={
                            language === 'zh' ? `选择第 ${number} 行` : `Select line ${number}`
                          }
                          aria-pressed={selected}
                          onClick={(event) => {
                            const anchor = event.shiftKey
                              ? (selectedLines?.anchor ?? number)
                              : number;
                            setSelectedLines({
                              anchor,
                              start: Math.min(anchor, number),
                              end: Math.max(anchor, number),
                            });
                          }}
                          className="sticky left-0 shrink-0 select-none border-r border-border-subtle bg-[var(--oria-surface-canvas)] pr-3 text-right text-[11px] tabular-nums text-text-500"
                          style={{ width: gutterWidth }}
                        >
                          {number}
                        </button>
                        <span
                          data-line-content
                          className={
                            wordWrap
                              ? 'min-w-0 whitespace-pre-wrap break-words px-3'
                              : 'whitespace-pre px-3'
                          }
                        >
                          {tokenLines?.[index]?.length
                            ? tokenLines[index].map((token, tokenIndex) => (
                                <span
                                  key={tokenIndex}
                                  data-syntax-token
                                  style={{
                                    color: token.color,
                                    fontStyle:
                                      token.fontStyle && token.fontStyle & 1 ? 'italic' : undefined,
                                    fontWeight:
                                      token.fontStyle && token.fontStyle & 2 ? 600 : undefined,
                                    textDecoration:
                                      token.fontStyle && token.fontStyle & 4
                                        ? 'underline'
                                        : undefined,
                                  }}
                                >
                                  {renderSearchText(
                                    token.content,
                                    lineOffsets[index] +
                                      tokenLines![index]
                                        .slice(0, tokenIndex)
                                        .reduce((length, part) => length + part.content.length, 0)
                                  )}
                                </span>
                              ))
                            : renderSearchText(line || '\u200b', lineOffsets[index])}
                        </span>
                      </span>
                    );
                  })}
                </code>
              </pre>
            </>
          )}
        </div>
      </div>
      {proposalFooter}
    </div>
  );
}
