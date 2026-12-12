import { useCallback, useEffect, useRef, useState } from 'react';
import type { SshTerminalTarget } from '../../../../electron/shared/ssh-terminal';
import { TerminalView } from '../../terminal';

const DISPLAY_LIMIT = 128_000;

interface TerminalState {
  name: string;
  sessionId?: string;
  status: 'starting' | 'running' | 'exited' | 'error';
  output: string;
  resetRevision: number;
}

type TerminalFactory = NonNullable<NonNullable<Window['electronAPI']['ssh']>['openTerminal']>;
type TerminalApi = NonNullable<Window['electronAPI']['terminal']>;

export function useSshQuickTerminal(openTerminal?: TerminalFactory, terminalApi?: TerminalApi) {
  const [state, setState] = useState<TerminalState>();
  const release = useRef<(() => void) | undefined>(undefined);

  useEffect(() => () => release.current?.(), []);

  const close = useCallback(() => {
    release.current?.();
    setState(undefined);
  }, []);

  const open =
    openTerminal && terminalApi
      ? async (target: SshTerminalTarget, name: string) => {
          release.current?.();
          setState({ name, status: 'starting', output: '', resetRevision: 0 });
          let sessionId: string | undefined;
          let active = true;
          const pending = new Map<string, { output: string; exited: boolean }>();
          const getPending = (id: string) => {
            const existing = pending.get(id);
            if (existing) return existing;
            if (pending.size >= 16) pending.delete(pending.keys().next().value!);
            const entry = { output: '', exited: false };
            pending.set(id, entry);
            return entry;
          };
          const unsubscribeData = terminalApi.onData((event) => {
            if (!sessionId) {
              const buffer = getPending(event.sessionId);
              buffer.output = (buffer.output + event.data).slice(-DISPLAY_LIMIT);
              return;
            }
            if (event.sessionId !== sessionId) return;
            setState((current) => {
              if (current?.sessionId !== event.sessionId) return current;
              const output = current.output + event.data;
              return output.length > DISPLAY_LIMIT
                ? {
                    ...current,
                    output: output.slice(-DISPLAY_LIMIT / 2),
                    resetRevision: current.resetRevision + 1,
                  }
                : { ...current, output };
            });
          });
          const unsubscribeExit = terminalApi.onExit((event) => {
            if (!sessionId) {
              getPending(event.sessionId).exited = true;
              return;
            }
            if (event.sessionId !== sessionId) return;
            setState((current) =>
              current?.sessionId === event.sessionId ? { ...current, status: 'exited' } : current
            );
          });
          const kill = (id: string) => {
            void terminalApi.kill(id).catch(() => undefined);
          };
          release.current = () => {
            active = false;
            unsubscribeData();
            unsubscribeExit();
            pending.clear();
            if (sessionId) kill(sessionId);
            release.current = undefined;
          };

          try {
            const created = await openTerminal(target);
            if (!active) {
              kill(created.sessionId);
              return;
            }
            sessionId = created.sessionId;
            const early = pending.get(sessionId);
            pending.clear();
            setState({
              name,
              sessionId,
              status: early?.exited || created.exited ? 'exited' : 'running',
              output: early?.output ?? '',
              resetRevision: 0,
            });
          } catch {
            if (!active) return;
            release.current?.();
            setState({ name, status: 'error', output: '', resetRevision: 0 });
          }
        }
      : undefined;

  return { state, open, close };
}

export function SshQuickTerminal({
  state,
  labels,
  onClose,
}: {
  state: TerminalState;
  labels: Record<string, string>;
  onClose: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const { name, sessionId, status, output, resetRevision } = state;
  useEffect(() => {
    panel.current?.scrollIntoView?.({ block: 'nearest' });
  }, [name]);

  return (
    <section
      ref={panel}
      aria-label={`${labels.sshOpenTerminal}: ${name}`}
      className="rounded-md border border-border"
    >
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <p className="min-w-0 truncate text-sm font-medium text-text-100" title={name}>
          {name}
        </p>
        <button
          type="button"
          className="min-h-8 rounded-md border border-border px-2.5 text-xs hover:bg-control-hover"
          onClick={onClose}
        >
          {labels.sshCloseTerminal}
        </button>
      </div>
      {status === 'starting' && (
        <p className="px-3 pb-2 text-xs text-text-400" role="status">
          {labels.sshTerminalOpening}
        </p>
      )}
      {status === 'error' && (
        <p className="px-3 pb-2 text-xs text-warning" role="alert">
          {labels.sshTerminalLaunchFailed}
        </p>
      )}
      {sessionId && (
        <div className="h-80 max-h-[50vh] min-h-36 overflow-hidden">
          <TerminalView
            key={sessionId}
            sessionId={sessionId}
            displayData={output}
            resetRevision={resetRevision}
            autoFocus={status === 'running'}
            allowLocalFileDrop={false}
          />
        </div>
      )}
      {status === 'exited' && (
        <p className="px-3 py-2 text-xs text-text-400" role="status">
          {labels.sshTerminalExited}
        </p>
      )}
    </section>
  );
}
