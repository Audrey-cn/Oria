import { formatOriaCoreComposerError } from '../../../shared/lib/oria-core/composer-errors';
import {
  AtSign,
  ChevronDown,
  ChevronsDownUp,
  Copy,
  FileCode2,
  FilePlus,
  FilePlus2,
  FolderPlus,
  Pencil,
  RefreshCw,
  Terminal,
  Trash2,
  ChevronRight,
  Folder,
  FolderOpen,
  Loader2,
  Search,
  X,
} from 'lucide-react';
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { TurnOutcomeIndex } from '../../../entities/run';
import { dispatchComposerDiagnostic } from '../../../shared/events/workbenchEvents';
import { ContextMenu } from '../../../shared/ui/ContextMenu';
import { FileTypeIcon } from '../../../shared/ui/FileTypeIcon';
import Modal from '../../../shared/ui/Modal';
import { buildSessionToolWrittenFiles } from '../model/sessionToolWrittenFiles';
import { oriaCoreInvalidationBus } from '../model/oriaCoreInvalidationBus';
import { OriaCoreWorkspaceMutationContext } from '../hooks/oriaCoreWorkspaceMutationContext';
import { SessionTurnArtifactsPanel } from './SessionTurnArtifactsPanel';

interface ProjectFileNode {
  name: string;
  path: string;
  isDirectory: boolean;
}

interface DirectoryState {
  status: 'loading' | 'ready' | 'error';
  nodes: ProjectFileNode[];
  error?: string;
}

export interface OriaCoreProjectFileTreeProps {
  cwd: string | null;
  sessionId: string;
  language: 'zh' | 'en';
  workspaceReady?: boolean;
  workspaceAvailable?: boolean;
  workspaceMutationVersion?: number;
  bindingError?: string | null;
  turnOutcomeIndex?: TurnOutcomeIndex | null;
  activeFilePath?: string | null;
  compact?: boolean;
  /** Accepts a preview target, including an optional #L line anchor. */
  onOpenFile(path: string): void | Promise<void>;
  onOpenTerminal?(directoryPath: string): void | Promise<void>;
}

const copy = {
  zh: {
    sessionFiles: '本会话产出',
    projectFiles: '项目文件',
    filter: '筛选文件名',
    files: '文件',
    content: '内容',
    searchContent: '搜索文件内容',
    contentSearching: '正在搜索文件内容…',
    contentMinimum: '输入至少两个字符。',
    contentUnavailable: '当前环境无法搜索文件内容。',
    contentFailed: '无法搜索文件内容。',
    contentLimited: '仅显示前 100 条匹配结果。',
    reference: '引用到对话',
    clear: '清除筛选',
    loading: '正在加载文件…',
    binding: '正在连接项目工作区…',
    searching: '正在检索子文件夹…',
    limited: '已达到检索上限。可展开文件夹继续查找，或缩小筛选范围。',
    empty: '此文件夹为空。',
    noMatches: '没有匹配的文件。',
    noProject: '选择项目后即可浏览文件。',
    unavailable: '当前环境无法读取项目目录。',
    failed: '无法读取文件夹。',
    retry: '重试',
    modified: 'Git 中有更改',
    openFailed: '无法打开文件。',
    refresh: '刷新',
    collapseAll: '全部折叠',
    newFile: '新建文件',
    newFolder: '新建文件夹',
    rename: '重命名',
    trash: '移入废纸篓',
    copyPath: '复制路径',
    copyRelativePath: '复制相对路径',
    reveal: '在 Finder 中显示',
    openInEditor: '在编辑器中打开',
    terminal: '在终端打开',
    name: '名称',
    create: '创建',
    cancel: '取消',
    invalidName: '请输入有效名称，不能包含路径分隔符。',
    nameExists: '此名称已存在。',
    actionFailed: '无法完成文件操作。',
  },
  en: {
    sessionFiles: 'Session files',
    projectFiles: 'Project files',
    filter: 'Filter filenames',
    files: 'Files',
    content: 'Content',
    searchContent: 'Search file contents',
    contentSearching: 'Searching file contents…',
    contentMinimum: 'Enter at least two characters.',
    contentUnavailable: 'Content search is unavailable.',
    contentFailed: 'Unable to search file contents.',
    contentLimited: 'Showing the first 100 matches.',
    reference: 'Reference in Chat',
    clear: 'Clear filter',
    loading: 'Loading files…',
    binding: 'Preparing project files…',
    searching: 'Searching subfolders…',
    limited: 'Search limit reached. Expand folders to keep browsing, or narrow the filter.',
    empty: 'This folder is empty.',
    noMatches: 'No matching files.',
    noProject: 'Select a project to browse files.',
    unavailable: 'Project directory access is unavailable.',
    failed: 'Unable to read folder.',
    retry: 'Retry',
    modified: 'Changed in Git',
    openFailed: 'Unable to open file.',
    refresh: 'Refresh',
    collapseAll: 'Collapse All',
    newFile: 'New File',
    newFolder: 'New Folder',
    rename: 'Rename',
    trash: 'Move to Trash',
    copyPath: 'Copy Path',
    copyRelativePath: 'Copy Relative Path',
    reveal: 'Reveal in Finder',
    openInEditor: 'Open in Editor',
    terminal: 'Open in Terminal',
    name: 'Name',
    create: 'Create',
    cancel: 'Cancel',
    invalidName: 'Enter a valid name without path separators.',
    nameExists: 'An item with this name already exists.',
    actionFailed: 'Unable to complete file operation.',
  },
} as const;

const SEARCH_MAX_DIRECTORIES = 200;
const SEARCH_MAX_ENTRIES = 10_000;
const SEARCH_MAX_DEPTH = 12;
const SEARCH_MAX_MS = 5_000;

