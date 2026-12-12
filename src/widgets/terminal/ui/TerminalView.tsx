import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import {
  makeTerminalReader,
  registerTerminalReader,
  setActiveTerminalReader,
} from '../model/terminal-buffer-reader';
import { getActiveResolvedTheme, subscribeThemeChange } from '../../../shared/lib/appTheme';
import { resolveThemeColor } from '../../../shared/lib/titlebarTheme';
import { TerminalFileLinkProvider } from '../lib/terminalFileLinks';
import { quotePathForShell, hasControlCharacter } from '../lib/terminalDropQuote';
import { X, ChevronDown, ChevronUp } from 'lucide-react';

export interface TerminalViewHandle {
  searchNext(query?: string): boolean;
  searchPrev(query?: string): boolean;
  clear(): void;
  getSelection(): string;
}

export interface TerminalViewProps {
  controlsRef?: RefObject<TerminalViewHandle | null>;
  searchOpen?: boolean;
  searchQuery?: string;
  onSearchOpenChange?: (open: boolean) => void;
  onSearchQueryChange?: (query: string) => void;
  language?: 'zh' | 'en';
  autoFocus?: boolean;
  allowLocalFileDrop?: boolean;
  sessionId?: string;
  displayData?: string;
  renderRevision?: number;
  resetRevision?: number;
  readerScope?: { scopeId: string; terminalId: string; active: boolean };
  cwd?: string;
  workspaceRoot?: string;
  onOpenFile?: (path: string, line?: number) => void;
}

export type TerminalDisplaySyncPlan =
  { kind: 'none' } | { kind: 'append'; data: string } | { kind: 'replace'; data: string };

export function planTerminalDisplaySync(
  previousData: string,
  nextData: string,
  previousResetRevision: number,
  nextResetRevision: number
): TerminalDisplaySyncPlan {
  if (previousResetRevision !== nextResetRevision) return { kind: 'replace', data: nextData };
  if (previousData === nextData) return { kind: 'none' };
  if (!previousData) return { kind: 'append', data: nextData };
  if (nextData.startsWith(previousData)) {
    return { kind: 'append', data: nextData.slice(previousData.length) };
  }

  const maxOverlap = Math.min(previousData.length, nextData.length);
  for (let length = maxOverlap; length > 0; length -= 1) {
    if (previousData.slice(-length) === nextData.slice(0, length)) {
      return { kind: 'append', data: nextData.slice(length) };
    }
  }
  return { kind: 'replace', data: nextData };
}

interface TerminalDisplayOperations {
  write: (data: string) => void | Promise<void>;
  reset: () => void | Promise<void>;
}

export class TerminalDisplaySynchronizer {
  private current = { data: '', renderRevision: 0, resetRevision: 0 };
  private queue = Promise.resolve();
  private disposed = false;

  constructor(private readonly operations: TerminalDisplayOperations) {}

  synchronize(data: string, renderRevision: number, resetRevision: number): Promise<void> {
    const operation = this.queue.then(async () => {
      if (this.disposed) return;
      const plan = planTerminalDisplaySync(
        this.current.data,
        data,
        this.current.resetRevision,
        resetRevision
      );
      if (plan.kind === 'replace') {
        await this.operations.reset();
        if (this.disposed) return;
        if (plan.data) await this.operations.write(plan.data);
      } else if (plan.kind === 'append' && plan.data) {
        await this.operations.write(plan.data);
      }
      if (this.disposed) return;
      this.current = { data, renderRevision, resetRevision };
    });
    this.queue = operation.catch(() => undefined);
    return operation;
  }

  snapshot(): { data: string; renderRevision: number; resetRevision: number } {
    return { ...this.current };
  }

  dispose(): void {
    this.disposed = true;
  }
}

interface SynchronizeTerminalSizeOptions {
  fit: () => void;
  readSize: () => { cols: number; rows: number };
  resize: (sessionId: string, cols: number, rows: number) => unknown;
  sessionId: string;
}

export function synchronizeTerminalSize({
  fit,
  readSize,
  resize,
  sessionId,
}: SynchronizeTerminalSizeOptions): { cols: number; rows: number } | undefined {
  try {
    fit();
  } catch {
    return undefined;
  }

  const { cols, rows } = readSize();
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) {
    return undefined;
  }
  void resize(sessionId, cols, rows);
  return { cols, rows };
}

