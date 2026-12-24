import { JsonReviewDraft } from './JsonReviewDraft';
import {
  hasExplicitRpeScope,
  isScopedRpeTurn,
  naturalIntent,
  isAttachedDocumentRead,
} from '../../../../electron/shared/rpe-natural-intent';
import { FileText, FileUp, Lightbulb, X } from 'lucide-react';
import {
  FormEvent,
  KeyboardEvent,
  useCallback,
  useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { resolveComposerTurnIntent } from '../../../shared/utils/textareaSubmit';
import { openVoiceDictationSettings } from '../../../shared/lib/voiceDictationSettings';
import {
  FULL_PRODUCT_SHELL_CAPABILITIES,
  type ProductShellCapabilities,
  type RunningTurnSubmitAction,
} from '../../../shared/types/product-shell-capabilities';
import type { AppSettings, ModelPreferences } from '../../../types';
import { useAppStore } from '../../../stores/useAppStore';
import { ComposerImageThumb, isImageFilenameOrMime } from '../../../shared/ui/ComposerImagePreview';
import type { AgentMode } from '../../../entities/session';
import type { RunMode } from '../../../types';
import { MentionDropdown, useMentionState, type MentionItem } from './MentionDropdown';
import { ComposerCompletionDrawer } from './ComposerCompletionDrawer';
import { Kbd } from './Kbd';
import {
  handleComposerRewritePreviewKey,
  useComposerRewrite,
  type ComposerRewriteContext,
} from '../hooks/useComposerRewrite';
import { useComposerGitBranch } from '../hooks/useComposerGitBranch';
import { ComposerRewriteFeedback, useComposerRewriteDiscovery } from './ComposerRewriteFeedback';
import { useNextTurnSuggestion } from '../hooks/useNextTurnSuggestion';
import {
  barePathRef,
  detectFileRefTrigger,
  detectSlashTrigger,
  detectTypedPathTrigger,
  detectTypedUrlTrigger,
  detectUrlRefTrigger,
  filterSlashCommands,
  filterWorkspaceFiles,
  formatFileRefDirective,
  formatRefDirective,
  hasHost,
  linkifyUrls,
  pathifyRefs,
  splitUrlTail,
  type ComposerSlashCommandItem,
  type ComposerWorkspaceFileItem,
} from '../model/composerReferences';
import { useFileDrop } from '../hooks/useFileDrop';
import { DICTATION_COPY, resolveDictationStatus } from '../model/dictationCopy';
import {
  createEndpointDictation,
  type EndpointDictationController,
  type EndpointDictationStatus,
} from '../model/endpointDictation';
import { bytesToBase64 } from '../../../shared/utils/bytesToBase64';
import { ContextChipList, type ComposerContextChip } from './ContextChipList';
import { StatusNotice, type ComposerQueuedTurn } from './StatusNotice';
import {
  abortBrowserDictation,
  getSpeechRecognitionConstructor,
  readFinalSpeechTranscript,
  type SpeechRecognitionLike,
} from '../model/browserDictation';
import { InputToolbar, resolveComposerGoalActions } from './InputToolbar';
import {
  COMPOSER_ADD_SOURCES_EVENT,
  type ComposerAddSourcesDetail,
} from '../../../shared/events/composerEvents';
import {
  COMPOSER_DIAGNOSTIC_EVENT,
  type ComposerDiagnosticDetail,
} from '../../../shared/events/workbenchEvents';

interface InputAreaProps {
  sessionId: string;
  rewriteProfile?: string | null;
  rewriteContext?: Pick<ComposerRewriteContext, 'recentTurns'> & {
    workspacePath?: string;
    gitSessionId?: string | null;
    gitRevision?: number;
  };
  rewriteModelConfigured?: boolean;
  input: string;
  isResponding: boolean;
  localComposerCommand?: boolean;
  isOtherSessionResponding?: boolean;
  modelProvider: string;
  modelName: string;
  modelPreferences?: ModelPreferences;
  mode: AgentMode;
  runMode: RunMode;
  showRunModeSelector?: boolean;
  selectedProjectName?: string;
  language: AppSettings['language'];
  hasMessages: boolean;
  /** Reserve measured space for interactive notices outside the submit form. */
  composerNotice?: ReactNode;
  chatMaxWidth?: string;
  rightInset?: number;
  agentStatus: 'configured' | 'preview' | 'error';
  agentStatusReason?: string;
  focusNonce?: number;
  contextChips?: ComposerContextChip[];
  prefetchedPaths?: ReadonlySet<string>;
  coolingAssetCount?: number;
  onOpenContextHygiene?: () => void;
  queuedTurns?: ComposerQueuedTurn[];
  capabilities?: ProductShellCapabilities['composer'];
  onInputChange: (value: string) => void;
  onSend: (
    modeOverride?: AgentMode,
    attachmentPaths?: string[],
    kernelId?: string,
    contentOverride?: string
  ) => boolean | Promise<boolean>;
  onQueue?: (turn: Omit<ComposerQueuedTurn, 'id'>) => void | boolean | Promise<void | boolean>;
  onRemoveQueuedTurn?: (id: string) => void | boolean | Promise<void | boolean>;
  onMoveQueuedTurn?: (
    id: string,
    direction: 'up' | 'down'
  ) => void | boolean | Promise<void | boolean>;
  onEditQueuedTurn?: (id: string, text: string) => void | boolean | Promise<void | boolean>;
  onSendQueuedTurnNow?: (id: string) => void | boolean | Promise<void | boolean>;
  onResumeQueue?: () => void | boolean | Promise<void | boolean>;
  renderQueuePanel?: (props: ComposerQueuePanelRenderProps) => ReactNode;
  onProviderChange?: (provider: string) => void;
  onModelChange?: (model: string) => void;
  onModelPreferencesChange?: (preferences: Partial<ModelPreferences>) => void;
  onOpenSettings: () => void;
  onOpenFileExplorer?: () => void;
  onStop: () => boolean | Promise<boolean>;
  onSteer: (message: string) => boolean | Promise<boolean>;
  onRemoveContextChip?: (id: string) => void;
  onUpdateContextChip?: (id: string, note: string) => void;
  onHeightChange?: (height: number) => void;
  onDraftAttachmentsChange?: (hasAttachments: boolean) => void;
  mentionItems?: MentionItem[];
  slashCommands?: ComposerSlashCommandItem[];
  onListWorkspaceFiles?: (prefix: string) => Promise<ComposerWorkspaceFileItem[]>;
  /** Repo-wide fuzzy file matches for `@query` / `@path` references. */
  onSearchWorkspaceFiles?: (query: string) => Promise<ComposerWorkspaceFileItem[]>;
  attachmentConsumeNonce?: number;
  identityControls?: ReactNode;
  onCancelDraft?: () => void;
  modelSelector?: ReactNode;
  goalControl?: ReactNode;
  onAddGoal?: () => void;
  permissionControl?: ReactNode;
  permissionWarning?: boolean;
  planMode?: boolean;
  onTogglePlanMode?: () => void;
  goalArmed?: boolean;
  goalSuggestionVisible?: boolean;
  onArmGoalFromDraft?: () => void;
  onCancelGoalArming?: () => void;
  /** Optional handler to resume an interrupted turn via a Play button when composer is empty. */
  onResumeInterrupted?: () => void;
  /** NC 特有功能（不参与镜像对账）：转写端点配置注入 —— 配置后听写走 MediaRecorder → voiceInput.transcribe 端点路径。 */
  voice?: { endpoint: string; model: string; apiKey: string; deviceId: string };
}

export interface ComposerQueuePanelRenderProps {
  queuedTurns: ComposerQueuedTurn[];
  onRemoveQueuedTurn?: InputAreaProps['onRemoveQueuedTurn'];
  onMoveQueuedTurn?: InputAreaProps['onMoveQueuedTurn'];
  onEditQueuedTurn?: InputAreaProps['onEditQueuedTurn'];
  onSendQueuedTurnNow?: InputAreaProps['onSendQueuedTurnNow'];
  onResumeQueue?: InputAreaProps['onResumeQueue'];
  onFocusComposer(): void;
}

export async function resolveRunningSubmit({
  action,
  content,
  attachmentPaths,
  onQueue,
  onSteer,
}: {
  action: RunningTurnSubmitAction;
  content: string;
  attachmentPaths: string[];
  onQueue?: (turn: Omit<ComposerQueuedTurn, 'id'>) => void | boolean | Promise<void | boolean>;
  onSteer: (message: string) => boolean | Promise<boolean>;
}): Promise<boolean> {
  if (action === 'queue' && onQueue) {
    return (await onQueue({ content, attachmentPaths })) !== false;
  }
  if (action === 'steer') return onSteer(content);
  return false;
}

type FilesystemBridge = Window & {
  electronAPI?: {
    filesystem?: {
      selectFiles?: () => Promise<
        Array<{ id: string; filename: string; previewDataUrl?: string; mimeType?: string }>
      >;
    };
  };
};

type NativeVoiceInputBridge = NonNullable<ElectronAPI['voiceInput']> & {
  stop?: () => void | Promise<unknown>;
};

interface NativeDictationSession {
  cancel: () => void;
  handsFree: boolean;
  stop?: () => Promise<void>;
  stopping: boolean;
  partial: string;
}

export function InputArea({
  input,
  isResponding,
  isOtherSessionResponding = false,
  localComposerCommand = false,
  modelProvider,
  modelName,
  modelPreferences,
  sessionId,
  rewriteProfile,
  rewriteContext,
  rewriteModelConfigured,
  runMode,
  showRunModeSelector = true,
  selectedProjectName,
  language,
  hasMessages,
  composerNotice,
  chatMaxWidth = 'var(--thread-content-max-width)',
  rightInset = 0,
  agentStatus,
  agentStatusReason,
  focusNonce,
  contextChips = [],
  prefetchedPaths,
  coolingAssetCount,
  onOpenContextHygiene,
  queuedTurns = [],
  capabilities = FULL_PRODUCT_SHELL_CAPABILITIES.composer,
  onInputChange,
  onSend,
  onQueue,
  onRemoveQueuedTurn,
  onMoveQueuedTurn,
  onEditQueuedTurn,
  onSendQueuedTurnNow,
  onResumeQueue,
  renderQueuePanel,
  onProviderChange,
  onModelChange,
  onModelPreferencesChange,
  onOpenSettings,
  onOpenFileExplorer,
  onStop,
  onSteer,
  onRemoveContextChip,
  onUpdateContextChip,
  onHeightChange,
  onDraftAttachmentsChange,
  mentionItems = [],
  slashCommands = [],
  onListWorkspaceFiles,
  onSearchWorkspaceFiles,
  attachmentConsumeNonce = 0,
  identityControls,
  onCancelDraft,
  modelSelector,
  goalControl,
  onAddGoal,
  permissionControl,
  permissionWarning = false,
  planMode = false,
  onTogglePlanMode,
  goalArmed: goalArmedProp = false,
  goalSuggestionVisible = false,
  onArmGoalFromDraft,
  onCancelGoalArming,
  onResumeInterrupted,
  voice,
}: InputAreaProps) {
  const voiceDictationEnabled = useAppStore((s) => s.settings.voiceDictationEnabled === true);
  const injectedGoal = resolveComposerGoalActions(goalControl);
  const goalArmed = goalArmedProp || injectedGoal?.armed === true;
  const cancelGoalArming = onCancelGoalArming ?? injectedGoal?.onCancelArm;
  const [activeContextChipId, setActiveContextChipId] = useState<string | null>(null);
  const [attachmentPaths, setAttachmentPaths] = useState<string[]>([]);
  const [attachmentLabels, setAttachmentLabels] = useState<Record<string, string>>({});
  const [attachmentPreviews, setAttachmentPreviews] = useState<Record<string, string>>({});
  const attachmentPreviewsRef = useRef(attachmentPreviews);
  const [attachmentError, setAttachmentError] = useState('');
  const [pendingImports, setPendingImports] = useState(0);
  const hasDraftAttachments = attachmentPaths.length > 0 || pendingImports > 0;
  useLayoutEffect(() => {
    onDraftAttachmentsChange?.(hasDraftAttachments);
  }, [hasDraftAttachments, onDraftAttachmentsChange]);
  const attachmentImportRef = useRef({ generation: 0, pending: 0 });
  const [composerWidth, setComposerWidth] = useState(0);
  const [isComposerFocused, setIsComposerFocused] = useState(false);
  const [isVoiceListening, setIsVoiceListening] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState('');
  const [voicePartial, setVoicePartial] = useState('');
  const [turnControlNotice, setTurnControlNotice] = useState('');
  const [caretPos, setCaretPos] = useState(0);
  const [mentionSelectedIndex, setMentionSelectedIndex] = useState(0);
  const [compositionActive, setCompositionActive] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const diagnosticFocusSessionRef = useRef<string | null>(null);
  const footerRef = useRef<HTMLElement>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const browserStoppingRef = useRef(false);
  const nativeDictationRef = useRef<NativeDictationSession | null>(null);
  const endpointDictationRef = useRef<EndpointDictationController | null>(null);
  const endpointTranscribeErrorRef = useRef(false);
  const latestInputRef = useRef(input);
  const lastMeasuredHeightRef = useRef(0);
  const lastMeasuredWidthRef = useRef(0);
  const turnNoticeTimerRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    const imports = attachmentImportRef.current;
    imports.generation += 1;
    imports.pending = 0;
    setPendingImports(0);
    setAttachmentPaths([]);
    setAttachmentLabels({});
    setAttachmentError('');
    return () => {
      // Invalidate completions on unmount as well as A-B-A navigation.
      imports.generation += 1;
      imports.pending = 0;
    };
  }, [sessionId, attachmentConsumeNonce]);

  // Wait for the latest preview map to commit before pruning removed attachments.
  useEffect(() => {
    if (attachmentPreviewsRef.current !== attachmentPreviews) return;
    const stale = Object.entries(attachmentPreviews).filter(
      ([path]) => !attachmentPaths.includes(path)
    );
    if (stale.length === 0) return;
    const next = { ...attachmentPreviews };
    for (const [path, url] of stale) {
      if (url.startsWith('blob:')) URL.revokeObjectURL(url);
      delete next[path];
    }
    attachmentPreviewsRef.current = next;
    setAttachmentPreviews(next);
  }, [attachmentPaths, attachmentPreviews]);

  useEffect(
    () => () => {
      for (const url of Object.values(attachmentPreviewsRef.current)) {
        if (url.startsWith('blob:')) URL.revokeObjectURL(url);
      }
      attachmentPreviewsRef.current = {};
    },
    []
  );

  const updateAttachmentPreviews = useCallback(
    (previews: ReadonlyArray<readonly [string, string]>) => {
      if (previews.length === 0) return;
      const next = { ...attachmentPreviewsRef.current };
      for (const [path, url] of previews) {
        const previous = next[path];
        if (previous !== url && previous?.startsWith('blob:')) URL.revokeObjectURL(previous);
        next[path] = url;
      }
      attachmentPreviewsRef.current = next;
      setAttachmentPreviews(next);
    },
    []
  );

  const beginAttachmentImport = useCallback(() => {
    const imports = attachmentImportRef.current;
    const generation = imports.generation;
    // Update the ref synchronously: paste/drop and Enter can share one render.
    imports.pending += 1;
    setPendingImports(imports.pending);
    return {
      isCurrent: () => imports.generation === generation,
      finish: () => {
        if (imports.generation !== generation) return;
        imports.pending -= 1;
        setPendingImports(imports.pending);
      },
    };
  }, []);

  const getAttachmentName = (filePath: string) => filePath.split(/[\\/]/).pop() || filePath;

  const describeAttachmentError = useCallback(
    (filename?: string, tooLarge = false) => {
      const zh = language === 'zh';
      const message = tooLarge
        ? zh
          ? '文件超过 16 MB 限制。'
          : 'File exceeds the 16 MB limit.'
        : zh
          ? '无法添加附件，请检查文件后重试。'
          : 'Could not add the attachment. Check the file and try again.';
      return filename ? `${filename} · ${message}` : message;
    },
    [language]
  );

  const handleAttachmentDrop = useCallback(
    async (files: Array<File | string>) => {
      if (files.length === 0) return;
      const importTask = beginAttachmentImport();
      const attachments: Array<{ path: string; label: string; preview?: File | string }> = [];
      const errors: string[] = [];
      const filesystem = window.electronAPI?.filesystem;
      const sizeLimit = 16 * 1024 * 1024;
      const attachmentSessionId = sessionId === 'oria-core-draft' ? undefined : sessionId;
      try {
        for (const file of files) {
          if (!importTask.isCurrent()) return;
          const filename = typeof file === 'string' ? getAttachmentName(file) : file.name;
          if (!filesystem?.saveClipboardFile) {
            errors.push(describeAttachmentError(filename));
            continue;
          }
          try {
            let base64: string;
            let preview: File | string | undefined;
            if (typeof file === 'string') {
              const read = await filesystem.readFileDataUrlForAttach?.(file, attachmentSessionId);
              if (!importTask.isCurrent()) return;
              const dataUrl = read?.dataUrl;
              const separator = dataUrl?.indexOf(',') ?? -1;
              if (!read?.ok || !dataUrl || separator === -1) {
                errors.push(describeAttachmentError(filename));
                continue;
              }
              if (read.byteSize !== undefined && read.byteSize > sizeLimit) {
                errors.push(describeAttachmentError(filename, true));
                continue;
              }
              base64 = dataUrl.slice(separator + 1);
              if (isImageFilenameOrMime(filename, read.mimeType)) preview = dataUrl;
            } else {
              if (file.size > sizeLimit) {
                errors.push(describeAttachmentError(filename, true));
                continue;
              }
              const contents = await file.arrayBuffer();
              if (!importTask.isCurrent()) return;
              base64 = bytesToBase64(new Uint8Array(contents));
              if (isImageFilenameOrMime(filename, file.type)) preview = file;
            }
            const result = await filesystem.saveClipboardFile(filename || 'attachment', base64);
            if (!importTask.isCurrent()) return;
            if (result.success && result.filePath) {
              attachments.push({
                path: result.filePath,
                label: filename || getAttachmentName(result.filePath),
                preview,
              });
            } else {
              errors.push(describeAttachmentError(filename));
            }
          } catch {
            errors.push(describeAttachmentError(filename));
          }
        }
        if (!importTask.isCurrent()) return;
        if (attachments.length > 0) {
          setAttachmentPaths((current) =>
            Array.from(new Set([...current, ...attachments.map((attachment) => attachment.path)]))
          );
          setAttachmentLabels((current) => ({
            ...current,
            ...Object.fromEntries(
              attachments.map((attachment) => [attachment.path, attachment.label])
            ),
          }));
          const previews = attachments.flatMap(({ path, preview }) =>
            preview
              ? [
                  [
                    path,
                    typeof preview === 'string' ? preview : URL.createObjectURL(preview),
                  ] as const,
                ]
              : []
          );
          updateAttachmentPreviews(previews);
        }
        setAttachmentError(errors.join('\n'));
      } finally {
        importTask.finish();
      }
    },
    [beginAttachmentImport, describeAttachmentError, sessionId, updateAttachmentPreviews]
  );

  const { isDragging: isDraggingFiles, dragHandlers } = useFileDrop({
    onFilesDropped: handleAttachmentDrop,
    onFilePathsDropped: handleAttachmentDrop,
  });

  const handlePaste = useCallback(
    (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
      if (compositionActive) return;

      const files = Array.from(event.clipboardData.files);
      if (files.length > 0) {
        if (!capabilities.attachments) return;
        event.preventDefault();
        void handleAttachmentDrop(files);
        return;
      }

      const pastedText = event.clipboardData.getData('text/plain');
      if (!pastedText) return;
      const urlRefsAvailable = capabilities.desktopParity?.urlReferences !== 'hidden';
      const fileRefsAvailable = capabilities.desktopParity?.fileReferences !== 'hidden';
      if (!urlRefsAvailable && !fileRefsAvailable) return;

      const target = event.target as HTMLTextAreaElement;
      const selectionStart = target.selectionStart ?? caretPos;
      const selectionEnd = target.selectionEnd ?? caretPos;
      let linked = pastedText;
      if (urlRefsAvailable) linked = linkifyUrls(linked);
      if (fileRefsAvailable) linked = pathifyRefs(linked);
      if (linked === pastedText) return;
      event.preventDefault();
      // Pasting into an empty `@url:` scope consumes the scope instead of
      // stacking a second `@url:` prefix (`@url:@url:...`).
      const scope = urlRefsAvailable ? detectUrlRefTrigger(input, selectionStart) : null;
      const scopeStart = scope?.active && scope.value === '' ? scope.start : -1;
      const consumesScope = scopeStart >= 0 && selectionStart === selectionEnd;
      const scopeEnd = consumesScope ? (scope?.end ?? selectionEnd) : selectionEnd;
      const newText = consumesScope
        ? `${input.slice(0, scopeStart)}${linked}${input.slice(scopeEnd)}`
        : `${input.slice(0, selectionStart)}${linked}${input.slice(selectionEnd)}`;
      onInputChange(newText);
      const pos = (consumesScope ? scopeStart : selectionStart) + linked.length;
      setCaretPos(pos);
      setTimeout(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(pos, pos);
      }, 0);
    },
    [
      capabilities.attachments,
      capabilities.desktopParity?.fileReferences,
      capabilities.desktopParity?.urlReferences,
      caretPos,
      compositionActive,
      handleAttachmentDrop,
      input,
      onInputChange,
    ]
  );

  const { isMentionActive, mentionQuery, mentionStart } = useMentionState(input, caretPos);

  const [mentionFileItems, setMentionFileItems] = useState<MentionItem[]>([]);
  useEffect(() => {
    if (!isMentionActive || !onSearchWorkspaceFiles || mentionQuery.trim().length < 2) {
      setMentionFileItems([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void onSearchWorkspaceFiles(mentionQuery)
        .then((rows) => {
          if (cancelled) return;
          setMentionFileItems(
            rows
              .filter((row) => !row.isDirectory)
              .slice(0, 8)
              .map((row) => ({
                id: `search-file:${row.relativePath}`,
                label: row.relativePath,
                category: 'file' as const,
              }))
          );
        })
        .catch(() => {
          if (!cancelled) setMentionFileItems([]);
        });
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isMentionActive, mentionQuery, onSearchWorkspaceFiles]);
  const filteredMentionItems = useMemo(() => {
    const query = mentionQuery.toLowerCase();
    let mcpCount = 0;
    let contextCount = 0;
    const matched = mentionItems.filter((item) => {
      if (!item.label.toLowerCase().includes(query)) return false;
      if (item.category === 'mcp') {
        if (mcpCount >= 3) return false;
        mcpCount += 1;
      }
      if (item.insertionText?.startsWith('@session:') && contextCount++ >= 5) return false;
      return true;
    });
    if (!mentionFileItems.length) return matched;
    const shown = new Set(matched.map((item) => item.label));
    return [...matched, ...mentionFileItems.filter((item) => !shown.has(item.label))];
  }, [mentionItems, mentionFileItems, mentionQuery]);

  // Slash / file-reference trigger popovers (read-only pre-send editing).
  // Gated by the product shell's desktopParity affordances, like attachments.
  const slashTrigger = useMemo(
    () =>
      !compositionActive && capabilities.desktopParity?.slashCommands !== 'hidden'
        ? detectSlashTrigger(input, caretPos)
        : { active: false, query: '', start: -1, end: -1 },
    [capabilities.desktopParity?.slashCommands, compositionActive, input, caretPos]
  );
  const fileRefTrigger = useMemo(
    () =>
      !compositionActive &&
      capabilities.desktopParity?.fileReferences !== 'hidden' &&
      onListWorkspaceFiles
        ? detectFileRefTrigger(input, caretPos)
        : { active: false, start: -1, end: -1, kind: null, path: '' },
    [
      capabilities.desktopParity?.fileReferences,
      compositionActive,
      onListWorkspaceFiles,
      input,
      caretPos,
    ]
  );
  const slashRows = slashTrigger.active
    ? filterSlashCommands(slashCommands, slashTrigger.query)
    : [];
  const fileBrowsePrefix = fileRefTrigger.active
    ? fileRefTrigger.path.endsWith('/')
      ? fileRefTrigger.path
      : fileRefTrigger.path.slice(0, fileRefTrigger.path.lastIndexOf('/') + 1)
    : null;
  const [workspaceFileRows, setWorkspaceFileRows] = useState<ComposerWorkspaceFileItem[]>([]);
  const [workspaceFilesLoading, setWorkspaceFilesLoading] = useState(false);
  const workspaceFileGenerationRef = useRef(0);
  const fileRows =
    fileRefTrigger.active && !workspaceFilesLoading
      ? onSearchWorkspaceFiles
        ? workspaceFileRows
        : filterWorkspaceFiles(workspaceFileRows, fileRefTrigger.path)
      : [];
  const completionKind: 'slash' | 'file' | null = slashTrigger.active
    ? 'slash'
    : fileRefTrigger.active
      ? 'file'
      : null;
  const completionRows = completionKind === 'slash' ? slashRows.length : fileRows.length;
  const [completionSelectedIndex, setCompletionSelectedIndex] = useState(0);

  useEffect(() => {
    setCompletionSelectedIndex(0);
  }, [completionKind, slashTrigger.query, fileRefTrigger.path]);

  useEffect(() => {
    if (!fileRefTrigger.active) {
      workspaceFileGenerationRef.current += 1;
      setWorkspaceFileRows([]);
      setWorkspaceFilesLoading(false);
      return;
    }
    if (onSearchWorkspaceFiles) {
      // Repo-wide fuzzy search with a short debounce; no folder-by-folder walk.
      const generation = ++workspaceFileGenerationRef.current;
      setWorkspaceFilesLoading(true);
      const timer = window.setTimeout(() => {
        void onSearchWorkspaceFiles(fileRefTrigger.path)
          .then((rows) => {
            if (workspaceFileGenerationRef.current !== generation) return;
            setWorkspaceFileRows(rows);
            setWorkspaceFilesLoading(false);
          })
          .catch(() => {
            if (workspaceFileGenerationRef.current !== generation) return;
            setWorkspaceFileRows([]);
            setWorkspaceFilesLoading(false);
          });
      }, 120);
      return () => window.clearTimeout(timer);
    }
    if (fileBrowsePrefix === null || !onListWorkspaceFiles) {
      workspaceFileGenerationRef.current += 1;
      setWorkspaceFileRows([]);
      setWorkspaceFilesLoading(false);
      return;
    }
    const generation = ++workspaceFileGenerationRef.current;
    setWorkspaceFilesLoading(true);
    onListWorkspaceFiles(fileBrowsePrefix)
      .then((rows) => {
        if (workspaceFileGenerationRef.current !== generation) return;
        setWorkspaceFileRows(rows);
        setWorkspaceFilesLoading(false);
      })
      .catch(() => {
        if (workspaceFileGenerationRef.current !== generation) return;
        setWorkspaceFileRows([]);
        setWorkspaceFilesLoading(false);
      });
  }, [
    fileBrowsePrefix,
    fileRefTrigger.active,
    fileRefTrigger.path,
    onListWorkspaceFiles,
    onSearchWorkspaceFiles,
  ]);

  useEffect(() => {
    setMentionSelectedIndex(0);
  }, [mentionQuery]);

  useLayoutEffect(() => {
    latestInputRef.current = input;
  }, [input]);

  useEffect(() => {
    const handleDiagnostic = (event: Event) => {
      const detail = (event as CustomEvent<ComposerDiagnosticDetail>).detail;
      if (
        detail?.sessionId !== sessionId ||
        typeof detail.summary !== 'string' ||
        !detail.summary.trim()
      )
        return;
      const current = latestInputRef.current;
      const next = current ? `${current}\n\n${detail.summary.trim()}` : detail.summary.trim();
      latestInputRef.current = next;
      diagnosticFocusSessionRef.current = sessionId;
      onInputChange(next);
      textareaRef.current?.focus();
    };
    window.addEventListener(COMPOSER_DIAGNOSTIC_EVENT, handleDiagnostic);
    return () => window.removeEventListener(COMPOSER_DIAGNOSTIC_EVENT, handleDiagnostic);
  }, [sessionId, onInputChange]);

  useLayoutEffect(() => {
    if (diagnosticFocusSessionRef.current !== sessionId) {
      diagnosticFocusSessionRef.current = null;
      return;
    }
    const textarea = textareaRef.current;
    if (!textarea) return;
    diagnosticFocusSessionRef.current = null;
    textarea.focus();
    textarea.setSelectionRange(input.length, input.length);
  }, [input, sessionId]);

  useEffect(
    () => () => {
      if (turnNoticeTimerRef.current !== null) {
        window.clearTimeout(turnNoticeTimerRef.current);
      }
    },
    []
  );

  useLayoutEffect(() => {
    if (!textareaRef.current) return;
    const textarea = textareaRef.current;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.max(26, Math.min(textarea.scrollHeight, 300))}px`;
  }, [input, composerWidth]);

  useEffect(() => {
    if (goalArmed) textareaRef.current?.focus();
  }, [goalArmed]);

  useEffect(() => {
    if (!focusNonce || !textareaRef.current) return;
    const textarea = textareaRef.current;
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    textarea.scrollTop = textarea.scrollHeight;
  }, [focusNonce]);

  useEffect(() => {
    if (!activeContextChipId) return;
    if (!contextChips.some((chip) => chip.id === activeContextChipId)) {
      setActiveContextChipId(null);
    }
  }, [activeContextChipId, contextChips]);

  useEffect(() => {
    if (!footerRef.current) return;
    const footer = footerRef.current;
    const emitSize = () => {
      const rect = footer.getBoundingClientRect();
      const nextHeight = Math.ceil(rect.height);
      const nextWidth = Math.floor(rect.width);
      if (nextHeight > 0 && nextHeight !== lastMeasuredHeightRef.current) {
        lastMeasuredHeightRef.current = nextHeight;
        onHeightChange?.(nextHeight);
      }
      if (nextWidth > 0 && nextWidth !== lastMeasuredWidthRef.current) {
        lastMeasuredWidthRef.current = nextWidth;
        setComposerWidth(nextWidth);
      }
    };
    emitSize();
    const observer = new ResizeObserver(emitSize);
    observer.observe(footer);
    return () => observer.disconnect();
  }, [onHeightChange]);

  const trimmedInput = input.trim();
  const canSubmitComposer = Boolean(
    trimmedInput ||
    (capabilities.attachments && attachmentPaths.length) ||
    contextChips.some((chip) => chip.contributesToSubmission !== false)
  );
  const isLocalComposerCommand = localComposerCommand || /^\/source\b/i.test(trimmedInput);

  const composerTabRewriteEnabled = useAppStore(
    (s) => s.settings.composerTabRewriteEnabled === true
  );
  const nextTurn = useNextTurnSuggestion({
    enabled: composerTabRewriteEnabled,
    input,
    isResponding,
    sessionId,
    language,
  });
  const ghostVisible =
    composerTabRewriteEnabled &&
    trimmedInput.length > 0 &&
    !compositionActive &&
    !completionKind &&
    !isMentionActive &&
    !goalArmed &&
    !isLocalComposerCommand;
  const applyRewrite = useCallback(
    (text: string) => {
      onInputChange(text);
      requestAnimationFrame(() => {
        const element = textareaRef.current;
        if (!element) return;
        element.focus();
        element.setSelectionRange(text.length, text.length);
        setCaretPos(text.length);
      });
    },
    [onInputChange]
  );
  const rewriteDiscovery = useComposerRewriteDiscovery(
    input,
    rewriteModelConfigured ?? Boolean(modelProvider && modelName)
  );
  const gitBranch = useComposerGitBranch(
    rewriteContext?.gitSessionId,
    rewriteContext?.workspacePath,
    rewriteContext?.gitRevision
  );
  const composerRewrite = useComposerRewrite({
    enabled: ghostVisible,
    input,
    sessionId,
    profile: rewriteProfile,
    modelProvider,
    modelName,
    language,
    workspaceName: selectedProjectName,
    workspaceKey: rewriteContext?.workspacePath,
    gitBranch,
    recentTurns: rewriteContext?.recentTurns,
    attachments: attachmentPaths.map((path) => attachmentLabels[path] || getAttachmentName(path)),
    onApply: applyRewrite,
  });

  const showTurnControlNotice = useCallback((message: string) => {
    setTurnControlNotice(message);
    if (turnNoticeTimerRef.current !== null) {
      window.clearTimeout(turnNoticeTimerRef.current);
    }
    turnNoticeTimerRef.current = window.setTimeout(() => {
      setTurnControlNotice('');
      turnNoticeTimerRef.current = null;
    }, 2600);
  }, []);

  const documentRead = (request: string) =>
    isAttachedDocumentRead(
      request,
      attachmentPaths.map((id) => attachmentLabels[id] || getAttachmentName(id))
    );
  const submitComposer = async (contentOverride?: string) => {
    if (pendingImports > 0 || attachmentImportRef.current.pending > 0) return;
    if (!canSubmitComposer && !contentOverride?.trim()) return;
    const generation = attachmentImportRef.current.generation;
    if (isOtherSessionResponding) {
      showTurnControlNotice(labels.otherTaskRunning);
      return;
    }
    const request = contentOverride ?? trimmedInput;
    const attached = documentRead(request);
    if (attached && (isResponding || goalArmed)) {
      showTurnControlNotice(
        language === 'zh'
          ? '请在任务结束后单独发送附件。'
          : 'Send the attachment separately when idle.'
      );
      return;
    }
    const fileIntent = attached ? null : naturalIntent(request);
    if (fileIntent?.kind === 'clarify') {
      textareaRef.current?.focus();
      return;
    }
    if (
      (fileIntent || hasExplicitRpeScope(request)) &&
      (isResponding || attachmentPaths.length || goalArmed)
    ) {
      showTurnControlNotice(
        language === 'zh'
          ? '请等当前任务结束后单独发送，写明项目内的文件名和操作。'
          : 'Send separately when idle. Specify the workspace file and action.'
      );
      return;
    }
    if (isLocalComposerCommand) {
      const accepted = await onSend(undefined, attachmentPaths);
      if (accepted && attachmentImportRef.current.generation === generation) setAttachmentPaths([]);
      return;
    }
    if (isResponding) {
      const content = contentOverride ?? trimmedInput;
      if (capabilities.runningSubmit === 'steer' && !content) return;
      const submittedInput = contentOverride ?? input;
      const accepted = await resolveRunningSubmit({
        action: capabilities.runningSubmit,
        content,
        attachmentPaths,
        onQueue,
        onSteer,
      });
      if (attachmentImportRef.current.generation !== generation) return;
      if (!accepted) {
        if (capabilities.runningSubmit === 'steer') {
          showTurnControlNotice(labels.agentSteerUnavailable);
        }
        return;
      }
      showTurnControlNotice(
        capabilities.runningSubmit === 'steer' ? labels.agentSteerSent : labels.agentQueued
      );
      if (latestInputRef.current === submittedInput) onInputChange('');
      if (capabilities.runningSubmit === 'queue') {
        setAttachmentPaths((current) => current.filter((path) => !attachmentPaths.includes(path)));
      }
      return;
    }
    const accepted = await (contentOverride === undefined
      ? onSend(undefined, attachmentPaths)
      : onSend(undefined, attachmentPaths, undefined, contentOverride));
    if (accepted && attachmentImportRef.current.generation === generation) setAttachmentPaths([]);
  };

  const steerComposer = async () => {
    if (pendingImports > 0 || attachmentImportRef.current.pending > 0) return;
    if (!trimmedInput || !isResponding || isOtherSessionResponding) return;
    if (capabilities.runningSubmit === 'hidden') return;
    const generation = attachmentImportRef.current.generation;
    if (isScopedRpeTurn(trimmedInput)) {
      showTurnControlNotice(
        language === 'zh'
          ? '请在本轮结束后单独发送文件请求。'
          : 'Send this file request separately after the current turn.'
      );
      return;
    }
    const steered = await onSteer(trimmedInput);
    if (attachmentImportRef.current.generation !== generation) return;
    if (!steered) {
      showTurnControlNotice(labels.agentSteerUnavailable);
      return;
    }
    showTurnControlNotice(labels.agentSteerSent);
    if (latestInputRef.current === input) onInputChange('');
  };

  const stopComposer = async () => {
    const stopped = await onStop();
    if (!stopped) showTurnControlNotice(labels.agentCancelFailed);
    return stopped;
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitComposer();
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (compositionActive || event.nativeEvent?.isComposing) return;

    if (handleComposerRewritePreviewKey(event, composerRewrite)) return;

    if (
      nextTurn.suggestion &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      if (event.key === 'Escape') {
        event.preventDefault();
        nextTurn.dismiss();
        return;
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        nextTurn.dismiss();
        applyRewrite(nextTurn.suggestion);
        return;
      }
    }

    const turnIntent = resolveComposerTurnIntent(event, {
      isResponding,
      isLocalComposerCommand,
    });

    if (turnIntent === 'newline') return;

    if (
      capabilities.desktopParity?.urlReferences !== 'hidden' &&
      event.key === ' ' &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      const typedUrl = detectTypedUrlTrigger(input, caretPos);
      if (typedUrl.active) {
        event.preventDefault();
        replaceTokenAndRestoreCaret(
          typedUrl.start,
          typedUrl.end,
          `${formatRefDirective('url', typedUrl.url, true)}${typedUrl.trailing} `
        );
        return;
      }

      const urlScope = detectUrlRefTrigger(input, caretPos);
      if (urlScope.active && urlScope.value) {
        const { url, trailing } = splitUrlTail(urlScope.value);
        if (hasHost(url)) {
          event.preventDefault();
          replaceTokenAndRestoreCaret(
            urlScope.start,
            urlScope.end,
            `${formatRefDirective('url', url, true)}${trailing} `
          );
          return;
        }
      }
    }

    if (
      capabilities.desktopParity?.fileReferences !== 'hidden' &&
      event.key === ' ' &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      const typedPath = detectTypedPathTrigger(input, caretPos);
      if (typedPath.active) {
        const directive = barePathRef(typedPath.path);
        if (directive) {
          event.preventDefault();
          replaceTokenAndRestoreCaret(typedPath.start, typedPath.end, `${directive} `);
          return;
        }
      }
    }

    if (completionKind && completionRows > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setCompletionSelectedIndex((i) => Math.min(i + 1, completionRows - 1));
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setCompletionSelectedIndex((i) => Math.max(i - 1, 0));
        return;
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        if (completionKind === 'slash') {
          const item = slashRows[completionSelectedIndex];
          if (item) selectSlashCommand(item);
        } else {
          const item = fileRows[completionSelectedIndex];
          if (item) selectWorkspaceFile(item);
        }
        return;
      }
      if (event.key === 'Enter' && turnIntent !== 'none') {
        event.preventDefault();
        if (completionKind === 'slash') {
          const item = slashRows[completionSelectedIndex];
          if (item) selectSlashCommand(item);
        } else {
          const item = fileRows[completionSelectedIndex];
          if (item) selectWorkspaceFile(item);
        }
        return;
      }
    }

    if (isMentionActive && filteredMentionItems.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setMentionSelectedIndex((i) => Math.min(i + 1, filteredMentionItems.length - 1));
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setMentionSelectedIndex((i) => Math.max(i - 1, 0));
        return;
      }
      if ((event.key === 'Enter' && turnIntent !== 'none') || event.key === 'Tab') {
        event.preventDefault();
        handleMentionSelect(filteredMentionItems[mentionSelectedIndex]);
        return;
      }
    }

    if (
      ghostVisible &&
      event.key === 'Tab' &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      event.preventDefault();
      rewriteDiscovery.dismiss();
      composerRewrite.request();
      return;
    }

    if (turnIntent === 'none') return;
    event.preventDefault();
    if (turnIntent === 'steer') {
      void steerComposer();
      return;
    }
    void submitComposer();
  };

  const handleMentionSelect = useCallback(
    (item: MentionItem) => {
      if (mentionStart < 0) return;
      const before = input.slice(0, mentionStart);
      const after = input.slice(caretPos);
      const insertion = item.insertionText ?? `@${item.label}`;
      const pos = before.length + insertion.length + 1;
      const newText = `${before}${insertion} ${after}`;
      onInputChange(newText);
      setCaretPos(pos);
      setTimeout(() => {
        if (textareaRef.current) {
          textareaRef.current.focus();
          textareaRef.current.setSelectionRange(pos, pos);
        }
      }, 0);
    },
    [input, mentionStart, caretPos, onInputChange]
  );

  const replaceTokenAndRestoreCaret = useCallback(
    (tokenStart: number, tokenEnd: number, replacement: string) => {
      const before = input.slice(0, tokenStart);
      const after = input.slice(tokenEnd);
      const newText = `${before}${replacement}${after}`;
      onInputChange(newText);
      const pos = before.length + replacement.length;
      setCaretPos(pos);
      setTimeout(() => {
        if (textareaRef.current) {
          textareaRef.current.focus();
          textareaRef.current.setSelectionRange(pos, pos);
        }
      }, 0);
    },
    [input, onInputChange]
  );

  // Picking a slash command inserts `/name ` at the trigger token — the
  // gateway dispatches the command when the turn is sent (read-only editing
  // until the send); the trailing space closes the token the way the typed
  // path does.
  const selectSlashCommand = useCallback(
    (item: ComposerSlashCommandItem) => {
      if (!slashTrigger.active) return;
      replaceTokenAndRestoreCaret(slashTrigger.start, slashTrigger.end, `${item.command} `);
    },
    [slashTrigger, replaceTokenAndRestoreCaret]
  );

  // Picking a workspace file commits the trigger token as the gateway's
  // typed reference (`@file:path` / `@folder:path`), which the agent's
  // context_references resolver understands natively.
  const selectWorkspaceFile = useCallback(
    (item: ComposerWorkspaceFileItem) => {
      if (!fileRefTrigger.active) return;
      const kind: 'file' | 'folder' = item.isDirectory ? 'folder' : (fileRefTrigger.kind ?? 'file');
      const directive = formatFileRefDirective(kind, item.relativePath);
      replaceTokenAndRestoreCaret(fileRefTrigger.start, fileRefTrigger.end, `${directive} `);
    },
    [fileRefTrigger, replaceTokenAndRestoreCaret]
  );

  const handleSelectFiles = useCallback(async () => {
    const selectFiles = (window as FilesystemBridge).electronAPI?.filesystem?.selectFiles;
    if (!selectFiles) {
      onOpenFileExplorer?.();
      return;
    }
    const importTask = beginAttachmentImport();
    try {
      const selections = await selectFiles();
      if (!importTask.isCurrent()) return;
      if (selections.length > 0) {
        setAttachmentPaths((current) =>
          Array.from(new Set([...current, ...selections.map((selection) => selection.id)]))
        );
        setAttachmentLabels((current) => ({
          ...current,
          ...Object.fromEntries(selections.map((selection) => [selection.id, selection.filename])),
        }));
        const previews = selections.flatMap((selection) =>
          selection.previewDataUrl ? [[selection.id, selection.previewDataUrl] as const] : []
        );
        updateAttachmentPreviews(previews);
        setAttachmentError('');
      }
    } catch {
      if (importTask.isCurrent()) setAttachmentError(describeAttachmentError());
    } finally {
      importTask.finish();
    }
  }, [
    beginAttachmentImport,
    describeAttachmentError,
    onOpenFileExplorer,
    updateAttachmentPreviews,
  ]);

  const removeAttachment = useCallback((filePath: string) => {
    setAttachmentPaths((current) => current.filter((item) => item !== filePath));
    setAttachmentLabels((current) => {
      const next = { ...current };
      delete next[filePath];
      return next;
    });
  }, []);

  useEffect(() => {
    const handleSummaryAddSources = (event: Event) => {
      const detail = (event as CustomEvent<ComposerAddSourcesDetail>).detail;
      if (detail?.sessionId !== sessionId) return;
      void handleSelectFiles();
    };
    window.addEventListener(COMPOSER_ADD_SOURCES_EVENT, handleSummaryAddSources);
    return () => window.removeEventListener(COMPOSER_ADD_SOURCES_EVENT, handleSummaryAddSources);
  }, [handleSelectFiles, sessionId]);

  // Dispose before a different conversation can receive the previous recording's result.
  useLayoutEffect(
    () => () => {
      const endpoint = endpointDictationRef.current;
      const native = nativeDictationRef.current;
      const recognition = recognitionRef.current;
      recognitionRef.current = null;
      if (recognition) abortBrowserDictation(recognition);
      endpoint?.dispose();
      endpointDictationRef.current = null;
      endpointTranscribeErrorRef.current = false;
      nativeDictationRef.current = null;
      native?.cancel();
      setVoicePartial('');
      setVoiceStatus('');
      setIsVoiceListening(false);
    },
    [
      sessionId,
      voice?.endpoint,
      voice?.model,
      voice?.apiKey,
      voice?.deviceId,
      voiceDictationEnabled,
    ]
  );

  // A native bridge with stop() can finish recognition without discarding its final result.
  // Older bridges retain their cancel action and preserve the latest preview in the draft.
  const voiceLabels = DICTATION_COPY[language === 'zh' ? 'zh' : 'en'];
  const voiceNeedsSettings =
    voiceStatus === voiceLabels.endpointRequired || voiceStatus === voiceLabels.permissionDenied;
  const voiceHasError =
    Boolean(voiceStatus) &&
    voiceStatus !== voiceLabels.cancel &&
    voiceStatus !== voiceLabels.transcribing &&
    (!isVoiceListening || voiceStatus === voiceLabels.startError || voiceNeedsSettings);
  const dismissLabel = language === 'zh' ? '关闭提示' : 'Dismiss notice';
  const noticeDismissClass =
    'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-400 hover:bg-control-hover hover:text-text-100';
  const describeVoiceStartError = (cause: unknown) => {
    const detail = cause instanceof Error ? `${cause.name} ${cause.message}` : String(cause ?? '');
    return /notallowederror|not[- ]allowed|permission.*denied|denied.*permission/i.test(detail)
      ? voiceLabels.permissionDenied
      : voiceLabels.startError;
  };

  const finishVoiceTranscript = (transcript: string, handsFree: boolean) => {
    const text = transcript.replace(/\s+/g, ' ').trim();
    if (!text) return;
    const current = latestInputRef.current.trimEnd();
    const separator = current ? (/[。！？.!?]$/.test(current) ? ' ' : '\n') : '';
    const nextValue = `${current}${separator}${text}`;
    latestInputRef.current = nextValue;
    onInputChange(nextValue);
    // Keep a draft the user started editing while recognition was pending.
    if (handsFree && !current && !canSubmitComposer) {
      void submitComposer(nextValue);
    }
  };
  const finishVoiceTranscriptRef = useRef(finishVoiceTranscript);
  useLayoutEffect(() => {
    finishVoiceTranscriptRef.current = finishVoiceTranscript;
  });

  // 端点听写状态 → 按钮态（isVoiceListening 红色 + tooltip）。'transcript' 在此忽略：
  // 文本已由 onTranscript追加输入框，重复消费会双写。
  const applyEndpointDictationStatus = (status: EndpointDictationStatus) => {
    if (status.kind !== 'partial') setVoicePartial('');
    if (status.kind !== 'partial' && status.kind !== 'idle') {
      endpointTranscribeErrorRef.current = status.kind === 'transcribeError';
    }
    switch (status.kind) {
      case 'partial':
        setVoicePartial(status.text);
        break;
      case 'recording':
        setIsVoiceListening(true);
        setVoiceStatus(voiceLabels.cancel);
        break;
      case 'transcribing':
        setIsVoiceListening(true);
        setVoiceStatus(voiceLabels.transcribing);
        break;
      case 'permissionDenied':
        setIsVoiceListening(false);
        setVoiceStatus(voiceLabels.permissionDenied);
        break;
      case 'startError':
        setIsVoiceListening(false);
        setVoiceStatus(describeVoiceStartError(status.detail));
        break;
      case 'transcribeError':
        setIsVoiceListening(false);
        setVoiceStatus(voiceLabels.transcribeError);
        break;
      case 'idle':
        setIsVoiceListening(false);
        // The recorder goes idle after finalization, including a failed transcription.
        if (!endpointTranscribeErrorRef.current) setVoiceStatus('');
        break;
      default:
        break;
    }
  };

  const stopBrowserDictation = (recognition: SpeechRecognitionLike) => {
    if (browserStoppingRef.current) return;
    browserStoppingRef.current = true;
    try {
      recognition.stop();
    } catch {
      if (recognitionRef.current !== recognition) return;
      recognitionRef.current = null;
      abortBrowserDictation(recognition);
      setIsVoiceListening(false);
      setVoiceStatus(voiceLabels.transcribeError);
    }
  };

  const startBrowserDictation = (handsFree: boolean) => {
    const Recognition = getSpeechRecognitionConstructor();
    if (!Recognition) {
      setVoiceStatus(voiceLabels.unsupported);
      return;
    }

    let recognition: SpeechRecognitionLike;
    try {
      recognition = new Recognition();
    } catch (error) {
      setVoiceStatus(describeVoiceStartError(error));
      return;
    }
    const consumed = new Set<number>();
    recognition.continuous = handsFree;
    recognition.interimResults = false;
    recognition.lang = language === 'zh' ? 'zh-CN' : 'en-US';
    let transcript = '';
    browserStoppingRef.current = false;
    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition) return;
      const text = readFinalSpeechTranscript(event, consumed);
      if (!text) return;
      if (handsFree) {
        transcript = transcript ? `${transcript} ${text}` : text;
        stopBrowserDictation(recognition);
      } else {
        finishVoiceTranscriptRef.current(text, false);
      }
    };
    recognition.onerror = (event) => {
      if (recognitionRef.current !== recognition) return;
      setVoiceStatus(resolveDictationStatus(event.error, voiceLabels));
      setIsVoiceListening(false);
      recognitionRef.current = null;
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
    };
    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return;
      setIsVoiceListening(false);
      recognitionRef.current = null;
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      setVoiceStatus((current) => (current === voiceLabels.cancel ? '' : current));
      if (handsFree) finishVoiceTranscriptRef.current(transcript, true);
    };

    try {
      recognitionRef.current = recognition;
      setVoiceStatus(voiceLabels.cancel);
      setIsVoiceListening(true);
      recognition.start();
    } catch (error) {
      recognitionRef.current = null;
      abortBrowserDictation(recognition);
      setIsVoiceListening(false);
      setVoiceStatus(describeVoiceStartError(error));
    }
  };

  const handleNativeStopError = (session: NativeDictationSession, error: unknown) => {
    if (nativeDictationRef.current !== session) return;
    nativeDictationRef.current = null;
    session.cancel();
    setVoicePartial('');
    setIsVoiceListening(false);
    setVoiceStatus(describeVoiceStartError(error));
  };

  const handleToggleVoiceInput = async (handsFree = false) => {
    if (!voiceDictationEnabled) {
      openVoiceDictationSettings();
      return;
    }
    // 端点路径（NC 特有）：配置转写端点后听写改走 MediaRecorder → voiceInput.transcribe。
    if (voice?.endpoint) {
      let controller = endpointDictationRef.current;
      const stopping = controller !== null && isVoiceListening;
      try {
        if (!stopping) {
          controller?.dispose();
          controller = createEndpointDictation({
            endpoint: voice.endpoint,
            model: voice.model,
            apiKey: voice.apiKey || undefined,
            deviceId: voice.deviceId || undefined,
            onStatus: applyEndpointDictationStatus,
            handsFree,
            onTranscript: (text) => finishVoiceTranscriptRef.current(text, handsFree),
          });
          endpointDictationRef.current = controller;
        }
        // A second toggle stops recording and submits the captured audio.
        await controller!.toggle();
      } catch (cause) {
        if (endpointDictationRef.current !== controller) return;
        endpointDictationRef.current = null;
        try {
          controller?.dispose();
        } catch {
          // Cleanup must not hide the toggle failure or reject the click handler.
        }
        applyEndpointDictationStatus({
          kind: stopping ? 'transcribeError' : 'startError',
          detail: cause instanceof Error ? `${cause.name} ${cause.message}` : String(cause ?? ''),
        });
      }
      return;
    }

    endpointDictationRef.current?.dispose();
    endpointDictationRef.current = null;

    const pendingNative = nativeDictationRef.current;
    if (pendingNative) {
      if (pendingNative.stopping) return;
      if (pendingNative.stop) {
        pendingNative.stopping = true;
        setVoiceStatus(language === 'zh' ? '正在结束识别...' : 'Finishing dictation...');
        try {
          await pendingNative.stop();
        } catch (error) {
          handleNativeStopError(pendingNative, error);
        }
        return;
      }
      nativeDictationRef.current = null;
      finishVoiceTranscriptRef.current(pendingNative.partial, pendingNative.handsFree);
      pendingNative.cancel();
      setVoicePartial('');
      setVoiceStatus('');
      setIsVoiceListening(false);
      return;
    }

    const pendingBrowser = recognitionRef.current;
    if (pendingBrowser) {
      stopBrowserDictation(pendingBrowser);
      return;
    }

    const electronVoice = window.electronAPI?.voiceInput as NativeVoiceInputBridge | undefined;
    if (electronVoice?.start) {
      let started = false;
      let unsubscribePreview: (() => void) | undefined;
      const nativeStop = electronVoice.stop;
      const clearPreviewSubscription = () => {
        unsubscribePreview?.();
        unsubscribePreview = undefined;
      };
      const dictation: NativeDictationSession = {
        handsFree,
        stopping: false,
        partial: '',
        stop:
          typeof nativeStop === 'function'
            ? async () => {
                if (started) await nativeStop.call(electronVoice);
              }
            : undefined,
        cancel: () => {
          clearPreviewSubscription();
          if (started) void electronVoice.cancel?.().catch(() => {});
        },
      };
      nativeDictationRef.current = dictation;
      try {
        const available = electronVoice.isAvailable ? await electronVoice.isAvailable() : true;
        if (nativeDictationRef.current !== dictation) return;
        if (!available) {
          if (!dictation.stopping && getSpeechRecognitionConstructor()) {
            nativeDictationRef.current = null;
            startBrowserDictation(handsFree);
          } else {
            setVoiceStatus(voiceLabels.endpointRequired);
          }
          return;
        }
        setIsVoiceListening(true);
        setVoiceStatus(
          dictation.stopping
            ? language === 'zh'
              ? '正在结束识别...'
              : 'Finishing dictation...'
            : voiceLabels.cancel
        );
        started = true;
        const startWithPreview = electronVoice.startWithPreview;
        const requestId = startWithPreview ? crypto.randomUUID() : undefined;
        if (requestId) {
          unsubscribePreview = electronVoice.onPreview?.((update) => {
            if (nativeDictationRef.current === dictation && update.requestId === requestId) {
              dictation.partial = update.text;
              setVoicePartial(update.text);
            }
          });
        }
        const recognition =
          startWithPreview && requestId
            ? startWithPreview.call(electronVoice, requestId)
            : electronVoice.start();
        // A second click may arrive while availability is still being checked. Send stop
        // after start in that case so an early stop cannot leave a new capture running.
        if (dictation.stopping) {
          void dictation.stop?.().catch((error) => handleNativeStopError(dictation, error));
        }
        const result = await recognition;
        if (nativeDictationRef.current !== dictation) return;
        if (result.ok && result.transcript) {
          finishVoiceTranscriptRef.current(result.transcript, handsFree);
          setVoiceStatus('');
        } else {
          setVoiceStatus(describeVoiceStartError(result.error));
        }
      } catch (error) {
        if (nativeDictationRef.current === dictation) {
          setVoiceStatus(describeVoiceStartError(error));
        }
      } finally {
        clearPreviewSubscription();
        if (nativeDictationRef.current === dictation) {
          nativeDictationRef.current = null;
          setVoicePartial('');
          setIsVoiceListening(false);
        }
      }
      return;
    }

    startBrowserDictation(handsFree);
  };

  const compactSheet = composerWidth > 0 && composerWidth < 640;
  const emptyPermissionControl = !hasMessages && !compactSheet ? permissionControl : undefined;
  const showIdentityTray =
    !hasMessages &&
    Boolean((!compactSheet && identityControls) || emptyPermissionControl || onCancelDraft);
  const isControlsCompact = composerWidth > 0 && composerWidth < 560;
  const isControlsTight = composerWidth > 0 && composerWidth < 420;
  const isControlsIconOnly = composerWidth > 0 && composerWidth < 300;
  const canSend = canSubmitComposer && !isOtherSessionResponding && pendingImports === 0;
  // A fresh conversation uses a smaller placeholder and a lighter resting border.
  const isEmptyState = !hasMessages && !goalArmed && input === '';

  // submitButtonTooltip.*（C1-5 镜像 zh-CN-BQr_ouOR.js / en: defaultLocale 与 feature chunk）：
  // send = 发送 / Send · queue = 加入队列 / Queue · steer = 调整方向 / Steer（stop 既有文案逐字一致）。
  // contextButton.*（C2-8 镜像 zh-CN-BQr_ouOR.js / en: app-initial defaultMessage）：
  // attachButton = 添加文件等内容 / Add files and more（ariaLabel 与 tooltip 同值）——绑定到附件
  // 触发按钮；Oria 自有保留：attach（附件菜单名称/可访问名）、uploadFiles、attachFolder、
  // attachmentHint、contextButton.keyboardEquivalent（@ 为 Codex 统一建议菜单快捷键，Oria
  // @=提及、paperclip=附件，双分域不假绑定 → 待开发）。
  // dropToAttach（C2-14 R2 值采用 composer.dropOverlay.dropToAttach 值：Codex 松开即可添加/
  // Drop to attach，同 surface=附件拖放覆盖层（capabilities.attachments + isDraggingFiles）；
  // dropToReferenceChat/holdShift/shiftKey（松开以引用聊天/长按 {key} 以拖放/Shift）无
  // Shift 引用聊天拖放语义 → 待开发）。
  // 键位提示（CB-1，契约 2026-08-29-composer-hints §1.2）：queue/steer 键位由按钮内
  // Kbd 徽章承载（Codex 形态 1）；sendHint 保留为 send 按钮 tooltip（Codex 形态 2）。
  const labels = {
    zh: {
      placeholder: '输入消息，或用 @ / 唤起工具…',
      projectPlaceholder: '描述要修改、排查或实现的任务...',
      projectContext: '工作区',
      attach: '添加内容',
      attachButton: '添加文件等内容',
      uploadFiles: '上传文件',
      attachFolder: '添加文件夹或上下文',
      attachmentHint: '文件会作为本轮对话上下文使用',
      removeAttachment: '移除附件',
      removeContext: '移除上下文',
      contextDetails: '上下文详情',
      contextNote: '注释',
      voice: '听写',
      voiceTooltip: '点击开始听写',
      voiceListening: '停止听写',
      send: '发送',
      sendHint: 'Enter 发送，Shift+Enter 换行',
      queue: '加入队列',
      steer: '调整方向',
      configure: '设置',
      modelNotReady: '模型未就绪',
      previewMode: '浏览器预览模式不会连接真实 Agent。',
      agentReplaceSent: '已停止当前任务，并发送新的请求。',
      agentQueued: '已加入队列，当前任务结束后自动发送。',
      agentQueuedTitle: '等待发送',
      agentQueuedRemove: '从队列移除',
      agentCancelFailed: '当前任务未能停止，请稍后再试。',
      agentSteerSent: '已发送运行中引导。',
      agentSteerUnavailable: '当前内核暂不支持运行中引导。',
      otherTaskRunning: '另一个主任务正在运行，请等待完成后再发送。',
      goal: '目标',
      setGoal: '设置目标',
      editGoal: '编辑',
      pauseGoal: '暂停',
      resumeGoal: '继续',
      completeGoal: '完成',
      clearGoal: '清除目标',
      runAsGoal: '作为目标运行',
      dropToAttach: '松开即可添加',
      stop: '停止',
    },
    en: {
      placeholder: 'Ask anything…',
      projectPlaceholder: 'Describe the task to change, debug, or build...',
      projectContext: 'Workspace',
      attach: 'Add content',
      attachButton: 'Add files and more',
      uploadFiles: 'Upload files',
      attachFolder: 'Add folder or context',
      attachmentHint: 'Files will be used as context for this chat turn',
      removeAttachment: 'Remove attachment',
      removeContext: 'Remove context',
      contextDetails: 'Context details',
      contextNote: 'Note',
      voice: 'Dictate',
      voiceTooltip: 'Click to dictate',
      voiceListening: 'Stop dictation',
      send: 'Send',
      sendHint: 'Enter to send, Shift+Enter for newline',
      queue: 'Queue',
      steer: 'Steer',
      configure: 'Settings',
      modelNotReady: 'Model is not ready',
      previewMode: 'Browser preview will not connect to the real Agent.',
      agentReplaceSent: 'Stopped the current run and sent the new request.',
      agentQueued: 'Queued. It will send after the current run finishes.',
      agentQueuedTitle: 'Queued turns',
      agentQueuedRemove: 'Remove from queue',
      agentCancelFailed: 'The current run could not be stopped. Try again shortly.',
      agentSteerSent: 'Sent mid-run steering.',
      agentSteerUnavailable: 'The current kernel does not support mid-run steering yet.',
      otherTaskRunning: 'Another root task is running. Send after it finishes.',
      goal: 'Goal',
      setGoal: 'Set goal',
      editGoal: 'Edit',
      pauseGoal: 'Pause',
      resumeGoal: 'Resume',
      completeGoal: 'Complete',
      clearGoal: 'Clear goal',
      runAsGoal: 'Run as goal',
      dropToAttach: 'Drop to attach',
      stop: 'Stop',
    },
  }[language === 'zh' ? 'zh' : 'en'];
  const effectivePlaceholder = goalArmed
    ? language === 'zh'
      ? '描述你的目标，定义可衡量的成果，以获得最佳效果'
      : 'Describe your goal, define measurable outcomes for best results'
    : selectedProjectName
      ? labels.projectPlaceholder
      : labels.placeholder;
  const intent = documentRead(input) ? null : naturalIntent(input);
  const reviewEnabled =
    !hasDraftAttachments && !goalArmed && !isResponding && !isOtherSessionResponding;
  const effectiveSendLabel = goalArmed ? labels.setGoal : labels.send;
  const queuePanel =
    capabilities.runningSubmit === 'queue'
      ? renderQueuePanel?.({
          queuedTurns,
          onRemoveQueuedTurn,
          onMoveQueuedTurn,
          onEditQueuedTurn,
          onSendQueuedTurnNow,
          onResumeQueue,
          onFocusComposer: () => textareaRef.current?.focus(),
        })
      : null;

  return (
    <footer
      ref={footerRef}
      data-composer-shell
      className="pointer-events-none absolute bottom-0 left-0 right-0 z-panel"
      style={{ right: rightInset || undefined }}
    >
      {composerNotice}
      <form
        className="obsidian-composer-form pointer-events-auto mx-auto w-full pb-3"
        style={{ boxSizing: 'border-box', maxWidth: chatMaxWidth }}
        onSubmit={handleSubmit}
      >
        <div className="w-full">
          {attachmentError && (
            <div
              role="alert"
              aria-atomic="true"
              data-composer-attachment-error
              className="mb-2 flex items-start gap-2 whitespace-pre-line rounded-xl border border-danger/25 bg-bg-200 px-3 py-2 text-sm leading-5 text-text-100"
            >
              <span className="min-w-0 flex-1 break-words">{attachmentError}</span>
              <button
                type="button"
                aria-label={dismissLabel}
                className={noticeDismissClass}
                onClick={() => setAttachmentError('')}
              >
                <X size={14} />
              </button>
            </div>
          )}
          {voiceStatus && (
            <div
              role="status"
              aria-live="polite"
              aria-atomic="true"
              aria-label={language === 'zh' ? '听写状态' : 'Dictation status'}
              data-composer-voice-status
              data-voice-state={
                isVoiceListening
                  ? nativeDictationRef.current?.stopping
                    ? 'finishing'
                    : 'listening'
                  : !voiceDictationEnabled || voiceStatus === voiceLabels.cancel
                    ? 'idle'
                    : 'error'
              }
              className="obsidian-composer-voice-status mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-accent/25 bg-bg-200 px-3 py-2 text-sm leading-5 text-text-100"
            >
              <span className="min-w-0 flex-1">{voiceStatus}</span>
              {voiceNeedsSettings && (
                <button
                  type="button"
                  className="rounded-md bg-control px-2 py-1 text-xs hover:bg-control-hover"
                  onClick={openVoiceDictationSettings}
                >
                  {language === 'zh' ? '打开语音设置' : 'Open Voice Settings'}
                </button>
              )}
              {voiceHasError && (
                <button
                  type="button"
                  aria-label={dismissLabel}
                  className={noticeDismissClass}
                  onClick={() => setVoiceStatus('')}
                >
                  <X size={14} />
                </button>
              )}
            </div>
          )}
          <div
            data-composer-cradle={showIdentityTray || undefined}
            className={showIdentityTray ? 'obsidian-composer-cradle' : undefined}
          >
            {showIdentityTray ? (
              <div
                data-composer-identity-controls
                className="obsidian-composer-identity flex min-w-0 items-center justify-start gap-2 px-3 pt-2"
                style={{ gap: 8, justifyContent: 'flex-start' }}
              >
                {!compactSheet && identityControls}
                {emptyPermissionControl}
                {onCancelDraft ? (
                  <button
                    type="button"
                    data-composer-cancel-draft
                    aria-label={language === 'zh' ? '取消新对话' : 'Cancel new conversation'}
                    title={language === 'zh' ? '取消新对话' : 'Cancel new conversation'}
                    onClick={() => {
                      setAttachmentPaths([]);
                      setAttachmentLabels({});
                      onCancelDraft();
                    }}
                    className="ml-auto inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-500 transition-colors hover:bg-control-hover hover:text-text-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            ) : null}

            <div
              data-task-canvas-composer="true"
              data-composer-empty={isEmptyState || undefined}
              className="obsidian-composer-card task-canvas-composer relative min-w-0 rounded-2xl border"
              {...(capabilities.attachments ? dragHandlers : {})}
            >
              {capabilities.attachments && isDraggingFiles && (
                <div className="pointer-events-none absolute inset-0 z-popover flex items-center justify-center rounded-2xl border-2 border-dashed border-accent bg-accent/10 backdrop-blur-sm">
                  <div className="flex items-center gap-2 text-sm font-medium text-accent">
                    <FileUp size={18} />
                    <span>{labels.dropToAttach}</span>
                  </div>
                </div>
              )}
              {capabilities.attachments && attachmentPaths.length > 0 && (
                <div data-composer-attachments className="flex flex-wrap gap-1.5 px-3 pt-2">
                  {attachmentPaths.map((filePath) => {
                    const name = attachmentLabels[filePath] || getAttachmentName(filePath);
                    const preview = attachmentPreviews[filePath];
                    if (preview) {
                      return (
                        <ComposerImageThumb
                          key={filePath}
                          src={preview}
                          filename={name}
                          removeLabel={`${labels.removeAttachment} ${name}`}
                          onRemove={() => removeAttachment(filePath)}
                        />
                      );
                    }
                    return (
                      <span
                        key={filePath}
                        className="inline-flex max-w-[220px] items-center gap-1.5 rounded-md bg-control px-2 py-1 text-xs text-text-300"
                        title={attachmentLabels[filePath] || filePath}
                      >
                        <FileText size={14} className="shrink-0 text-text-400" />
                        <span className="truncate">{name}</span>
                        <button
                          type="button"
                          onClick={() => removeAttachment(filePath)}
                          className="ml-0.5 rounded p-0.5 text-text-500 hover:bg-control-hover hover:text-text-200"
                          aria-label={`${labels.removeAttachment} ${name}`}
                        >
                          <X size={12} />
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}

              <StatusNotice
                agentStatus={agentStatus}
                agentStatusReason={agentStatusReason}
                turnControlNotice={
                  turnControlNotice || (isOtherSessionResponding ? labels.otherTaskRunning : '')
                }
                language={language}
                onOpenSettings={onOpenSettings}
                onFocusComposer={() => textareaRef.current?.focus()}
                {...(capabilities.runningSubmit === 'queue' && !renderQueuePanel
                  ? { queuedTurns, onRemoveQueuedTurn, onMoveQueuedTurn }
                  : {})}
              />
              {queuePanel}

              {capabilities.goal && goalArmed ? (
                <div className="obsidian-composer-mode-chips flex flex-wrap items-center gap-1.5 px-3 pt-2">
                  <button
                    type="button"
                    data-composer-goal-armed
                    className="obsidian-composer-goal-pill"
                    aria-label={language === 'zh' ? '取消目标模式' : 'Cancel goal mode'}
                    title={language === 'zh' ? '取消目标模式' : 'Cancel goal mode'}
                    disabled={!cancelGoalArming || injectedGoal?.disabled}
                    onClick={cancelGoalArming}
                  >
                    <span aria-hidden="true">🎯</span>
                    <span>{language === 'zh' ? '目标模式' : 'Goal'}</span>
                    <X size={12} aria-hidden="true" />
                  </button>
                </div>
              ) : null}

              <ContextChipList
                contextChips={contextChips}
                prefetchedPaths={prefetchedPaths}
                language={language}
                activeContextChipId={activeContextChipId}
                onToggleChip={(chipId) =>
                  setActiveContextChipId((current) => (current === chipId ? null : chipId))
                }
                onRemoveChip={onRemoveContextChip}
                onUpdateChipNote={onUpdateContextChip}
                onCloseDetail={() => setActiveContextChipId(null)}
                removeLabel={labels.removeContext}
                detailLabel={labels.contextDetails}
                noteLabel={labels.contextNote}
              />

              {goalSuggestionVisible && !goalArmed ? (
                <div className="px-3 pt-2">
                  <button
                    type="button"
                    data-composer-goal-suggestion
                    className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent/10 px-2.5 py-1 text-xs font-medium text-accent hover:bg-accent/15"
                    onClick={onArmGoalFromDraft}
                  >
                    <Lightbulb size={14} />
                    {labels.runAsGoal}
                  </button>
                </div>
              ) : null}

              <ComposerRewriteFeedback
                rewrite={composerRewrite}
                discovery={rewriteDiscovery}
                language={language}
                enabled={composerTabRewriteEnabled}
              />
              {documentRead(input) && (
                <div role="status" className="mx-3 mb-1 text-xs text-text-400">
                  {language === 'zh'
                    ? '将按聊天附件发送。Oria Core 支持文本和文本型 PDF，Office 文档请先导出。'
                    : 'Send as a chat attachment. Export Office documents as text or text-based PDF for Oria Core.'}
                </div>
              )}
              {intent && (
                <div
                  role="status"
                  data-rpe-intent={intent.kind}
                  className="mx-3 mb-1 break-words text-xs text-text-400"
                >
                  {intent.kind === 'read' ? (
                    language === 'zh' ? (
                      `只读预览 · ${intent.source} 内容将发给当前模型，不写入文件`
                    ) : (
                      `Read only · Send ${intent.source} to the current model. No writes.`
                    )
                  ) : intent.kind === 'copy' ? (
                    language === 'zh' ? (
                      `${intent.style === 'pretty' ? '格式化' : '压缩'}副本 · 需审批 · ${intent.source} → ${intent.target} · 保留原件`
                    ) : (
                      `${intent.style === 'pretty' ? 'Format' : 'Minify'} · Approval required · ${intent.source} → ${intent.target} · Keep original`
                    )
                  ) : (
                    <JsonReviewDraft
                      key={JSON.stringify([
                        sessionId,
                        rewriteProfile,
                        rewriteContext?.workspacePath,
                        rewriteContext?.gitRevision,
                        input,
                        reviewEnabled,
                      ])}
                      enabled={reviewEnabled}
                      zh={language === 'zh'}
                      sessionId={sessionId}
                      input={input}
                      fill={(draft) => {
                        nextTurn.dismiss();
                        onInputChange(draft);
                        setCaretPos(draft.length);
                        textareaRef.current?.focus();
                      }}
                    />
                  )}
                </div>
              )}
              <div className="obsidian-composer-textarea-row relative">
                {nextTurn.suggestion ? (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 flex items-start gap-2 text-[length:var(--codex-chat-font-size)] leading-[var(--codex-chat-line-height)] text-text-400/55"
                  >
                    <span>{nextTurn.suggestion}</span>
                    <span className="text-xs">
                      <Kbd>Tab</Kbd>
                    </span>
                  </div>
                ) : null}
                <textarea
                  ref={textareaRef}
                  onFocus={() => setIsComposerFocused(true)}
                  onBlur={() => setIsComposerFocused(false)}
                  rows={1}
                  data-composer-input="true"
                  aria-label={effectivePlaceholder}
                  aria-keyshortcuts="Enter Shift+Enter Meta+Enter Control+Enter"
                  className={`obsidian-composer-input block max-h-[300px] min-h-[26px] w-full resize-none bg-transparent p-0 text-[length:var(--codex-chat-font-size)] leading-[var(--codex-chat-line-height)] text-text-100 outline-none placeholder:text-text-400${
                    isEmptyState ? ' placeholder:text-[14px]' : ''
                  }`}
                  onChange={(event) => {
                    if (event.target.value !== '') nextTurn.dismiss();
                    onInputChange(event.target.value);
                    setCaretPos(event.target.selectionStart ?? 0);
                  }}
                  onSelect={(event) => {
                    const target = event.target as HTMLTextAreaElement;
                    setCaretPos(target.selectionStart ?? 0);
                  }}
                  onKeyDown={handleInputKeyDown}
                  onPaste={handlePaste}
                  onCompositionStart={() => setCompositionActive(true)}
                  onCompositionEnd={() => setCompositionActive(false)}
                  placeholder={nextTurn.suggestion ? '' : effectivePlaceholder}
                  value={input}
                />
              </div>

              {composerRewrite.canUndo ? (
                <button
                  type="button"
                  onClick={composerRewrite.undoLastRewrite}
                  className="mx-3.5 mb-1 text-left text-xs text-text-400 hover:text-text-100"
                >
                  {language === 'zh' ? '撤销改写' : 'Undo rewrite'}
                </button>
              ) : null}
              {ghostVisible && !composerRewrite.preview && !rewriteDiscovery.visible ? (
                <button
                  type="button"
                  data-composer-ghost-suggestion="true"
                  aria-live="polite"
                  onClick={() => {
                    rewriteDiscovery.dismiss();
                    composerRewrite.request();
                  }}
                  className="mx-3.5 mb-1 flex items-center justify-between gap-2 rounded-md text-left text-[13px] leading-5 text-text-400 transition-colors hover:bg-control-hover hover:text-text-300"
                >
                  <span className="min-w-0 truncate">
                    {composerRewrite.pending
                      ? language === 'zh'
                        ? '正在改写…'
                        : 'Rewriting…'
                      : language === 'zh'
                        ? 'Tab 智能改写'
                        : 'Tab smart rewrite'}
                  </span>
                  <Kbd>Tab</Kbd>
                </button>
              ) : null}

              <MentionDropdown
                visible={isMentionActive && filteredMentionItems.length > 0}
                items={filteredMentionItems}
                selectedIndex={mentionSelectedIndex}
                language={language}
                onSelect={handleMentionSelect}
                onClose={() => setCaretPos(-1)}
                anchorRef={textareaRef}
              />

              <ComposerCompletionDrawer
                visible={completionKind !== null}
                kind={completionKind ?? 'slash'}
                language={language}
                loading={completionKind === 'file' && workspaceFilesLoading}
                selectedIndex={completionSelectedIndex}
                slashCommands={completionKind === 'slash' ? slashRows : []}
                showSlashCategories={slashTrigger.query === ''}
                workspaceFiles={completionKind === 'file' ? fileRows : []}
                anchorRef={textareaRef}
                onSelectSlashCommand={selectSlashCommand}
                onSelectWorkspaceFile={selectWorkspaceFile}
                onClose={() => setCaretPos(-1)}
              />

              {voicePartial && (
                <div
                  role="status"
                  className="obsidian-composer-voice-preview px-3 pb-1 text-sm text-text-400"
                  aria-label={language === 'zh' ? '听写预览' : 'Dictation preview'}
                >
                  {voicePartial}
                </div>
              )}

              {typeof coolingAssetCount === 'number' &&
                coolingAssetCount > 0 &&
                onOpenContextHygiene && (
                  <button
                    type="button"
                    data-testid="composer-hygiene-pill"
                    onClick={onOpenContextHygiene}
                    className="mx-3 mb-1 rounded-full border border-border-subtle px-2 py-0.5 text-[10px] text-text-400 hover:text-text-100"
                  >
                    {language === 'zh' ? '冷却池' : 'Cooling'} {coolingAssetCount}
                  </button>
                )}
              <InputToolbar
                capabilities={capabilities}
                language={language}
                modelProvider={modelProvider}
                modelName={modelName}
                modelPreferences={modelPreferences}
                runMode={runMode}
                showRunModeSelector={showRunModeSelector}
                compactSheet={compactSheet}
                identityControls={identityControls}
                permissionWarning={permissionWarning}
                isControlsCompact={isControlsCompact}
                isControlsTight={isControlsTight}
                isControlsIconOnly={isControlsIconOnly}
                isResponding={isResponding}
                isLocalComposerCommand={isLocalComposerCommand}
                canSend={canSend}
                hasContent={canSubmitComposer}
                voiceStatus={voiceStatus}
                isVoiceListening={isVoiceListening}
                isComposerFocused={isComposerFocused}
                voiceDictationEnabled={voiceDictationEnabled}
                textareaRef={textareaRef}
                onProviderChange={onProviderChange}
                onModelChange={onModelChange}
                onModelPreferencesChange={onModelPreferencesChange}
                onOpenSettings={onOpenSettings}
                modelSelector={modelSelector}
                onOpenFileExplorer={() => onOpenFileExplorer?.()}
                onStop={stopComposer}
                onSteerRunning={trimmedInput ? steerComposer : undefined}
                onResumeInterrupted={onResumeInterrupted}
                onToggleVoiceInput={(handsFree) => void handleToggleVoiceInput(handsFree)}
                onSelectFiles={() => void handleSelectFiles()}
                goalLabel={labels.goal}
                setGoalLabel={labels.setGoal}
                editGoalLabel={labels.editGoal}
                pauseGoalLabel={labels.pauseGoal}
                resumeGoalLabel={labels.resumeGoal}
                completeGoalLabel={labels.completeGoal}
                clearGoalLabel={labels.clearGoal}
                attachLabel={labels.attach}
                attachButtonLabel={labels.attachButton}
                uploadFilesLabel={labels.uploadFiles}
                attachFolderLabel={labels.attachFolder}
                attachmentHintLabel={labels.attachmentHint}
                voiceLabel={labels.voice}
                voiceTooltip={labels.voiceTooltip}
                voiceListeningLabel={labels.voiceListening}
                sendLabel={effectiveSendLabel}
                sendHintLabel={labels.sendHint}
                queueLabel={labels.queue}
                steerLabel={labels.steer}
                stopLabel={labels.stop}
                onInputChange={onInputChange}
                sessionId={sessionId}
                goalControl={goalControl}
                onAddGoal={onAddGoal}
                goalArmed={goalArmed}
                onCancelGoalArming={cancelGoalArming}
                planMode={planMode}
                onTogglePlanMode={onTogglePlanMode}
                permissionControl={hasMessages || compactSheet ? permissionControl : undefined}
              />
            </div>
          </div>
        </div>
      </form>
    </footer>
  );
}