interface ContentMatch {
  path: string;
  relativePath: string;
  line: number;
  column: number;
  text: string;
}

interface ContentSearchResult {
  ok: boolean;
  matches: ContentMatch[];
  truncated: boolean;
  error?: string;
}

interface WorkspaceFileCapabilities {
  searchContent?(
    rootPath: string,
    query: string,
    options: { limit: number; sessionId?: string },
    sessionId?: string
  ): Promise<ContentSearchResult>;
  watchWorkspace?(rootPath: string, sessionId: string): Promise<{ ok: boolean; watchId?: string }>;
  unwatchWorkspace?(watchId: string): Promise<{ ok: boolean }>;
  onWorkspaceFsChanged?(
    callback: (event: { watchId: string; rootPath: string; paths: string[] }) => void
  ): () => void;
}

function workspaceFileCapabilities() {
  return window.electronAPI?.filesystem as WorkspaceFileCapabilities | undefined;
}

function highlightedSnippet(snippet: string, query: string) {
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts: React.ReactNode[] = [];
  let offset = 0;
  for (const match of snippet.matchAll(new RegExp(literal, 'giu'))) {
    const index = match.index;
    parts.push(snippet.slice(offset, index));
    parts.push(
      <mark key={index} className="rounded-sm bg-accent/20 text-text-100">
        {match[0]}
      </mark>
    );
    offset = index + match[0].length;
  }
  parts.push(snippet.slice(offset));
  return parts;
}

function normalizedPath(path: string): string {
  const normalized = path.replaceAll('\\', '/').replace(/\/+$/, '');
  return /^[a-z]:/i.test(normalized) ? normalized.toLocaleLowerCase() : normalized;
}

type NameAction = { kind: 'newFile' | 'newFolder' | 'rename'; node: ProjectFileNode };
type GitLetter = 'M' | 'A' | 'D' | 'U';

function parentPath(path: string): string {
  const parent = path.replace(/[\\/][^\\/]+[\\/]?$/, '');
  if (/^[a-z]:$/i.test(parent)) return `${parent}${path.includes('\\') ? '\\' : '/'}`;
  return parent || '/';
}

function joinPath(parent: string, name: string): string {
  const separator = parent.includes('\\') ? '\\' : '/';
  return `${parent.replace(/[\\/]+$/, '')}${separator}${name}`;
}

function isSearchExcluded(node: ProjectFileNode): boolean {
  return node.isDirectory && (node.name === 'node_modules' || node.name === '.git');
}

/** The scope key discards cached directory data and pending results on a session/project switch. */
export function OriaCoreProjectFileTree(props: OriaCoreProjectFileTreeProps) {
  return (
    <ProjectFileTreeScope
      key={`${props.sessionId}\0${props.cwd ?? ''}\0${props.workspaceReady ?? true}\0${props.workspaceAvailable ?? true}`}
      {...props}
    />
  );
}