// ─── Terminal palettes (Line N) ────────────────────────────────────────────
// xterm 的 canvas 无法解析 CSS 变量：`hsl(var(--token))` 只能作为 token 桥
// 声明保留在主题表里（contract），真正写进 terminal.options.theme 的必须是
// buildTerminalTheme 运行时解析出的具体 rgb/hex。
//
// Codex v26.818.41509 ANSI 暗色 16 色（app-BY4JAmsE.css block 0 逐字）：
// Black #fff / Red #f67576 / Green #85df7b / Yellow #fa994c / Blue #3d8dff /
// Magenta #b06dff / Cyan #6dcbf4 / White #999；Bright 同 block 后 8 色。
// selectionBackground = var(--color-simple-scrim) = #ffffff1a（逐字）。
const DARK_THEME = {
  background: 'hsl(var(--terminal-bg))',
  foreground: 'hsl(var(--terminal-fg))',
  cursor: 'hsl(var(--accent))',
  cursorAccent: 'hsl(var(--terminal-bg))',
  selectionBackground: '#ffffff1a',
  black: '#fff',
  red: '#f67576',
  green: '#85df7b',
  yellow: '#fa994c',
  blue: '#3d8dff',
  magenta: '#b06dff',
  cyan: '#6dcbf4',
  white: '#999',
  brightBlack: '#000',
  brightRed: '#f44a4c',
  brightGreen: '#59d24e',
  brightYellow: '#f87915',
  brightBlue: '#006aff',
  brightMagenta: '#9840ff',
  brightCyan: '#20b8ff',
  brightWhite: '#828282',
};

// Light scheme（Line N）：彩色 8 色沿用 Codex 逐值（白底仍可读）；无彩色
// 阶调取消暗色块的反转（black=#fff 在白底不可见），selection 用同 10% 黑色 scrim。
const LIGHT_THEME = {
  background: 'hsl(var(--terminal-bg))',
  foreground: 'hsl(var(--terminal-fg))',
  cursor: 'hsl(var(--accent))',
  cursorAccent: 'hsl(var(--terminal-bg))',
  selectionBackground: '#0000001a',
  black: '#242424',
  red: '#f67576',
  green: '#85df7b',
  yellow: '#fa994c',
  blue: '#3d8dff',
  magenta: '#b06dff',
  cyan: '#6dcbf4',
  white: '#999',
  brightBlack: '#828282',
  brightRed: '#f44a4c',
  brightGreen: '#59d24e',
  brightYellow: '#f87915',
  brightBlue: '#006aff',
  brightMagenta: '#9840ff',
  brightCyan: '#20b8ff',
  brightWhite: '#242424',
};

/** token → 具体色值的解析表（--terminal-bg/--terminal-fg/--accent 是 HSL 三元组）。 */
const THEME_TOKEN_FALLBACKS = {
  dark: {
    background: '#181818',
    foreground: '#dfdfdf',
    cursor: '#dfdfdf',
    cursorAccent: '#181818',
  },
  light: {
    background: '#ffffff',
    foreground: '#1a1c1f',
    cursor: '#1a1c1f',
    cursorAccent: '#ffffff',
  },
} as const;

/**
 * Materialize the xterm theme for the resolved scheme: ANSI/selection from the
 * per-scheme palette, chrome colors resolved from live CSS tokens to hex/rgba
 * (xterm's canvas cannot follow `var()`), with documented hex fallbacks.
 */
export function buildTerminalTheme(resolved: 'dark' | 'light'): ITheme {
  const base = resolved === 'dark' ? DARK_THEME : LIGHT_THEME;
  const fallbacks = THEME_TOKEN_FALLBACKS[resolved];
  const background = resolveThemeColor('--terminal-bg', resolved, true);
  return {
    ...base,
    background: background ?? fallbacks.background,
    foreground: resolveThemeColor('--terminal-fg', resolved, true) ?? fallbacks.foreground,
    cursor: resolveThemeColor('--accent', resolved, true) ?? fallbacks.cursor,
    cursorAccent: background ?? fallbacks.cursorAccent,
  };
}

