import { MessageSquare, Plus, Search, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { tLang } from '../../../shared/i18n';
import { TerminalTab } from '../../../widgets/detail-panel';
import {
  TerminalView,
  captureTerminalDiagnostic,
  detectLatestTerminalError,
} from '../../../widgets/terminal';
import type { UseTerminalSessionsReturn } from '../../chat-shell';
import type { OriaCoreDesktopWorkspaceSessionState } from '../model/desktop-workspace-state';
import {
  TERMINAL_COMMAND_EVENT,
  consumePendingTerminalCommand,
  isTerminalCommandForSession,
  type TerminalCommandDetail,
} from '../../../shared/events/workbenchEvents';

type TerminalApi = NonNullable<Window['electronAPI']['terminal']> & {
  readBuffer?: (sessionId: string, maxChars?: number) => Promise<{ ok: boolean; output: string }>;
};

export interface OriaCoreTerminalWorkspaceProps {
  sessionId: string;
  cwd: string | null;
  language: 'zh' | 'en';
  state: OriaCoreDesktopWorkspaceSessionState;
  onSelectTerminal(terminalId: string): void;
  onCloseTerminal(terminalId: string): void;
  terminalSessions: UseTerminalSessionsReturn;
  onSendToAI?(summary: string): void;
  onOpenFile?(path: string, line?: number): void;
}

export function OriaCoreTerminalWorkspace({
  sessionId,
  cwd,
  language,
  state,
  onSelectTerminal,
  onCloseTerminal,
  terminalSessions: terminals,
  onSendToAI,
  onOpenFile,
}: OriaCoreTerminalWorkspaceProps) {
  const [commandPrefill, setCommandPrefill] = useState<
    (TerminalCommandDetail & { terminalId: string }) | null
  >(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [agentSearchId, setAgentSearchId] = useState<string | null>(null);
  const [restartPending, setRestartPending] = useState(false);
  const restarting = useRef(false);
  const [diagnosticEmpty, setDiagnosticEmpty] = useState(false);
  const [dismissedHeadline, setDismissedHeadline] = useState<string | null>(null);
  const acknowledgeCommandPrefill = useCallback((requestId: string) => {
    setCommandPrefill((current) => (current?.requestId === requestId ? null : current));
  }, []);
  const handleCommand = useCallback(
    (request: TerminalCommandDetail) => {
      const interactive = terminals.activeSession ?? terminals.sessions[0];
      const terminalId = interactive?.id ?? terminals.createSession();
      if (!terminalId) return;
      terminals.setActiveSessionId(terminalId);
      onSelectTerminal(terminalId);
      setCommandPrefill({ ...request, terminalId });
    },
    [onSelectTerminal, terminals]
  );

  useEffect(() => {
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (!isTerminalCommandForSession(detail, sessionId)) return;
      const request = consumePendingTerminalCommand(sessionId);
      if (request) handleCommand(request);
    };
    window.addEventListener(TERMINAL_COMMAND_EVENT, receive);
    const pending = consumePendingTerminalCommand(sessionId);
    if (pending) handleCommand(pending);
    return () => window.removeEventListener(TERMINAL_COMMAND_EVENT, receive);
  }, [handleCommand, sessionId]);

  const selectedAgentTerminal = state.agentTerminals.find(
    (terminal) => terminal.processId === state.activeTerminalId
  );
  // The coordinator may replace the initial idle selection with a recovered PTY.
  // The workspace also tracks agent tabs and can still point at the placeholder.
  const activeInteractiveTerminal =
    terminals.activeSession ??
    terminals.sessions.find((terminal) => terminal.id === state.activeTerminalId);
  const detectedError = detectLatestTerminalError(
    selectedAgentTerminal
      ? selectedAgentTerminal.chunks.join('')
      : (activeInteractiveTerminal?.lines ?? [])
          .filter((line) => line.stream !== 'input')
          .map((line) => line.text)
          .join('')
  );
  const activeTerminalId = selectedAgentTerminal
    ? selectedAgentTerminal.processId
    : (activeInteractiveTerminal?.id ?? '');

  useEffect(() => {
    setDiagnosticEmpty(false);
    setDismissedHeadline(null);
  }, [sessionId, activeTerminalId]);

  useEffect(() => {
    if (state.activeTerminalId && selectedAgentTerminal) return;
    if (activeInteractiveTerminal && state.activeTerminalId !== activeInteractiveTerminal.id) {
      onSelectTerminal(activeInteractiveTerminal.id);
    }
  }, [activeInteractiveTerminal, onSelectTerminal, selectedAgentTerminal, state.activeTerminalId]);

  const selectTerminal = (terminalId: string) => {
    if (terminals.sessions.some((terminal) => terminal.id === terminalId)) {
      terminals.setActiveSessionId(terminalId);
    }
    onSelectTerminal(terminalId);
  };

  const closeTerminal = (terminalId: string) => {
    if (state.agentTerminals.some((terminal) => terminal.processId === terminalId)) {
      onCloseTerminal(terminalId);
    } else {
      void terminals.killSession(terminalId);
    }
  };

  const createTerminal = () => {
    const terminalId = terminals.createSession();
    terminals.setActiveSessionId(terminalId);
    onSelectTerminal(terminalId);
    void terminals.startSession(terminalId);
  };

  const context = JSON.stringify([sessionId, activeTerminalId]);
  const activeContext = useRef(context);
  activeContext.current = context;

  const restartTerminal = async () => {
    if (!activeInteractiveTerminal || restarting.current) return;
    restarting.current = true;
    setRestartPending(true);
    try {
      if (activeInteractiveTerminal.electronSessionId) await activeInteractiveTerminal.stop();
      await terminals.startSession(activeInteractiveTerminal.id);
    } catch {
      // The session controller reports stop failures in the terminal output.
    } finally {
      restarting.current = false;
      setRestartPending(false);
    }
  };

  const finishRename = () => {
    if (!renaming) return;
    const title = renaming.title.trim();
    if (title) void terminals.renameSession(renaming.id, title);
    setRenaming(null);
  };

  const sendToAI = async () => {
    const terminalId = selectedAgentTerminal
      ? `agent:${selectedAgentTerminal.processId}`
      : `interactive:${activeInteractiveTerminal?.id ?? ''}`;
    const fallbackText = selectedAgentTerminal
      ? selectedAgentTerminal.chunks.slice(-100).join('')
      : (activeInteractiveTerminal?.lines ?? [])
          .slice(-100)
          .filter((line) => line.stream !== 'input')
          .map((line) => line.text)
          .join('');
    const capture = (fallback: string) =>
      captureTerminalDiagnostic({ sessionId, terminalId, fallbackText: fallback, language });
    let summary = capture(fallbackText);
    const pty = selectedAgentTerminal ? undefined : activeInteractiveTerminal?.electronSessionId;
    if (!summary && pty && !activeInteractiveTerminal?.resetRevision) {
      try {
        const api: TerminalApi | undefined = window.electronAPI?.terminal;
        const result = await api?.readBuffer?.(pty, 12_000);
        if (activeContext.current !== context) return;
        if (result?.ok) summary = capture(result.output);
      } catch {
        if (activeContext.current !== context) return;
      }
    }
    setDiagnosticEmpty(!summary);
    if (summary) onSendToAI?.(summary);
  };

  const renderHeader = (actions: ReactNode) => (
    <>
      <div className="flex h-[38px] shrink-0 items-center gap-1 border-b border-[var(--oria-border-hairline)] px-2">
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto scrollbar-hide">
          {terminals.sessions.map((terminal, idx) => {
            const rawName = terminal.name?.trim() ?? '';
            const isOpaqueId = !rawName || /^ts-\d+(?:-\d+)?$/i.test(rawName);
            const dirName = terminal.cwd?.split(/[\\/]/).filter(Boolean).pop();
            const title = isOpaqueId
              ? dirName
                ? `${language === 'zh' ? '终端' : 'Terminal'} · ${dirName}`
                : `${language === 'zh' ? '终端' : 'Terminal'} ${idx + 1}`
              : rawName;
            const statusLabel = {
              running: language === 'zh' ? '运行中' : 'Running',
              starting: language === 'zh' ? '正在启动' : 'Starting',
              exited: language === 'zh' ? '已退出' : 'Exited',
              error: language === 'zh' ? '错误' : 'Error',
              unavailable: language === 'zh' ? '不可用' : 'Unavailable',
              idle: language === 'zh' ? '空闲' : 'Idle',
            }[terminal.status];
            const statusColor = {
              running: 'bg-success',
              starting: 'animate-pulse bg-warning',
              exited: 'bg-text-500',
              error: 'bg-danger',
              unavailable: 'bg-danger',
              idle: 'bg-text-500',
            }[terminal.status];
            const statusDot = (
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusColor}`}
                title={statusLabel}
                role="img"
                aria-label={statusLabel}
              />
            );
            return (
              <div
                key={terminal.id}
                className={`group flex h-7 shrink-0 items-center rounded-md transition-colors ${
                  activeTerminalId === terminal.id
                    ? 'bg-control/80 text-text-100'
                    : 'text-text-400 hover:bg-control/45 hover:text-text-200'
                }`}
              >
                {renaming?.id === terminal.id ? (
                  <div className="flex items-center gap-1.5 px-2">
                    {statusDot}
                    <input
                      value={renaming.title}
                      aria-label={language === 'zh' ? '终端名称' : 'Terminal name'}
                      autoFocus
                      onFocus={(event) => event.currentTarget.select()}
                      onChange={(event) =>
                        setRenaming({ id: terminal.id, title: event.target.value })
                      }
                      onBlur={finishRename}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                          event.currentTarget.blur();
                        } else if (event.key === 'Escape') {
                          setRenaming(null);
                        }
                      }}
                      className="w-28 bg-transparent text-xs outline-none"
                    />
                  </div>
                ) : (
                  <button
                    type="button"
                    aria-label={title}
                    title={terminal.cwd}
                    aria-pressed={activeTerminalId === terminal.id}
                    data-oria-core-interactive-terminal={terminal.id}
                    onClick={() => selectTerminal(terminal.id)}
                    onDoubleClick={() => setRenaming({ id: terminal.id, title })}
                    className="flex h-full max-w-40 items-center gap-1.5 pl-2 pr-1 text-xs"
                  >
                    {statusDot}
                    <span className="min-w-0 truncate" title={title}>
                      {title}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  data-oria-core-interactive-terminal-close={terminal.id}
                  onClick={() => closeTerminal(terminal.id)}
                  className="mr-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded text-text-500 opacity-70 transition-opacity hover:bg-control-hover hover:text-text-100 group-hover:opacity-100"
                  aria-label={language === 'zh' ? '关闭终端' : 'Close terminal'}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
          {state.agentTerminals.map((terminal, idx) => {
            const shortLabel = /^proc-|^ts-/i.test(terminal.processId)
              ? `${language === 'zh' ? '后台进程' : 'Process'} ${idx + 1}`
              : terminal.processId;
            return (
              <div
                key={terminal.processId}
                className={`group flex h-7 shrink-0 items-center rounded-md transition-colors ${
                  activeTerminalId === terminal.processId
                    ? 'bg-control/80 text-text-100'
                    : 'text-text-400 hover:bg-control/45 hover:text-text-200'
                }`}
              >
                <button
                  type="button"
                  data-oria-core-agent-terminal={terminal.processId}
                  aria-pressed={activeTerminalId === terminal.processId}
                  onClick={() => selectTerminal(terminal.processId)}
                  className="flex h-full max-w-36 items-center gap-1.5 truncate pl-2 pr-1 text-xs"
                >
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-text-500"
                  />
                  <span className="truncate" title={shortLabel}>
                    {shortLabel}
                  </span>
                </button>
                <button
                  type="button"
                  data-oria-core-agent-terminal-close={terminal.processId}
                  onClick={() => closeTerminal(terminal.processId)}
                  className="mr-0.5 flex h-5 w-5 items-center justify-center rounded text-text-500 opacity-70 hover:bg-control-hover hover:text-text-100 group-hover:opacity-100"
                  aria-label={tLang(language, 'oriaCore.closeTerminalView')}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
        </div>
        <button
          type="button"
          data-oria-core-new-terminal
          onClick={createTerminal}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-control/60 hover:text-text-100"
          aria-label={tLang(language, 'oriaCore.newTerminal')}
        >
          <Plus size={14} />
        </button>
        {actions}
      </div>
      {diagnosticEmpty ? (
        <div className="mb-2 flex items-center justify-between gap-2 px-2.5 py-1 text-xs text-text-500">
          <p role="status">
            {language === 'zh' ? '终端暂无可诊断的输出。' : 'No terminal output to diagnose yet.'}
          </p>
          <button
            type="button"
            aria-label={language === 'zh' ? '关闭' : 'Dismiss'}
            onClick={() => setDiagnosticEmpty(false)}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded hover:bg-control-hover hover:text-text-100"
          >
            <X size={12} />
          </button>
        </div>
      ) : null}
      {detectedError && detectedError.headline !== dismissedHeadline && onSendToAI && (
        <div
          data-testid="terminal-error-handoff"
          className="mb-2 flex min-w-0 items-center gap-2 rounded-md border border-rose-400/20 bg-rose-400/5 px-2 py-1 text-xs"
        >
          <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-rose-400" />
          <span className="min-w-0 flex-1 truncate text-text-300" title={detectedError.headline}>
            {detectedError.headline}
          </span>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={sendToAI}
            className="shrink-0 rounded bg-accent px-2 py-1 font-medium text-accent-fg"
          >
            ✦{' '}
            {language === 'zh'
              ? detectedError.line
                ? `发送第 ${detectedError.line} 行报错给 Oria`
                : '发送报错给 Oria'
              : detectedError.line
                ? `Send Line ${detectedError.line} Error to Oria`
                : 'Send Error to Oria'}
          </button>
          <button
            type="button"
            aria-label={language === 'zh' ? '关闭' : 'Dismiss'}
            onClick={() => setDismissedHeadline(detectedError.headline)}
          >
            <X size={12} />
          </button>
        </div>
      )}
    </>
  );

  const agentSearchOpen = selectedAgentTerminal?.processId === agentSearchId;
  const agentSearchLabel = language === 'zh' ? '搜索' : 'Search';
  const sendToAILabel = language === 'zh' ? '发给 AI 诊断' : 'Send to AI';
  const agentActionClass =
    'flex h-7 w-7 items-center justify-center rounded-md text-text-400 hover:bg-control-hover hover:text-text-100';

  return (
    <div className="flex h-full min-h-0 flex-col bg-transparent">
      {selectedAgentTerminal ? (
        <>
          {renderHeader(
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <button
                type="button"
                aria-label={agentSearchLabel}
                aria-expanded={agentSearchOpen}
                title={`${agentSearchLabel} (⌘F)`}
                onClick={() =>
                  setAgentSearchId(agentSearchOpen ? null : selectedAgentTerminal.processId)
                }
                className={agentActionClass}
              >
                <Search size={13} />
              </button>
              {onSendToAI && (
                <button
                  type="button"
                  data-terminal-send-to-ai
                  aria-label={sendToAILabel}
                  title={sendToAILabel}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={sendToAI}
                  className={agentActionClass}
                >
                  <MessageSquare size={13} />
                </button>
              )}
            </div>
          )}
          <div className="min-h-0 flex-1">
            <TerminalView
              key={selectedAgentTerminal.processId}
              language={language}
              searchOpen={agentSearchOpen}
              onSearchOpenChange={(open) =>
                setAgentSearchId(open ? selectedAgentTerminal.processId : null)
              }
              displayData={selectedAgentTerminal.chunks.join('')}
              renderRevision={selectedAgentTerminal.chunks.length}
              readerScope={{
                scopeId: sessionId,
                terminalId: `agent:${selectedAgentTerminal.processId}`,
                active: true,
              }}
            />
          </div>
        </>
      ) : (
        <TerminalTab
          language={language}
          hideSessionTabs
          headerToolbarSlot={renderHeader}
          workspaceRoot={cwd ?? undefined}
          onCommandPrefillApplied={acknowledgeCommandPrefill}
          commandPrefill={
            commandPrefill?.terminalId === activeInteractiveTerminal?.id
              ? (commandPrefill ?? undefined)
              : undefined
          }
          terminalCwd={cwd ?? undefined}
          terminalLines={activeInteractiveTerminal?.lines ?? []}
          terminalStatus={activeInteractiveTerminal?.status ?? 'idle'}
          terminalSessions={terminals.sessions}
          activeTerminalSessionId={activeInteractiveTerminal?.id}
          onActivateTerminalSession={selectTerminal}
          onCloseTerminalSession={closeTerminal}
          onCreateTerminalSession={createTerminal}
          onClearTerminal={() => activeInteractiveTerminal?.clear()}
          onRestartTerminal={() => void restartTerminal()}
          restartPending={restartPending}
          onSendToChat={onSendToAI ? () => void sendToAI() : undefined}
          onTerminalCommand={(command) => activeInteractiveTerminal?.write(command)}
          onOpenFile={onOpenFile}
          readerScope={
            activeInteractiveTerminal
              ? {
                  scopeId: sessionId,
                  terminalId: `interactive:${activeInteractiveTerminal.id}`,
                  active: true,
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
