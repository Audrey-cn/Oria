import { useCallback, useEffect, useRef } from 'react';
import {
  createTerminalMarkerId,
  formatTerminalDigestResult,
  type TerminalDigestDraft,
  terminalDigestHasError,
  TERMINAL_QUIET_DIGEST_DELAY_MS,
  wrapTerminalCommandWithMarker,
} from '../components/ChatShell.utils';
import type { TerminalCommandCompleteEvent, TerminalSession } from './useTerminalSessions';

const MAX_TERMINAL_DIGEST_LINES = 120;

interface UseTerminalDigestRecorderOptions {
  currentSessionId: string;
  activeTerminalSession?: TerminalSession;
  activeTerminalLineCount: number;
}

export function useTerminalDigestRecorder({
  currentSessionId,
  activeTerminalSession,
  activeTerminalLineCount,
}: UseTerminalDigestRecorderOptions) {
  const terminalDigestDraftRef = useRef<TerminalDigestDraft | null>(null);

  const recordTerminalDigest = useCallback(
    (
      draft: TerminalDigestDraft,
      outputLines: TerminalSession['lines'],
      cwd?: string,
      exitCode?: number | null
    ) => {
      const rawResult = formatTerminalDigestResult(outputLines.slice(-MAX_TERMINAL_DIGEST_LINES));
      if (!rawResult) return;

      void window.electronAPI?.contextEngine?.recordToolDigest({
        sessionId: draft.sessionId,
        runId: `terminal:${draft.terminalSessionId}`,
        stepId: draft.stepId,
        toolName: 'terminal.command',
        status: terminalDigestHasError(outputLines, exitCode) ? 'error' : 'complete',
        input: {
          command: draft.command,
          cwd,
          exitCode,
        },
        rawResult,
      });
    },
    []
  );

  const handleTerminalCommandComplete = useCallback(
    (event: TerminalCommandCompleteEvent) => {
      const draft = terminalDigestDraftRef.current;
      if (!draft || draft.markerId !== event.markerId) return;
      if (draft.timer) {
        window.clearTimeout(draft.timer);
      }
      recordTerminalDigest(draft, event.outputLines, event.cwd, event.exitCode);
      terminalDigestDraftRef.current = null;
    },
    [recordTerminalDigest]
  );

  useEffect(() => {
    const draft = terminalDigestDraftRef.current;
    if (!draft || !activeTerminalSession || draft.terminalSessionId !== activeTerminalSession.id) {
      return undefined;
    }
    if (draft.markerId) return undefined;
    if (activeTerminalSession.lines.length <= draft.startedLineCount) return undefined;

    if (draft.timer) {
      window.clearTimeout(draft.timer);
    }

    draft.timer = window.setTimeout(() => {
      const latestDraft = terminalDigestDraftRef.current;
      if (
        !latestDraft ||
        !activeTerminalSession ||
        latestDraft.terminalSessionId !== activeTerminalSession.id
      ) {
        return;
      }

      const outputLines = activeTerminalSession.lines
        .slice(latestDraft.startedLineCount)
        .filter((line) => line.stream !== 'input')
        .slice(-MAX_TERMINAL_DIGEST_LINES);
      if (outputLines.length === 0) return;

      const rawResult = formatTerminalDigestResult(outputLines);
      if (!rawResult) return;

      recordTerminalDigest(latestDraft, outputLines, activeTerminalSession.cwd);
      terminalDigestDraftRef.current = null;
    }, TERMINAL_QUIET_DIGEST_DELAY_MS);

    return () => {
      if (draft.timer) {
        window.clearTimeout(draft.timer);
      }
    };
  }, [activeTerminalSession, activeTerminalLineCount, recordTerminalDigest]);

  const handleTerminalCommand = useCallback(
    (command: string) => {
      const markerId = createTerminalMarkerId();
      if (activeTerminalSession && currentSessionId) {
        terminalDigestDraftRef.current = {
          sessionId: currentSessionId,
          terminalSessionId: activeTerminalSession.id,
          stepId: `terminal:${activeTerminalSession.id}:${Date.now()}`,
          command,
          startedLineCount: activeTerminalSession.lines.length,
          markerId,
        };
      }
      activeTerminalSession?.write(wrapTerminalCommandWithMarker(command, markerId), {
        displayText: command,
        markerId,
      });
    },
    [activeTerminalSession, currentSessionId]
  );

  return {
    handleTerminalCommand,
    handleTerminalCommandComplete,
  };
}