function resolveFontFamily(): string {
  const mono = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim();
  if (mono) return mono;
  return "'JetBrains Mono', 'SF Mono', Menlo, Monaco, Consolas, monospace";
}

export function TerminalView({
  controlsRef,
  searchOpen: controlledSearchOpen,
  searchQuery: controlledSearchQuery,
  onSearchOpenChange,
  onSearchQueryChange,
  language = 'en',
  autoFocus,
  allowLocalFileDrop = true,
  sessionId,
  displayData = '',
  renderRevision = 0,
  resetRevision = 0,
  readerScope,
  cwd = '',
  workspaceRoot,
  onOpenFile,
}: TerminalViewProps) {
  const readerScopeId = readerScope?.scopeId;
  const readerTerminalId = readerScope?.terminalId;
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const searchAddonRef = useRef<SearchAddon | null>(null);
  const displaySynchronizerRef = useRef<TerminalDisplaySynchronizer | null>(null);
  const lastReportedSizeRef = useRef('');
  const desiredDisplayRef = useRef({ displayData, renderRevision, resetRevision });
  const [localSearchOpen, setLocalSearchOpen] = useState(false);
  const [localSearchQuery, setLocalSearchQuery] = useState('');
  const searchOpen = controlledSearchOpen ?? localSearchOpen;
  const searchQuery = controlledSearchQuery ?? localSearchQuery;
  const setSearchOpen = (open: boolean) => {
    setLocalSearchOpen(open);
    onSearchOpenChange?.(open);
  };
  const openSearchRef = useRef(setSearchOpen);
  openSearchRef.current = setSearchOpen;
  const searchInputRef = useRef<HTMLInputElement>(null);
  const openFileRef = useRef(onOpenFile);
  openFileRef.current = onOpenFile;
  const canOpenFile = Boolean(onOpenFile);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [fontSize, setFontSize] = useState(13);
  const rafRef = useRef<number>(0);
  desiredDisplayRef.current = { displayData, renderRevision, resetRevision };

  const find = useCallback(
    (direction: 'next' | 'previous', query = searchQuery) => {
      if (!query) return false;
      const options = { caseSensitive, wholeWord: false };
      return (
        (direction === 'next'
          ? searchAddonRef.current?.findNext(query, options)
          : searchAddonRef.current?.findPrevious(query, options)) ?? false
      );
    },
    [caseSensitive, searchQuery]
  );

  const closeSearch = () => {
    setSearchOpen(false);
    terminalRef.current?.focus();
  };
  const zh = language === 'zh';
  const contextMenuLanguage = useRef(language);
  contextMenuLanguage.current = language;
  const findLabel = zh ? '在终端中查找' : 'Find in terminal';

  const resizeBackend = useCallback((id: string, cols: number, rows: number) => {
    const sizeKey = `${id}:${cols}:${rows}`;
    if (lastReportedSizeRef.current === sizeKey) return undefined;
    lastReportedSizeRef.current = sizeKey;
    const request = window.electronAPI?.terminal?.resize?.(id, cols, rows);
    void request
      ?.then((result) => {
        if (!result.ok && lastReportedSizeRef.current === sizeKey) {
          lastReportedSizeRef.current = '';
        }
      })
      .catch(() => {
        if (lastReportedSizeRef.current === sizeKey) lastReportedSizeRef.current = '';
      });
    return request;
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    const terminal = new Terminal({
      theme: buildTerminalTheme(getActiveResolvedTheme()),
      fontFamily: resolveFontFamily(),
      fontSize: 13,
      lineHeight: 1.36,
      scrollback: 5000,
      cursorBlink: true,
      cursorStyle: 'bar',
      macOptionIsMeta: true,
    });

    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    const webLinksAddon = new WebLinksAddon((event, uri) => {
      event.preventDefault();
      void window.electronAPI?.openExternalUrl?.(uri);
    });

    terminal.loadAddon(fitAddon);
    terminal.loadAddon(searchAddon);
    terminal.loadAddon(webLinksAddon);

    if (canOpenFile) {
      const linkOptions = {
        cwd,
        workspaceRoot,
        onOpenFile: (path: string, line?: number) => openFileRef.current?.(path, line),
      };
      terminal.registerLinkProvider(new TerminalFileLinkProvider(linkOptions));
      terminal.parser.registerOscHandler(7, (data) => {
        const match = data.match(/^file:\/\/[^/]*(.+)$/);
        if (match) linkOptions.cwd = match[1];
        return false;
      });
    }

    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true;
      const isMac = navigator.platform.includes('Mac');
      const modKey = isMac ? event.metaKey : event.ctrlKey && event.shiftKey;

      if (modKey && event.code === 'KeyC') {
        if (terminal.hasSelection()) {
          const text = terminal.getSelection();
          void navigator.clipboard.writeText(text).catch(() => {});
          return false;
        }
        return true;
      }

      if (modKey && event.code === 'KeyV') {
        void navigator.clipboard
          .readText()
          .then((text) => {
            if (!disposed) terminal.paste(text);
          })
          .catch(() => {});
        return false;
      }

      if (event.metaKey || (!isMac && event.ctrlKey)) {
        if (event.code === 'KeyK') {
          terminal.clear();
          return false;
        }
        if (event.code === 'KeyF') {
          event.preventDefault();
          openSearchRef.current(true);
          searchInputRef.current?.focus();
          return false;
        }
        if (event.code === 'Equal' || event.code === 'NumpadAdd') {
          setFontSize((s) => Math.min(20, s + 1));
          return false;
        }
        if (event.code === 'Minus' || event.code === 'NumpadSubtract') {
          setFontSize((s) => Math.max(11, s - 1));
          return false;
        }
        if (event.code === 'Digit0' || event.code === 'Numpad0') {
          setFontSize(13);
          return false;
        }
      }

      return true;
    });

    terminal.open(container);

    terminalRef.current = terminal;
    fitAddonRef.current = fitAddon;
    searchAddonRef.current = searchAddon;
    const displaySynchronizer = new TerminalDisplaySynchronizer({
      write: (data) =>
        new Promise<void>((resolve) => {
          terminal.write(data, resolve);
        }),
      reset: () => {
        terminal.reset();
        terminal.clear();
      },
    });
    displaySynchronizerRef.current = displaySynchronizer;
    const desired = desiredDisplayRef.current;
    void displaySynchronizer
      .synchronize(desired.displayData, desired.renderRevision, desired.resetRevision)
      .catch(() => undefined);

    const api = window.electronAPI?.terminal;
    if (api?.resize && sessionId) {
      synchronizeTerminalSize({
        fit: () => fitAddon.fit(),
        readSize: () => ({ cols: terminal.cols, rows: terminal.rows }),
        resize: resizeBackend,
        sessionId,
      });
    } else {
      try {
        fitAddon.fit();
      } catch {
        // Container temporarily unmeasurable
      }
    }

    const applyThemeNow = () => {
      try {
        terminal.options.theme = buildTerminalTheme(getActiveResolvedTheme());
      } catch {
        // Theme is cosmetic
      }
    };
    applyThemeNow();
    const unsubscribeTheme = subscribeThemeChange(applyThemeNow);

    let closeContextMenu: (() => void) | undefined;
    const handleContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      closeContextMenu?.();
      const menuZh = contextMenuLanguage.current === 'zh';
      const menu = document.createElement('div');
      menu.className =
        'fixed z-50 min-w-[160px] rounded-md surface-floating shadow-popover p-1 text-xs';
      menu.style.left = `${Math.max(0, Math.min(event.clientX, window.innerWidth - 180))}px`;
      menu.style.top = `${Math.max(0, Math.min(event.clientY, window.innerHeight - 160))}px`;

      const items = [
        {
          label: menuZh ? '复制' : 'Copy',
          action: () => void navigator.clipboard.writeText(terminal.getSelection()).catch(() => {}),
        },
        {
          label: menuZh ? '粘贴' : 'Paste',
          action: () =>
            void navigator.clipboard
              .readText()
              .then((text) => {
                if (!disposed) terminal.paste(text);
              })
              .catch(() => {}),
        },
        { label: menuZh ? '全选' : 'Select All', action: () => terminal.selectAll() },
        { label: menuZh ? '清空' : 'Clear', action: () => terminal.clear() },
      ];

      items.forEach((item) => {
        const btn = document.createElement('button');
        btn.className = 'w-full px-2 py-1.5 text-left rounded hover:bg-control-hover text-text-200';
        btn.textContent = item.label;
        btn.onclick = () => {
          closeContextMenu?.();
          item.action();
        };
        menu.appendChild(btn);
      });

      document.body.appendChild(menu);
      const dismissOnEscape = (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        closeContextMenu?.();
        terminal.focus();
      };
      closeContextMenu = () => {
        menu.remove();
        document.removeEventListener('click', dismissOnClick);
        window.removeEventListener('keydown', dismissOnEscape, true);
        closeContextMenu = undefined;
      };
      const dismissOnClick = () => closeContextMenu?.();
      document.addEventListener('click', dismissOnClick);
      window.addEventListener('keydown', dismissOnEscape, true);
    };

    container.addEventListener('contextmenu', handleContextMenu);

    const handleDrop = (event: DragEvent) => {
      event.preventDefault();
      if (!allowLocalFileDrop) return;
      if (!event.dataTransfer?.files.length && !event.dataTransfer?.getData('text')) return;

      const files = Array.from(event.dataTransfer.files);
      const paths = files
        .map((file) => (file as File & { path?: string }).path || file.name)
        .filter(Boolean);

      if (paths.length === 0) return;

      const shellName = 'bash';
      const quoted = paths
        .filter((p) => !hasControlCharacter(p))
        .map((p) => quotePathForShell(p, shellName) || p)
        .join(' ');

      if (quoted && !disposed) {
        terminal.paste(`${quoted} `);
      }
    };

    const handleDragOver = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) {
        event.preventDefault();
      }
    };

    container.addEventListener('drop', handleDrop);
    container.addEventListener('dragover', handleDragOver);

    return () => {
      disposed = true;
      unsubscribeTheme();
      displaySynchronizer.dispose();
      displaySynchronizerRef.current = null;
      closeContextMenu?.();
      container.removeEventListener('contextmenu', handleContextMenu);
      container.removeEventListener('drop', handleDrop);
      container.removeEventListener('dragover', handleDragOver);
      terminal.dispose();
      terminalRef.current = null;
      fitAddonRef.current = null;
      searchAddonRef.current = null;
    };
  }, [resizeBackend, sessionId, canOpenFile, workspaceRoot, cwd, allowLocalFileDrop]);

  useEffect(() => {
    const synchronizer = displaySynchronizerRef.current;
    if (!synchronizer) return;
    void synchronizer
      .synchronize(displayData, renderRevision, resetRevision)
      .catch(() => undefined);
  }, [displayData, renderRevision, resetRevision, sessionId]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal || !readerScopeId || !readerTerminalId) return;

    return registerTerminalReader(readerScopeId, readerTerminalId, makeTerminalReader(terminal));
  }, [
    readerScopeId,
    readerTerminalId,
    sessionId,
    cwd,
    workspaceRoot,
    canOpenFile,
    allowLocalFileDrop,
  ]);

  useEffect(() => {
    if (!readerScope?.active) return;

    return setActiveTerminalReader(readerScope.scopeId, readerScope.terminalId);
  }, [
    readerScope?.active,
    readerScope?.scopeId,
    readerScope?.terminalId,
    sessionId,
    cwd,
    workspaceRoot,
    canOpenFile,
    allowLocalFileDrop,
  ]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal || !sessionId) return;

    const api = window.electronAPI?.terminal;
    if (!api) return;

    const disposable = terminal.onData((data: string) => {
      void api.write(sessionId, data).catch(() => undefined);
    });

    return () => {
      disposable.dispose();
    };
  }, [sessionId, cwd, workspaceRoot, canOpenFile, allowLocalFileDrop]);

  useEffect(() => {
    const container = containerRef.current;
    const fitAddon = fitAddonRef.current;
    const terminal = terminalRef.current;
    const api = window.electronAPI?.terminal;
    if (!container || !fitAddon || !terminal || !sessionId || !api?.resize) return;

    const reportSize = () => {
      if (container.offsetWidth === 0 || container.offsetHeight === 0) return;
      synchronizeTerminalSize({
        fit: () => fitAddon.fit(),
        readSize: () => ({ cols: terminal.cols, rows: terminal.rows }),
        resize: resizeBackend,
        sessionId,
      });
    };

    const observer = new ResizeObserver(() => {
      if (rafRef.current) return;
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = 0;
        reportSize();
      });
    });

    observer.observe(container);
    return () => {
      observer.disconnect();
      if (rafRef.current) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, [resizeBackend, sessionId, cwd, workspaceRoot, canOpenFile, allowLocalFileDrop]);

  useEffect(() => {
    if (autoFocus) terminalRef.current?.focus();
  }, [autoFocus, sessionId]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal || terminal.options.fontSize === fontSize) return;
    terminal.options.fontSize = fontSize;
    if (sessionId) {
      synchronizeTerminalSize({
        fit: () => fitAddonRef.current?.fit(),
        readSize: () => ({ cols: terminal.cols, rows: terminal.rows }),
        resize: resizeBackend,
        sessionId,
      });
    } else {
      try {
        fitAddonRef.current?.fit();
      } catch {
        // Container temporarily unmeasurable
      }
    }
  }, [fontSize, sessionId, resizeBackend, cwd, workspaceRoot, canOpenFile, allowLocalFileDrop]);

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  useEffect(() => {
    const addon = searchAddonRef.current;
    if (searchOpen && searchQuery) {
      addon?.findNext(searchQuery, { caseSensitive, wholeWord: false, incremental: true });
    } else {
      addon?.clearDecorations();
    }
  }, [
    searchOpen,
    searchQuery,
    caseSensitive,
    sessionId,
    cwd,
    workspaceRoot,
    canOpenFile,
    allowLocalFileDrop,
  ]);

  useEffect(() => {
    if (!controlsRef) return;
    controlsRef.current = {
      searchNext: (query) => find('next', query),
      searchPrev: (query) => find('previous', query),
      clear: () => terminalRef.current?.clear(),
      getSelection: () => terminalRef.current?.getSelection() ?? '',
    };
    return () => {
      controlsRef.current = null;
    };
  }, [controlsRef, find]);

  return (
    <div className="relative h-full w-full">
      <div
        ref={containerRef}
        data-terminal-view={sessionId}
        className="h-full w-full rounded-lg border border-[hsl(var(--terminal-border))] bg-[hsl(var(--terminal-bg))] p-2 shadow-none [&_.xterm]:h-full [&_.xterm-screen]:rounded-md [&_.xterm-viewport]:!bg-[hsl(var(--terminal-bg))]"
      />
      {searchOpen && (
        <div
          className="absolute right-2 top-2 z-10 flex max-w-[calc(100%_-_1rem)] items-center gap-1 rounded-md surface-floating p-1 shadow-popover"
          data-terminal-search-bar
          role="search"
          aria-label={findLabel}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              closeSearch();
            }
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
              event.preventDefault();
              searchInputRef.current?.select();
            }
          }}
        >
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(event) => {
              if (!event.target.value) terminalRef.current?.clearSelection();
              setLocalSearchQuery(event.target.value);
              onSearchQueryChange?.(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                find(event.shiftKey ? 'previous' : 'next');
              }
            }}
            aria-label={findLabel}
            placeholder={findLabel}
            className="w-36 min-w-0 rounded bg-control px-2 py-1 text-xs text-text-100 outline-none focus:bg-control-hover"
          />
          <button
            type="button"
            onClick={() => setCaseSensitive((value) => !value)}
            aria-pressed={caseSensitive}
            aria-label={zh ? '区分大小写' : 'Case sensitive'}
            title={zh ? '区分大小写' : 'Case sensitive'}
            className={`h-6 w-6 shrink-0 rounded text-xs ${caseSensitive ? 'bg-accent text-accent-fg' : 'text-text-400 hover:bg-control-hover'}`}
          >
            Aa
          </button>
          {(
            [
              [
                ChevronUp,
                zh ? '上一个 (Shift+Enter)' : 'Previous (Shift+Enter)',
                () => find('previous'),
              ],
              [ChevronDown, zh ? '下一个 (Enter)' : 'Next (Enter)', () => find('next')],
              [X, zh ? '关闭搜索 (Esc)' : 'Close search (Esc)', closeSearch],
            ] as const
          ).map(([Icon, label, action]) => (
            <button
              key={label}
              type="button"
              onClick={action}
              aria-label={label}
              title={label}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-400 hover:bg-control-hover"
            >
              <Icon size={14} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