function ProjectFileTreeScope({
  cwd,
  sessionId,
  language,
  workspaceReady = true,
  workspaceAvailable = true,
  workspaceMutationVersion,
  bindingError,
  turnOutcomeIndex,
  activeFilePath,
  compact = false,
  onOpenFile,
  onOpenTerminal,
}: OriaCoreProjectFileTreeProps) {
  const t = copy[language];
  const contextMutationVersion = useContext(OriaCoreWorkspaceMutationContext);
  const mutationVersion = workspaceMutationVersion ?? contextMutationVersion;
  const previousMutationVersion = useRef(mutationVersion);
  const sessionGroupId = useId();
  const sessionFileCount = useMemo(
    () =>
      buildSessionToolWrittenFiles(turnOutcomeIndex).reduce(
        (sum, turn) => sum + turn.files.length,
        0
      ),
    [turnOutcomeIndex]
  );
  const [sessionExpanded, setSessionExpanded] = useState(sessionFileCount > 0);
  const [query, setQuery] = useState('');
  const [searchMode, setSearchMode] = useState<'files' | 'content'>('files');
  const [contentSearch, setContentSearch] = useState<{
    query: string;
    version: number;
    result: ContentSearchResult;
  } | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [filterCollapsed, setFilterCollapsed] = useState<Set<string>>(() => new Set());
  const treeRef = useRef<HTMLUListElement>(null);
  const [directories, setDirectories] = useState<Record<string, DirectoryState>>({});
  const cache = useRef<Record<string, DirectoryState>>({});
  const pending = useRef(new Map<string, Promise<ProjectFileNode[]>>());
  const cacheGeneration = useRef(0);
  // Retain visible nodes during refresh while invalidating cached search/collapsed folders.
  const directoryGenerations = useRef(new Map<string, number>());
  const [refreshVersion, setRefreshVersion] = useState(0);
  const appliedRefreshVersion = useRef(0);
  const silentRefresh = useRef(false);
  const alive = useRef(true);
  const searchGeneration = useRef(0);
  const [searching, setSearching] = useState(false);
  const [searchLimited, setSearchLimited] = useState(false);
  const [changedPaths, setChangedPaths] = useState<Map<string, GitLetter>>(() => new Map());
  const [contextMenu, setContextMenu] = useState<{
    node: ProjectFileNode;
    x: number;
    y: number;
  } | null>(null);
  const [nameAction, setNameAction] = useState<NameAction | null>(null);
  const [name, setName] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const mutationBusy = useRef(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const contentQuery = query.trim();
  const filter = searchMode === 'files' ? contentQuery.toLocaleLowerCase() : '';
  const canReadProject = Boolean(cwd && workspaceReady && workspaceAvailable);
  const filesystem = window.electronAPI?.filesystem;
  const canMutate = canReadProject && Boolean(filesystem?.activateSessionWorkspace) && !actionBusy;
  const canSearchContent = Boolean(workspaceFileCapabilities()?.searchContent);
  const refreshFromWatch = workspaceMutationVersion !== undefined;
  const contentResult =
    contentSearch?.query === contentQuery && contentSearch.version === refreshVersion
      ? contentSearch.result
      : null;
  const contentGroups = useMemo(() => {
    const groups = new Map<string, ContentMatch[]>();
    for (const match of contentResult?.matches ?? []) {
      const group = groups.get(match.path);
      if (group) group.push(match);
      else groups.set(match.path, [match]);
    }
    return [...groups];
  }, [contentResult]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      searchGeneration.current += 1;
    };
  }, []);

  const loadDirectory = useCallback(
    (path: string, retry = false, silent = false): Promise<ProjectFileNode[]> => {
      const key = normalizedPath(path);
      if (pending.current.has(key)) return pending.current.get(key)!;
      const generation = cacheGeneration.current;
      const existing = cache.current[key];
      const fresh = directoryGenerations.current.get(key) === generation;
      if (!retry && fresh && existing?.status === 'ready') return Promise.resolve(existing.nodes);
      if (!retry && fresh && existing?.status === 'error') return Promise.resolve([]);
      const publish = (entry: DirectoryState) => {
        if (!alive.current || generation !== cacheGeneration.current) return;
        directoryGenerations.current.set(key, generation);
        cache.current = { ...cache.current, [key]: entry };
        setDirectories(cache.current);
      };
      const preserveNodes = silent || (silentRefresh.current && !fresh);
      if (!preserveNodes || existing?.status !== 'ready') {
        publish({ status: 'loading', nodes: existing?.nodes ?? [] });
      }
      const request = Promise.resolve().then(async () => {
        try {
          const readDirectory = window.electronAPI?.filesystem?.readDirectory;
          if (!readDirectory) throw new Error(t.unavailable);
          // Main process confines this read to the owned session workspace, including realpaths.
          const nodes = await readDirectory(path, sessionId);
          const sorted = [...nodes].sort(
            (a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name)
          );
          publish({ status: 'ready', nodes: sorted });
          return generation === cacheGeneration.current ? sorted : [];
        } catch (cause) {
          publish({
            status: 'error',
            nodes: [],
            error: cause instanceof Error ? cause.message : t.failed,
          });
          return [];
        } finally {
          if (pending.current.get(key) === request) pending.current.delete(key);
        }
      });
      pending.current.set(key, request);
      return request;
    },
    [sessionId, t]
  );

  const refreshProject = useCallback((silent = false) => {
    cacheGeneration.current += 1;
    searchGeneration.current += 1;
    pending.current.clear();
    silentRefresh.current = silent;
    if (!silent) {
      cache.current = {};
      setDirectories({});
    }
    setRefreshVersion((version) => version + 1);
  }, []);

  useEffect(() => {
    if (previousMutationVersion.current === mutationVersion) return;
    previousMutationVersion.current = mutationVersion;
    refreshProject(true);
  }, [mutationVersion, refreshProject]);

  useEffect(() => {
    if (mutationVersion !== null && mutationVersion !== undefined) return;
    return oriaCoreInvalidationBus.subscribe(['workspace'], () => refreshProject(true));
  }, [mutationVersion, refreshProject]);

  useEffect(() => {
    if (!canReadProject || !cwd) return;
    const fs = workspaceFileCapabilities();
    if (!fs?.watchWorkspace || !fs.onWorkspaceFsChanged || !fs.unwatchWorkspace) return;
    let cancelled = false;
    let watchId: string | undefined;
    const release = async (id: string) => {
      try {
        await fs.unwatchWorkspace?.(id);
      } catch {
        // The workspace may already have been released by the host.
      }
    };
    const unsubscribe = fs.onWorkspaceFsChanged((event) => {
      if (cancelled || !watchId || event.watchId !== watchId) return;
      // The watch ID identifies the resolved root, including symlink aliases.
      if (refreshFromWatch) refreshProject(true);
      window.dispatchEvent(new CustomEvent('oria-core:invalidate', { detail: ['workspace'] }));
    });
    void (async () => {
      try {
        const result = await fs.watchWorkspace?.(cwd, sessionId);
        if (!result?.ok || !result.watchId) return;
        if (cancelled) await release(result.watchId);
        else watchId = result.watchId;
      } catch {
        // Manual refresh remains available when the host cannot watch the workspace.
      }
    })();
    return () => {
      cancelled = true;
      unsubscribe?.();
      if (watchId) void release(watchId);
    };
  }, [canReadProject, cwd, refreshFromWatch, refreshProject, sessionId]);

  useEffect(() => {
    setContentSearch(null);
    const fs = workspaceFileCapabilities();
    const search = fs?.searchContent;
    if (searchMode !== 'content' || !canReadProject || !cwd || contentQuery.length < 2 || !search)
      return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        let result = await search.call(fs, cwd, contentQuery, { limit: 100, sessionId });
        // The first preload revision accepts the session as its final IPC argument.
        if (!cancelled && !result.ok && result.error === 'Invalid workspace search request.') {
          result = await search.call(fs, cwd, contentQuery, { limit: 100 }, sessionId);
        }
        if (!cancelled) setContentSearch({ query: contentQuery, version: refreshVersion, result });
      } catch {
        if (!cancelled)
          setContentSearch({
            query: contentQuery,
            version: refreshVersion,
            result: { ok: false, matches: [], truncated: false },
          });
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [canReadProject, contentQuery, cwd, refreshVersion, searchMode, sessionId]);

  useEffect(() => {
    if (!canReadProject || !cwd) return;
    const refreshing = appliedRefreshVersion.current !== refreshVersion;
    appliedRefreshVersion.current = refreshVersion;
    const silent = refreshing && silentRefresh.current;
    void loadDirectory(cwd, refreshing, silent);
    for (const path of expanded) void loadDirectory(path, refreshing, silent);
  }, [canReadProject, cwd, expanded, loadDirectory, refreshVersion]);

  useEffect(() => {
    if (!canReadProject || !cwd || !activeFilePath) return;
    const root = normalizedPath(cwd);
    const active = normalizedPath(activeFilePath);
    if (!active.startsWith(`${root}/`)) return;
    const folders = activeFilePath
      .replaceAll('\\', '/')
      .slice(root.length + 1)
      .split('/')
      .slice(0, -1);
    let path = cwd;
    const ancestors: string[] = [];
    for (const folder of folders) {
      path = joinPath(path, folder);
      ancestors.push(normalizedPath(path));
    }
    if (ancestors.length) setExpanded((current) => new Set([...current, ...ancestors]));
  }, [activeFilePath, canReadProject, cwd]);

  useEffect(() => {
    const readChanges = window.electronAPI?.oriaCore?.readWorkspaceChanges;
    if (!silentRefresh.current) setChangedPaths(new Map());
    if (!canReadProject || !cwd || !readChanges) return;
    let cancelled = false;
    void (async () => {
      try {
        const changes = await readChanges(sessionId);
        if (cancelled) return;
        if (!changes) {
          setChangedPaths(new Map());
          return;
        }
        const root = changes.rootPath || cwd;
        setChangedPaths(
          new Map(
            changes.changedFiles.map(
              (file) =>
                [
                  normalizedPath(
                    /^(?:\/|[a-z]:[\\/])/i.test(file.path) ? file.path : `${root}/${file.path}`
                  ),
                  file.kind === 'added'
                    ? 'A'
                    : file.kind === 'deleted'
                      ? 'D'
                      : file.kind === 'untracked'
                        ? 'U'
                        : 'M',
                ] as [string, GitLetter]
            )
          )
        );
      } catch {
        // Git is optional: directory browsing remains available outside repositories.
        if (!cancelled) setChangedPaths(new Map());
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canReadProject, cwd, sessionId, refreshVersion]);

  useEffect(() => {
    const generation = ++searchGeneration.current;
    setFilterCollapsed(new Set());
    setSearchLimited(false);
    if (!canReadProject || !filter || !cwd) {
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    void (async () => {
      const queue = [{ path: cwd, depth: 0 }];
      const visited = new Set<string>();
      const startedAt = Date.now();
      let entries = 0;
      let limited = false;
      while (queue.length > 0 && !cancelled && searchGeneration.current === generation) {
        if (
          visited.size >= SEARCH_MAX_DIRECTORIES ||
          entries >= SEARCH_MAX_ENTRIES ||
          Date.now() - startedAt >= SEARCH_MAX_MS
        ) {
          limited = true;
          break;
        }
        const next = queue.shift()!;
        const key = normalizedPath(next.path);
        if (visited.has(key)) continue;
        visited.add(key);
        const nodes = await loadDirectory(next.path);
        if (cancelled || searchGeneration.current !== generation) return;
        entries += nodes.length;
        for (const node of nodes) {
          if (!node.isDirectory || isSearchExcluded(node)) continue;
          if (next.depth >= SEARCH_MAX_DEPTH) limited = true;
          else queue.push({ path: node.path, depth: next.depth + 1 });
        }
      }
      if (!cancelled && searchGeneration.current === generation) {
        setSearching(false);
        setSearchLimited(limited);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canReadProject, cwd, filter, loadDirectory, refreshVersion]);

  const openFile = useCallback(
    (path: string) => {
      setOpenError(null);
      void Promise.resolve()
        .then(() => onOpenFile(path))
        .catch((cause: unknown) => {
          if (alive.current) setOpenError(cause instanceof Error ? cause.message : t.openFailed);
        });
    },
    [onOpenFile, t]
  );

  const beginNameAction = (kind: NameAction['kind'], node: ProjectFileNode) => {
    setActionError(null);
    setName(kind === 'rename' ? node.name : '');
    setNameAction({ kind, node });
  };

  const referenceInChat = (path: string) => {
    const root = normalizedPath(cwd ?? '');
    const relativePath = normalizedPath(path).startsWith(`${root}/`)
      ? path.replaceAll('\\', '/').slice(root.length + 1)
      : path;
    const fence = ['\x60', '"', "'"].find((quote) => !relativePath.includes(quote));
    const value =
      /[\s()[\]{}<>"'\x60]/.test(relativePath) && fence
        ? `${fence}${relativePath}${fence}`
        : relativePath;
    dispatchComposerDiagnostic({ sessionId, summary: `@file:${value}` });
  };

  const runAction = async (action: () => Promise<void>) => {
    setOpenError(null);
    try {
      await action();
    } catch (cause) {
      if (alive.current) setOpenError(cause instanceof Error ? cause.message : t.actionFailed);
    }
  };

  // Legacy create/rename/trash IPCs authorize the sender's active workspace.
  // Rebind to this owned session before calling them and fail closed on a switch.
  const authorizeMutation = async () => {
    const activate = window.electronAPI?.filesystem?.activateSessionWorkspace;
    if (!canReadProject || !activate || !alive.current) throw new Error(t.unavailable);
    const result = await activate(sessionId);
    if (!result.ok || result.workspaceKind === 'projectless')
      throw new Error(result.error || t.unavailable);
    if (!alive.current) throw new Error(t.unavailable);
  };

  const submitNameAction = async () => {
    if (!nameAction || mutationBusy.current) return;
    const nextName = name.trim();
    if (!nextName || nextName === '.' || nextName === '..' || /[\\/\0]/.test(nextName)) {
      setActionError(t.invalidName);
      return;
    }
    mutationBusy.current = true;
    setActionBusy(true);
    setActionError(null);
    try {
      const fs = window.electronAPI?.filesystem;
      if (!fs) throw new Error(t.unavailable);
      const { kind, node } = nameAction;
      const parent = kind === 'rename' || !node.isDirectory ? parentPath(node.path) : node.path;
      await authorizeMutation();
      if (kind === 'rename' && nextName === node.name) {
        setNameAction(null);
        return;
      }
      // Re-read siblings for useful conflict feedback; createOnly also prevents
      // overwriting a file that appears after this read.
      const siblings = await fs.readDirectory(parent, sessionId);
      const target = joinPath(parent, nextName);
      // Conservatively reject case/Unicode-equivalent sibling names so macOS
      // and Windows cannot overwrite an existing entry through a spelling variant.
      const collisionName = nextName.normalize('NFC').toLocaleLowerCase();
      if (
        siblings.some(
          (sibling) => sibling.name.normalize('NFC').toLocaleLowerCase() === collisionName
        )
      ) {
        throw new Error(t.nameExists);
      }
      if (!alive.current) return;
      const result =
        kind === 'newFile'
          ? await fs.writeFile(target, '', sessionId, { createOnly: true })
          : kind === 'newFolder'
            ? await fs.createDirectory(target)
            : await fs.renamePath?.(node.path, nextName);
      if (!result?.success) throw new Error(result?.error || t.actionFailed);
      oriaCoreInvalidationBus.emit(['workspace']);
      if (!alive.current) return;
      setNameAction(null);
      setExpanded((current) => new Set([...current, normalizedPath(parent)]));
      refreshProject(true);
      if (kind === 'newFile') openFile(target);
    } catch (cause) {
      if (alive.current) setActionError(cause instanceof Error ? cause.message : t.actionFailed);
    } finally {
      mutationBusy.current = false;
      if (alive.current) setActionBusy(false);
    }
  };

  const trashNode = async (node: ProjectFileNode) => {
    if (mutationBusy.current) return;
    mutationBusy.current = true;
    setActionBusy(true);
    try {
      await authorizeMutation();
      const result = await window.electronAPI?.filesystem?.trashPath?.(node.path);
      if (!result?.success) throw new Error(result?.error || t.actionFailed);
      oriaCoreInvalidationBus.emit(['workspace']);
      if (alive.current) {
        setExpanded(
          (current) =>
            new Set(
              [...current].filter(
                (path) =>
                  normalizedPath(path) !== normalizedPath(node.path) &&
                  !normalizedPath(path).startsWith(`${normalizedPath(node.path)}/`)
              )
            )
        );
        refreshProject(true);
      }
    } finally {
      mutationBusy.current = false;
      if (alive.current) setActionBusy(false);
    }
  };

  const copyPath = async (path: string) => {
    if (window.electronAPI?.writeClipboard) {
      const result = await window.electronAPI.writeClipboard(path);
      if (!result.ok) throw new Error(result.error || t.actionFailed);
    } else if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(path);
    else throw new Error(t.unavailable);
  };

  const menuItems = contextMenu
    ? (() => {
        const node = contextMenu.node;
        const isRoot = normalizedPath(node.path) === normalizedPath(cwd ?? '');
        const fs = window.electronAPI?.filesystem;
        return [
          {
            label: t.newFile,
            icon: FilePlus2,
            onClick: () => beginNameAction('newFile', node),
            disabled: !canMutate || !fs?.writeFile,
          },
          {
            label: t.newFolder,
            icon: FolderPlus,
            onClick: () => beginNameAction('newFolder', node),
            disabled: !canMutate || !fs?.createDirectory,
          },
          ...(!isRoot
            ? [
                {
                  label: t.rename,
                  icon: Pencil,
                  shortcut: 'F2',
                  onClick: () => beginNameAction('rename', node),
                  disabled: !canMutate || !fs?.renamePath,
                },
                {
                  label: t.trash,
                  icon: Trash2,
                  danger: true,
                  onClick: () => void runAction(() => trashNode(node)),
                  disabled: !canMutate || !fs?.trashPath,
                },
              ]
            : []),
          ...(!node.isDirectory
            ? [{ label: t.reference, icon: AtSign, onClick: () => referenceInChat(node.path) }]
            : []),
          {
            label: t.copyPath,
            icon: Copy,
            onClick: () => void runAction(() => copyPath(node.path)),
          },
          {
            label: t.copyRelativePath,
            icon: Copy,
            onClick: () =>
              void runAction(() =>
                copyPath(
                  isRoot
                    ? '.'
                    : node.path.replaceAll('\\', '/').slice(normalizedPath(cwd ?? '').length + 1)
                )
              ),
          },
          {
            label: t.reveal,
            icon: FolderOpen,
            disabled: !window.electronAPI?.showItemInFolder,
            onClick: () =>
              void runAction(async () => {
                const result = await window.electronAPI?.showItemInFolder?.(node.path, sessionId);
                if (!result?.ok) throw new Error(result?.error || t.actionFailed);
              }),
          },
          {
            label: t.openInEditor,
            icon: FileCode2,
            disabled: !window.electronAPI?.filesystem?.openInEditor,
            onClick: () =>
              void runAction(async () => {
                const result = await window.electronAPI?.filesystem?.openInEditor?.(
                  node.path,
                  'auto',
                  sessionId
                );
                if (!result?.ok) throw new Error(result?.error || t.actionFailed);
              }),
          },
          {
            label: t.terminal,
            icon: Terminal,
            disabled: !onOpenTerminal,
            onClick: () =>
              void runAction(async () => {
                await onOpenTerminal?.(node.isDirectory ? node.path : parentPath(node.path));
              }),
          },
        ];
      })()
    : [];

  const matchingPaths = useMemo(() => {
    const matches = new Set<string>();
    if (!filter || !cwd) return matches;
    const visit = (path: string, ancestors: Set<string>): boolean => {
      const key = normalizedPath(path);
      if (ancestors.has(key)) return false;
      const nextAncestors = new Set(ancestors).add(key);
      let found = false;
      for (const node of directories[key]?.nodes ?? []) {
        const childMatches =
          node.isDirectory && !isSearchExcluded(node) && visit(node.path, nextAncestors);
        if (node.name.toLocaleLowerCase().includes(filter) || childMatches) {
          matches.add(node.path);
          found = true;
        }
      }
      return found;
    };
    visit(cwd, new Set());
    return matches;
  }, [cwd, directories, filter]);

  const toggleFolder = (path: string) => {
    const key = normalizedPath(path);
    if (filter) {
      setFilterCollapsed((current) => {
        const next = new Set(current);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
      return;
    }
    const isExpanded = expanded.has(key);
    setExpanded((current) => {
      const next = new Set(current);
      if (isExpanded) next.delete(key);
      else next.add(key);
      return next;
    });
    if (!isExpanded) void loadDirectory(path);
  };

  const navigateTree = (
    event: KeyboardEvent<HTMLButtonElement>,
    node: ProjectFileNode,
    isExpanded: boolean
  ) => {
    if (event.key === 'F2' && !actionBusy && window.electronAPI?.filesystem?.renamePath) {
      event.preventDefault();
      beginNameAction('rename', node);
      return;
    }
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      setContextMenu({ node, x: rect.left, y: rect.bottom });
      return;
    }
    const rows = [
      ...(treeRef.current?.querySelectorAll<HTMLButtonElement>('[data-project-file-row]') ?? []),
    ];
    const index = rows.indexOf(event.currentTarget);
    let target: HTMLButtonElement | undefined;
    if (event.key === 'ArrowDown') target = rows[Math.min(index + 1, rows.length - 1)];
    else if (event.key === 'ArrowUp') target = rows[Math.max(index - 1, 0)];
    else if (event.key === 'Home') target = rows[0];
    else if (event.key === 'End') target = rows.at(-1);
    else if (event.key === 'ArrowRight' && node.isDirectory) {
      if (!isExpanded) toggleFolder(node.path);
      else
        target =
          event.currentTarget
            .closest('[role="treeitem"]')
            ?.querySelector<HTMLButtonElement>(':scope > ul [data-project-file-row]') ?? undefined;
    } else if (event.key === 'ArrowLeft') {
      if (isExpanded) toggleFolder(node.path);
      else
        target =
          event.currentTarget
            .closest('ul[role="group"]')
            ?.closest('[role="treeitem"]')
            ?.querySelector<HTMLButtonElement>(':scope > [data-project-file-row]') ?? undefined;
    } else return;
    event.preventDefault();
    target?.focus();
  };

  const renderDirectory = (
    path: string,
    depth: number,
    ancestors: Set<string>
  ): React.ReactNode => {
    const key = normalizedPath(path);
    if (ancestors.has(key)) return null;
    const nextAncestors = new Set(ancestors).add(key);
    const directory = directories[key];
    if (!directory || directory.status === 'loading') {
      return (
        <li role="none" className="px-3 py-2 text-xs text-text-500">
          <span role="status">{t.loading}</span>
        </li>
      );
    }
    if (directory.status === 'error') {
      return (
        <li role="none" className="px-3 py-2 text-xs text-text-500">
          <p
            role="alert"
            title={directory.error && formatOriaCoreComposerError(directory.error, language)}
          >
            {t.failed}
          </p>
          <button
            type="button"
            onClick={() => void loadDirectory(path, true)}
            className="mt-1 rounded px-1 text-text-200 hover:bg-control-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-ring"
          >
            {t.retry}
          </button>
        </li>
      );
    }
    const visible = filter
      ? directory.nodes.filter((node) => matchingPaths.has(node.path))
      : directory.nodes;
    if (visible.length === 0) {
      return depth === 0 || !filter ? (
        <li role="none" className="px-3 py-3 text-xs text-text-500">
          {filter ? t.noMatches : t.empty}
        </li>
      ) : null;
    }
    return visible.map((node) => {
      const isExpanded =
        node.isDirectory &&
        (filter
          ? !filterCollapsed.has(normalizedPath(node.path))
          : expanded.has(normalizedPath(node.path)));
      const FolderIcon = isExpanded ? FolderOpen : Folder;
      const changed = changedPaths.get(normalizedPath(node.path));
      const active =
        !node.isDirectory &&
        Boolean(activeFilePath) &&
        normalizedPath(node.path) === normalizedPath(activeFilePath!);
      return (
        <li key={node.path} role="none" className="group/file-row relative">
          <div
            role="treeitem"
            aria-expanded={node.isDirectory ? isExpanded : undefined}
            aria-label={node.name}
            aria-selected={active}
            data-project-file={node.path}
          >
            <button
              type="button"
              data-project-file-row
              onClick={() => (node.isDirectory ? toggleFolder(node.path) : openFile(node.path))}
              onKeyDown={(event) => navigateTree(event, node, isExpanded)}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setContextMenu({ node, x: event.clientX, y: event.clientY });
              }}
              title={node.path}
              className={`flex min-h-8 w-full items-center gap-1.5 rounded-md py-1 text-left text-xs text-text-200 hover:bg-control-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-ring ${node.isDirectory ? 'pr-2' : 'pr-8'} ${active ? 'bg-control-active' : ''} ${isSearchExcluded(node) ? 'opacity-50' : ''}`}
              style={{ paddingLeft: `${8 + depth * 14}px` }}
            >
              {node.isDirectory ? (
                isExpanded ? (
                  <ChevronDown size={12} className="shrink-0 text-text-500" />
                ) : (
                  <ChevronRight size={12} className="shrink-0 text-text-500" />
                )
              ) : (
                <span className="w-3 shrink-0" />
              )}
              {node.isDirectory ? (
                <FolderIcon size={16} aria-hidden="true" className="shrink-0 text-text-400" />
              ) : (
                <FileTypeIcon path={node.name} size={16} />
              )}
              <span className="min-w-0 flex-1 truncate">{node.name}</span>
              {changed && (
                <span
                  aria-label={t.modified}
                  title={t.modified}
                  data-project-file-modified
                  className="shrink-0 text-[10px] font-medium text-warning"
                >
                  {changed}
                </span>
              )}
            </button>
            {isExpanded && (
              <ul role="group">{renderDirectory(node.path, depth + 1, nextAncestors)}</ul>
            )}
          </div>
          {!node.isDirectory && (
            <button
              type="button"
              aria-label={t.reference}
              title={t.reference}
              onClick={() => referenceInChat(node.path)}
              className="absolute inset-y-0 right-1 my-auto h-6 rounded p-1 text-text-400 opacity-0 hover:bg-control-active hover:text-text-100 group-hover/file-row:opacity-100 group-focus-within/file-row:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-ring"
            >
              <AtSign size={13} aria-hidden="true" />
            </button>
          )}
        </li>
      );
    });
  };

  return (
    <div data-oria-core-project-file-tree className="flex h-full min-h-0 flex-col overflow-hidden">
      {!compact && (
        <section className="shrink-0 border-b border-border-subtle">
          <button
            type="button"
            aria-label={`${t.sessionFiles} (${sessionFileCount})`}
            aria-expanded={sessionExpanded}
            aria-controls={sessionGroupId}
            onClick={() => setSessionExpanded((value) => !value)}
            className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs font-medium text-text-200 hover:bg-control-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-ring"
          >
            {sessionExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <span className="flex-1">{t.sessionFiles}</span>
            <span className="text-[10px] font-normal tabular-nums text-text-500">
              {sessionFileCount}
            </span>
          </button>
          <div
            id={sessionGroupId}
            hidden={!sessionExpanded}
            className="h-56 [&_[data-session-turn-artifacts]>div:first-child]:hidden"
          >
            {sessionExpanded && (
              <SessionTurnArtifactsPanel
                language={language}
                turnOutcomeIndex={turnOutcomeIndex}
                onOpenFile={openFile}
                onOpenQuickLook={openFile}
              />
            )}
          </div>
        </section>
      )}
      <div className="shrink-0 px-3 pb-2 pt-3">
        <div className="mb-2 flex items-center gap-1">
          <span
            className="min-w-0 flex-1 truncate text-[11px] font-medium text-text-400"
            title={cwd ?? undefined}
          >
            {cwd?.split(/[\\/]/).filter(Boolean).at(-1) || t.projectFiles}
          </span>
          {(
            [
              { kind: 'newFile', Icon: FilePlus, available: Boolean(filesystem?.writeFile) },
              {
                kind: 'newFolder',
                Icon: FolderPlus,
                available: Boolean(filesystem?.createDirectory),
              },
            ] as const
          ).map(({ kind, Icon, available }) => (
            <button
              key={kind}
              type="button"
              aria-label={t[kind]}
              title={t[kind]}
              disabled={!canMutate || !available}
              onClick={() =>
                cwd && beginNameAction(kind, { path: cwd, name: cwd, isDirectory: true })
              }
              className="rounded p-1 text-text-500 hover:bg-control-hover hover:text-text-200 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-ring"
            >
              <Icon size={13} aria-hidden="true" />
            </button>
          ))}
          <button
            type="button"
            aria-label={t.refresh}
            title={t.refresh}
            disabled={!canReadProject}
            onClick={() => refreshProject()}
            className="rounded p-1 text-text-500 hover:bg-control-hover hover:text-text-200 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-ring"
          >
            <RefreshCw size={13} />
          </button>
          <button
            type="button"
            aria-label={t.collapseAll}
            title={t.collapseAll}
            disabled={!canReadProject}
            onClick={() => {
              setExpanded(new Set());
              setFilterCollapsed(
                new Set(
                  Object.values(directories).flatMap((directory) =>
                    directory.nodes
                      .filter((node) => node.isDirectory)
                      .map((node) => normalizedPath(node.path))
                  )
                )
              );
            }}
            className="rounded p-1 text-text-500 hover:bg-control-hover hover:text-text-200 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-ring"
          >
            <ChevronsDownUp size={13} />
          </button>
        </div>
        <div className="flex items-center gap-2 rounded-md border border-border-subtle bg-control px-2 has-[input:focus-visible]:outline has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-[var(--oria-accent)] has-[input:focus-visible]:outline-offset-2">
          <Search size={13} aria-hidden="true" className="shrink-0 text-text-500" />
          <input
            type="search"
            aria-label={searchMode === 'files' ? t.filter : t.searchContent}
            placeholder={searchMode === 'files' ? t.filter : t.searchContent}
            value={query}
            disabled={!canReadProject}
            onChange={(event) => setQuery(event.target.value)}
            className="h-8 min-w-0 flex-1 bg-transparent text-xs text-text-200 placeholder:text-text-500 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              aria-label={t.clear}
              onClick={() => setQuery('')}
              className="rounded p-0.5 text-text-500 hover:bg-control-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-ring"
            >
              <X size={12} />
            </button>
          )}
          <div
            role="group"
            aria-label={t.searchContent}
            className="flex shrink-0 rounded-full bg-control-active p-0.5"
          >
            {(['files', 'content'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={searchMode === mode}
                disabled={!canReadProject}
                onClick={() => setSearchMode(mode)}
                className="rounded-full px-1.5 py-0.5 text-[10px] leading-4 text-text-400 hover:text-text-100 aria-pressed:bg-control-hover aria-pressed:text-text-100 focus-visible:outline focus-visible:outline-accent-ring"
              >
                {t[mode]}
              </button>
            ))}
          </div>
        </div>
      </div>
      {openError && (
        <p role="alert" className="px-3 pb-2 text-xs text-danger [overflow-wrap:anywhere]">
          {formatOriaCoreComposerError(openError, language)}
        </p>
      )}
      {searchMode === 'files' && searching && (
        <p role="status" className="flex items-center gap-1.5 px-3 pb-2 text-[11px] text-text-500">
          <Loader2 size={11} className="animate-spin" />
          {t.searching}
        </p>
      )}
      {searchMode === 'files' && searchLimited && (
        <p role="status" className="px-3 pb-2 text-[11px] leading-4 text-text-500">
          {t.limited}
        </p>
      )}
      <div
        className="min-h-0 flex-1 overflow-auto px-2 pb-3"
        onContextMenu={(event) => {
          if (!canReadProject || !cwd) return;
          event.preventDefault();
          setContextMenu({
            node: { path: cwd, name: cwd, isDirectory: true },
            x: event.clientX,
            y: event.clientY,
          });
        }}
      >
        {!workspaceAvailable || !cwd ? (
          <p className="px-2 py-6 text-center text-xs text-text-500">{t.noProject}</p>
        ) : !workspaceReady ? (
          <p
            data-oria-core-workspace-binding
            role={bindingError ? 'alert' : 'status'}
            className="px-2 py-6 text-center text-xs text-text-500"
          >
            {bindingError ? formatOriaCoreComposerError(bindingError, language) : t.binding}
          </p>
        ) : searchMode === 'content' ? (
          !canSearchContent ||
          contentQuery.length < 2 ||
          !contentResult?.ok ||
          !contentGroups.length ? (
            <p
              role={contentResult?.ok === false ? 'alert' : 'status'}
              className="px-2 py-3 text-xs text-text-400"
            >
              {!canSearchContent
                ? t.contentUnavailable
                : contentQuery.length < 2
                  ? t.contentMinimum
                  : !contentResult
                    ? t.contentSearching
                    : !contentResult.ok
                      ? contentResult.error
                        ? formatOriaCoreComposerError(contentResult.error, language)
                        : t.contentFailed
                      : t.noMatches}
            </p>
          ) : (
            <>
              {contentResult.truncated && (
                <p role="status" className="px-2 pb-2 text-[11px] text-text-400">
                  {t.contentLimited}
                </p>
              )}
              {contentGroups.map(([path, matches]) => (
                <div key={path} role="group" aria-label={matches[0].relativePath} className="mb-2">
                  <div
                    title={matches[0].relativePath}
                    className="truncate px-2 py-1 text-xs font-medium text-text-200"
                  >
                    {matches[0].relativePath}
                  </div>
                  {matches.map((match, index) => (
                    <button
                      key={`${match.line}:${match.column}:${index}`}
                      type="button"
                      title={match.text}
                      onClick={() => openFile(`${match.path}#L${match.line}`)}
                      className="flex w-full items-baseline gap-2 rounded-md px-2 py-1 text-left font-mono text-[11px] text-text-300 hover:bg-control-hover focus-visible:outline focus-visible:outline-accent-ring"
                    >
                      <span className="shrink-0 tabular-nums text-text-500">{match.line}</span>
                      <span className="min-w-0 truncate whitespace-pre">
                        {highlightedSnippet(match.text, contentQuery)}
                      </span>
                    </button>
                  ))}
                </div>
              ))}
            </>
          )
        ) : (
          <ul ref={treeRef} role="tree" aria-label={t.projectFiles}>
            {renderDirectory(cwd, 0, new Set())}
          </ul>
        )}
      </div>
      {contextMenu && (
        <ContextMenu
          items={menuItems}
          position={contextMenu}
          onClose={() => setContextMenu(null)}
        />
      )}
      <Modal
        isOpen={Boolean(nameAction)}
        title={nameAction ? t[nameAction.kind] : undefined}
        onClose={() => {
          if (!actionBusy) setNameAction(null);
        }}
        size="dialog"
        showClose={false}
      >
        {nameAction && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submitNameAction();
            }}
          >
            <label className="block text-xs text-text-400">
              {t.name}
              <input
                autoFocus
                value={name}
                disabled={actionBusy}
                onChange={(event) => {
                  setName(event.target.value);
                  setActionError(null);
                }}
                onFocus={(event) => event.currentTarget.select()}
                className="mt-2 h-9 w-full rounded-md border border-border-subtle bg-control px-2 text-sm text-text-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2"
              />
            </label>
            {actionError && (
              <p role="alert" className="mt-2 text-xs text-danger [overflow-wrap:anywhere]">
                {formatOriaCoreComposerError(actionError, language)}
              </p>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => setNameAction(null)}
                className="rounded-md px-3 py-1.5 text-xs text-text-300 hover:bg-control-hover disabled:opacity-50"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={actionBusy || !name.trim()}
                className="flex items-center gap-1.5 rounded-md bg-control px-3 py-1.5 text-xs font-medium text-text-200 hover:bg-control-hover disabled:opacity-50"
              >
                {actionBusy && <Loader2 size={12} className="animate-spin" />}
                {nameAction.kind === 'rename' ? t.rename : t.create}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
