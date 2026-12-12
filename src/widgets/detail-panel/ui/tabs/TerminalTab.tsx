import { ArrowDown, MessageSquare, RotateCw, Trash2, X, Search, Plus } from 'lucide-react';
import {
  FormEvent,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import type { AppSettings } from '../../../../types';
import type { TerminalLine, TerminalStatus } from '../../../../entities/run';

const TerminalView = lazy(async () => {
  const terminalWidget = await import('../../../terminal');
  return { default: terminalWidget.TerminalView };
});

const TERMINAL_BOTTOM_THRESHOLD_PX = 64;

function isTerminalNearBottom(element: HTMLElement) {
  return (
    element.scrollHeight - element.scrollTop - element.clientHeight <= TERMINAL_BOTTOM_THRESHOLD_PX
  );
}

function terminalTextClass(stream: TerminalLine['stream']) {
  if (stream === 'stderr') return 'text-danger';
  if (stream === 'system') return 'text-text-400';
  if (stream === 'input') return 'text-accent-brand';
  return 'text-text-100';
}

function terminalStatusDotClass(status: TerminalStatus) {
  if (status === 'running' || status === 'starting') return 'bg-warning animate-pulse';
  if (status === 'error' || status === 'unavailable') return 'bg-danger';
  if (status === 'exited') return 'bg-text-500';
  return 'bg-success';
}

function basename(path?: string) {
  if (!path) return '';
  return path.split(/[\\/]/).filter(Boolean).pop() || path;
}

export interface TerminalTabSessionSummary {
  id: string;
  name?: string;
  electronSessionId?: string;
  cwd?: string;
  lines: TerminalLine[];
  status: TerminalStatus;
  renderRevision: number;
  resetRevision: number;
}

interface TerminalTabProps {
  language: AppSettings['language'];
  terminalCwd?: string;
  terminalLines: TerminalLine[];
  terminalStatus: TerminalStatus;
  terminalSessions?: TerminalTabSessionSummary[];
  activeTerminalSessionId?: string;
  hideSessionTabs?: boolean;
  headerToolbarSlot?: (actions: ReactNode) => ReactNode;
  workspaceRoot?: string;
  onActivateTerminalSession?: (id: string) => void;
  onCloseTerminalSession?: (id: string) => void;
  onRenameTerminalSession?: (id: string, name: string) => void;
  onCreateTerminalSession?: () => void;
  onClearTerminal: () => void;
  onRestartTerminal: () => void;
  restartPending?: boolean;
  onSendToChat?: () => void;
  onTerminalCommand: (command: string) => void;
  onOpenFile?: (path: string, line?: number) => void;
  readerScope?: { scopeId: string; terminalId: string; active: boolean };
  commandPrefill?: { requestId: string; command: string };
  onCommandPrefillApplied?(requestId: string): void;
}

const copy = {
  zh: {
    terminalCommand: '\u8f93\u5165\u547d\u4ee4',
    terminalUnavailable: '终端暂时不可用。',
    terminalExited: '终端会话已结束。',
    terminalError: '终端意外停止。',
    restartTerminal: '重启终端',
    terminalIdle: '\u8f93\u5165\u547d\u4ee4\u542f\u52a8\u7ec8\u7aef\u3002',
    clear: '\u6e05\u7a7a',
    restart: '\u91cd\u542f',
    run: '\u8fd0\u884c',
    jumpLatest: '\u8df3\u5230\u6700\u65b0',
    newOutput: '\u6709\u65b0\u8f93\u51fa',
    terminalLabel: '\u7ec8\u7aef',
    newTerminal: '\u65b0\u5efa\u7ec8\u7aef',
    closeTerminal: '\u5173\u95ed\u7ec8\u7aef',
    search: '\u641c\u7d22',
    sendToChat: '发送到对话',
    sendToAI: '发给 AI 诊断',
    sendOutput: '发送选中或最近输出到对话',
  },
  en: {
    terminalCommand: 'Type a command',
    terminalUnavailable: 'The terminal is temporarily unavailable.',
    terminalExited: 'The terminal session has ended.',
    terminalError: 'The terminal stopped unexpectedly.',
    restartTerminal: 'Restart Terminal',
    terminalIdle: 'Type a command to start the terminal.',
    clear: 'Clear',
    restart: 'Restart',
    run: 'Run',
    jumpLatest: 'Jump to latest',
    newOutput: 'New output',
    terminalLabel: 'Terminal',
    newTerminal: 'New terminal',
    closeTerminal: 'Close terminal',
    search: 'Search',
    sendToChat: 'Send to Chat',
    sendToAI: 'Send to AI',
    sendOutput: 'Send selection or recent output to chat',
  },
} satisfies Record<string, Record<string, string>>;

export function TerminalTab({
  language,
  terminalCwd,
  terminalLines,
  terminalStatus,
  terminalSessions = [],
  activeTerminalSessionId,
  hideSessionTabs = false,
  headerToolbarSlot,
  workspaceRoot,
  onActivateTerminalSession,
  onCloseTerminalSession,
  onRenameTerminalSession,
  onCreateTerminalSession,
  onClearTerminal,
  onRestartTerminal,
  restartPending = false,
  onSendToChat,
  onTerminalCommand,
  onOpenFile,
  readerScope,
  commandPrefill,
  onCommandPrefillApplied,
}: TerminalTabProps) {
  const t = copy[language === 'zh' ? 'zh' : 'en'];
  const [terminalCommand, setTerminalCommand] = useState('');
  const [searchTerminalId, setSearchTerminalId] = useState<string | null>(null);
  const terminalViewRef =
    useRef<NonNullable<ComponentProps<typeof TerminalView>['controlsRef']>['current']>(null);
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const commandInputRef = useRef<HTMLTextAreaElement>(null);
  const prefilledRequestRef = useRef<string | null>(null);
  useEffect(() => {
    if (!commandPrefill || prefilledRequestRef.current === commandPrefill.requestId) return;
    prefilledRequestRef.current = commandPrefill.requestId;
    setTerminalCommand((draft) =>
      draft.trim() ? `${draft}\n${commandPrefill.command}` : commandPrefill.command
    );
    commandInputRef.current?.focus();
    onCommandPrefillApplied?.(commandPrefill.requestId);
  }, [commandPrefill, onCommandPrefillApplied]);
  const terminalEndRef = useRef<HTMLDivElement>(null);
  const terminalScrollRef = useRef<HTMLDivElement>(null);
  const terminalScrollTopRef = useRef(0);
  const terminalShouldFollowRef = useRef(true);
  const previousTerminalLineCountRef = useRef(terminalLines.length);
  const [showTerminalJump, setShowTerminalJump] = useState(false);
  const [hasUnseenTerminalOutput, setHasUnseenTerminalOutput] = useState(false);
  const resolvedActiveTerminalSessionId = activeTerminalSessionId ?? terminalSessions[0]?.id ?? '';
  const activeTerminalSessionIndex = Math.max(
    0,
    terminalSessions.findIndex((session) => session.id === resolvedActiveTerminalSessionId)
  );
  const activeTerminalSession = terminalSessions[activeTerminalSessionIndex];
  const activeCwd = activeTerminalSession?.cwd || terminalCwd;
  const activeCwdLabel = basename(activeCwd);
  const searchOpen = searchTerminalId === resolvedActiveTerminalSessionId;
  const setSearchOpen = (open: boolean) =>
    setSearchTerminalId(open ? resolvedActiveTerminalSessionId : null);
  const activeElectronSessionId = activeTerminalSession?.electronSessionId;
  const activeTerminalStatus = activeTerminalSession?.status ?? terminalStatus;
  const terminalRecoveryMessage =
    activeTerminalStatus === 'exited'
      ? t.terminalExited
      : activeTerminalStatus === 'error'
        ? t.terminalError
        : activeTerminalStatus === 'unavailable'
          ? t.terminalUnavailable
          : null;
  const canRenderInteractiveTerminal =
    Boolean(activeElectronSessionId) &&
    (activeTerminalStatus === 'running' || activeTerminalStatus === 'starting');
  const terminalDisplayLines = activeTerminalSession?.lines ?? terminalLines;
  const terminalDisplayData = terminalDisplayLines
    .filter((line) => line.stream !== 'input')
    .map((line) => line.text)
    .join('');

  const handleClearTerminal = useCallback(() => {
    terminalViewRef.current?.clear();
    onClearTerminal();
  }, [onClearTerminal]);

  const scrollTerminalToLatest = useCallback((behavior: ScrollBehavior = 'auto') => {
    terminalEndRef.current?.scrollIntoView?.({ behavior, block: 'end' });
    terminalShouldFollowRef.current = true;
    setShowTerminalJump(false);
    setHasUnseenTerminalOutput(false);

    window.requestAnimationFrame(() => {
      const element = terminalScrollRef.current;
      if (element) {
        terminalScrollTopRef.current = element.scrollTop;
      }
    });
  }, []);

  const handleTerminalScroll = useCallback(() => {
    const element = terminalScrollRef.current;
    if (!element) return;

    terminalScrollTopRef.current = element.scrollTop;
    const atBottom = isTerminalNearBottom(element);
    terminalShouldFollowRef.current = atBottom;

    if (atBottom) {
      setShowTerminalJump(false);
      setHasUnseenTerminalOutput(false);
    } else {
      setShowTerminalJump(true);
    }
  }, []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const element = terminalScrollRef.current;
      if (!element) return;

      if (terminalShouldFollowRef.current) {
        scrollTerminalToLatest('auto');
        return;
      }

      const maxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
      element.scrollTop = Math.min(terminalScrollTopRef.current, maxScrollTop);
    });

    return () => window.cancelAnimationFrame(frame);
  }, [scrollTerminalToLatest]);

  useEffect(() => {
    const lineCountIncreased = terminalLines.length > previousTerminalLineCountRef.current;
    previousTerminalLineCountRef.current = terminalLines.length;

    if (terminalShouldFollowRef.current) {
      scrollTerminalToLatest('auto');
      return;
    }

    if (lineCountIncreased) {
      setShowTerminalJump(true);
      setHasUnseenTerminalOutput(true);
    }
  }, [scrollTerminalToLatest, terminalLines.length]);

  const handleTerminalSubmit = (event: FormEvent) => {
    event.preventDefault();
    const command = terminalCommand.trim();
    if (!command) return;
    onTerminalCommand(command);
    setTerminalCommand('');
  };

  const actionButtonClass =
    'flex h-7 w-7 items-center justify-center rounded-md text-text-400 hover:bg-control-hover hover:text-text-100 disabled:opacity-45';
  const terminalActions = (
    <div className="ml-auto flex shrink-0 items-center gap-1">
      <button
        type="button"
        onClick={() => setSearchOpen(!searchOpen)}
        className={actionButtonClass}
        title={`${t.search} (⌘F)`}
        aria-label={t.search}
        aria-expanded={searchOpen}
      >
        <Search size={13} />
      </button>
      <button
        type="button"
        onClick={handleClearTerminal}
        className={actionButtonClass}
        title={`${t.clear} (⌘K)`}
        aria-label={t.clear}
      >
        <Trash2 size={13} />
      </button>
      <button
        type="button"
        data-terminal-action="restart"
        onClick={onRestartTerminal}
        disabled={restartPending || activeTerminalStatus === 'starting'}
        className={actionButtonClass}
        title={t.restart}
        aria-label={t.restart}
      >
        <RotateCw size={13} />
      </button>
      {onSendToChat && (
        <button
          type="button"
          data-terminal-send-to-ai
          onMouseDown={(event) => event.preventDefault()}
          onClick={onSendToChat}
          title={t.sendOutput}
          aria-label={headerToolbarSlot ? t.sendToAI : undefined}
          className={
            headerToolbarSlot
              ? actionButtonClass
              : 'flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-text-300 hover:bg-control-hover hover:text-text-100'
          }
        >
          <MessageSquare size={13} />
          {!headerToolbarSlot && t.sendToChat}
        </button>
      )}
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {!hideSessionTabs && (
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">
            {terminalSessions.map((session, index) => (
              <div
                key={session.id}
                className={`group flex h-6 max-w-[160px] shrink-0 items-center gap-1.5 rounded px-2 text-[10.5px] transition-colors ${
                  session.id === resolvedActiveTerminalSessionId
                    ? 'bg-control-active text-text-100'
                    : 'bg-control text-text-400 hover:bg-control-hover hover:text-text-200'
                }`}
                data-terminal-session-pill={session.id}
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${terminalStatusDotClass(session.status)}`}
                />
                {renamingSessionId === session.id ? (
                  <input
                    aria-label={language === 'zh' ? '终端名称' : 'Terminal name'}
                    value={renameValue}
                    onChange={(event) => setRenameValue(event.target.value)}
                    onBlur={() => {
                      const name = renameValue.trim();
                      if (name) onRenameTerminalSession?.(session.id, name);
                      setRenamingSessionId(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                        event.currentTarget.blur();
                      } else if (event.key === 'Escape') {
                        setRenamingSessionId(null);
                      }
                    }}
                    className="w-full bg-transparent outline-none"
                    autoFocus
                    onFocus={(event) => event.currentTarget.select()}
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => onActivateTerminalSession?.(session.id)}
                    onDoubleClick={() => {
                      if (onRenameTerminalSession) {
                        setRenamingSessionId(session.id);
                        setRenameValue(session.name || basename(session.cwd) || `${index + 1}`);
                      }
                    }}
                    className="min-w-0 flex-1 truncate text-left"
                    title={session.cwd || `${t.terminalLabel} ${index + 1}`}
                  >
                    {session.name || basename(session.cwd) || `${index + 1}`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTerminalSession?.(session.id);
                  }}
                  className="flex h-4 w-4 shrink-0 items-center justify-center rounded opacity-0 transition-opacity hover:bg-control-hover group-hover:opacity-100"
                  aria-label={t.closeTerminal}
                >
                  <X size={10} />
                </button>
              </div>
            ))}
            {onCreateTerminalSession && (
              <button
                type="button"
                onClick={onCreateTerminalSession}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-400 hover:bg-control-hover hover:text-text-100"
                aria-label={t.newTerminal}
              >
                <Plus size={12} />
              </button>
            )}
          </div>
        </div>
      )}
      {headerToolbarSlot
        ? headerToolbarSlot(activeTerminalSession ? terminalActions : null)
        : (!hideSessionTabs || activeTerminalSession) && (
            <div className="mb-1.5 flex shrink-0 items-center gap-1">
              {activeCwdLabel && (
                <span
                  className="min-w-0 truncate rounded bg-control px-1.5 py-0.5 font-mono text-[10px] text-text-400"
                  title={activeCwd}
                >
                  {activeCwdLabel}
                </span>
              )}
              {terminalActions}
            </div>
          )}
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-lg border border-[hsl(var(--terminal-border))] bg-[hsl(var(--terminal-bg))]">
        {canRenderInteractiveTerminal || searchOpen ? (
          <Suspense
            fallback={
              <div
                className="h-full w-full bg-[hsl(var(--terminal-bg))]"
                data-terminal-view={activeElectronSessionId}
                data-terminal-loading
              />
            }
          >
            <TerminalView
              key={resolvedActiveTerminalSessionId}
              controlsRef={terminalViewRef}
              language={language === 'zh' ? 'zh' : 'en'}
              searchOpen={searchOpen}
              onSearchOpenChange={setSearchOpen}
              sessionId={canRenderInteractiveTerminal ? activeElectronSessionId : undefined}
              displayData={terminalDisplayData}
              renderRevision={activeTerminalSession?.renderRevision ?? 0}
              resetRevision={activeTerminalSession?.resetRevision ?? 0}
              cwd={activeTerminalSession?.cwd || terminalCwd}
              workspaceRoot={workspaceRoot}
              allowLocalFileDrop={canRenderInteractiveTerminal}
              onOpenFile={onOpenFile}
              readerScope={readerScope}
            />
          </Suspense>
        ) : (
          <>
            <div
              ref={terminalScrollRef}
              tabIndex={0}
              role="region"
              aria-label={t.terminalLabel}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
                  event.preventDefault();
                  setSearchOpen(true);
                }
              }}
              onScroll={handleTerminalScroll}
              className="h-full overflow-y-auto p-3 font-mono text-[12.5px] leading-[1.45] text-[hsl(var(--terminal-fg))]"
            >
              {terminalDisplayLines.length === 0 && !terminalRecoveryMessage ? (
                <div className="text-[hsl(var(--terminal-muted))]">{t.terminalIdle}</div>
              ) : (
                terminalDisplayLines.map((line) => (
                  <pre
                    key={line.id}
                    className={`whitespace-pre-wrap break-words ${terminalTextClass(line.stream)}`}
                  >
                    {line.stream === 'input' ? `> ${line.text}` : line.text}
                  </pre>
                ))
              )}
              <div ref={terminalEndRef} />
            </div>
            {showTerminalJump && (
              <button
                type="button"
                onClick={() => scrollTerminalToLatest('smooth')}
                className="absolute bottom-2 right-2 inline-flex h-7 items-center gap-1 rounded-full surface-floating px-2.5 text-[11px] text-text-300 shadow-popover transition-colors hover:bg-control-hover hover:text-text-100"
              >
                <ArrowDown size={12} />
                {hasUnseenTerminalOutput ? t.newOutput : t.jumpLatest}
              </button>
            )}
          </>
        )}
      </div>
      {terminalRecoveryMessage && (
        <div className="mt-2 flex shrink-0 flex-wrap items-center gap-2 text-xs text-text-400">
          <span role="status">{terminalRecoveryMessage}</span>
          <button
            type="button"
            onClick={onRestartTerminal}
            disabled={restartPending}
            className="rounded-md bg-control px-2 py-1 text-text-100 hover:bg-control-hover disabled:opacity-50"
          >
            {t.restartTerminal}
          </button>
        </div>
      )}
      {!canRenderInteractiveTerminal && (
        <form onSubmit={handleTerminalSubmit} className="mt-2 flex items-center gap-2">
          <textarea
            ref={commandInputRef}
            rows={Math.min(8, Math.max(1, terminalCommand.split('\n').length))}
            value={terminalCommand}
            onChange={(event) => setTerminalCommand(event.target.value)}
            disabled={activeTerminalStatus === 'unavailable'}
            placeholder={t.terminalCommand}
            className="min-h-8 min-w-0 flex-1 resize-y rounded-md bg-control px-2 py-1.5 font-mono text-xs text-text-100 outline-none transition-colors placeholder:text-text-500 focus:bg-control-hover"
          />
          <button
            type="submit"
            disabled={!terminalCommand.trim() || activeTerminalStatus === 'unavailable'}
            className="h-8 rounded-md bg-accent px-3 text-xs text-accent-fg transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-control disabled:text-text-500"
          >
            {t.run}
          </button>
        </form>
      )}
    </div>
  );
}
