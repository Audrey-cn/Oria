import { useCallback, useEffect, useRef, useState } from 'react';
import type { TerminalLine, TerminalStatus } from '../../../entities/run';

interface TerminalMetadata {
  sessionId: string;
  cwd: string;
  shell: string;
}

function createLine(stream: TerminalLine['stream'], text: string): TerminalLine {
  return {
    id: `terminal-line-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    stream,
    text,
    timestamp: new Date(),
  };
}

export function useTerminalSession(taskSessionId?: string) {
  const [metadata, setMetadata] = useState<TerminalMetadata | null>(null);
  const [status, setStatus] = useState<TerminalStatus>(
    window.electronAPI?.terminal ? 'idle' : 'unavailable'
  );
  const [lines, setLines] = useState<TerminalLine[]>([]);
  const sessionIdRef = useRef<string | null>(null);

  const appendLine = useCallback((line: TerminalLine) => {
    setLines((current) => [...current, line].slice(-400));
  }, []);

  useEffect(() => {
    const api = window.electronAPI?.terminal;
    if (!api) {
      setStatus('unavailable');
      return;
    }

    const unsubscribeData = api.onData((event) => {
      if (event.sessionId !== sessionIdRef.current) return;
      appendLine({
        id: `terminal-line-${event.timestamp}-${Math.random().toString(36).slice(2, 8)}`,
        stream: 'stdout',
        text: event.data,
        timestamp: new Date(event.timestamp),
      });
      setStatus('running');
    });

    const unsubscribeExit = api.onExit((event) => {
      if (event.sessionId !== sessionIdRef.current) return;
      setStatus('exited');
      appendLine(createLine('system', `Terminal exited with code ${event.code ?? 'null'}.\n`));
    });

    return () => {
      unsubscribeData();
      unsubscribeExit();
    };
  }, [appendLine]);

  const start = useCallback(async () => {
    const api = window.electronAPI?.terminal;
    if (!api) {
      setStatus('unavailable');
      return null;
    }
    if (sessionIdRef.current) {
      return metadata;
    }

    setStatus('starting');
    try {
      if (!taskSessionId?.trim()) {
        throw new Error('A task session is required to start a terminal.');
      }
      const created = await api.create({ sessionId: taskSessionId });
      sessionIdRef.current = created.sessionId;
      const nextMetadata = {
        sessionId: created.sessionId,
        cwd: created.cwd,
        shell: created.shell,
      };
      setMetadata(nextMetadata);
      setStatus(created.status === 'starting' ? 'running' : created.status);
      return nextMetadata;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to start terminal.';
      setStatus('error');
      appendLine(createLine('system', `${message}\n`));
      return null;
    }
  }, [appendLine, metadata, taskSessionId]);

  const write = useCallback(
    async (command: string) => {
      const api = window.electronAPI?.terminal;
      if (!api) {
        setStatus('unavailable');
        return;
      }

      let activeSessionId = sessionIdRef.current;
      if (!activeSessionId) {
        const created = await start();
        activeSessionId = created?.sessionId ?? null;
      }
      if (!activeSessionId) return;

      appendLine(createLine('input', `${command}\n`));
      const result = await api.write(activeSessionId, `${command}\n`);
      if (!result.ok) {
        setStatus('error');
        appendLine(createLine('system', `${result.error || 'Terminal write failed.'}\n`));
      }
    },
    [appendLine, start]
  );

  const stop = useCallback(async () => {
    const api = window.electronAPI?.terminal;
    const activeSessionId = sessionIdRef.current;
    if (!api || !activeSessionId) return;

    await api.kill(activeSessionId);
    sessionIdRef.current = null;
    setMetadata(null);
    setStatus('exited');
  }, []);

  const clear = useCallback(() => {
    setLines([]);
  }, []);

  return {
    clear,
    lines,
    metadata,
    start,
    status,
    stop,
    write,
  };
}
