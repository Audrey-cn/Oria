import { useCallback, useEffect, useRef, useState } from 'react';

import { tLang } from '../../../shared/i18n';
import { assistantMessageDisplayText, userMessageDisplayText } from '../../../shared/utils';
import Modal from '../../../shared/ui/Modal';
import { projectOriaCoreHistory } from '../model/projectOriaCoreProductShell';

type TimelineReader = NonNullable<Window['electronAPI']['oriaCore']['getHistoryTimeline']>;
type AnchorReader = NonNullable<Window['electronAPI']['oriaCore']['getAnchoredHistory']>;
type TimelinePage = Awaited<ReturnType<TimelineReader>>;
type AnchoredPage = Awaited<ReturnType<AnchorReader>>;

interface HistoryBrowserProps {
  sessionId: string;
  language: string;
  readTimeline: TimelineReader;
  readAnchor: AnchorReader;
  onClose: () => void;
  onBranch?: (sessionId: string, rowId: number) => Promise<boolean>;
}

const buttonClass =
  'rounded-md px-2 py-1.5 text-xs text-text-300 hover:bg-control-hover focus-visible:outline-accent disabled:opacity-50';

export function HistoryBrowser({
  sessionId,
  language,
  readTimeline,
  readAnchor,
  onBranch,
  onClose,
}: HistoryBrowserProps) {
  const [timeline, setTimeline] = useState<TimelinePage | null>(null);
  const [anchor, setAnchor] = useState<(AnchoredPage & { rowId: number }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState<(() => void) | null>(null);
  const requestGeneration = useRef(0);
  const [branchFailed, setBranchFailed] = useState(false);
  const label = (key: string) => tLang(language, `oriaCore.historyBrowser.${key}`);

  const run = useCallback(async <T,>(fetchPage: () => Promise<T>, commit: (page: T) => void) => {
    const generation = ++requestGeneration.current;
    setBusy(true);
    setRetry(null);
    try {
      const page = await fetchPage();
      if (requestGeneration.current === generation) commit(page);
    } catch {
      if (requestGeneration.current === generation) {
        setRetry(() => () => void run(fetchPage, commit));
      }
    } finally {
      if (requestGeneration.current === generation) setBusy(false);
    }
  }, []);

  const loadTimeline = useCallback(
    (afterRowId: number) =>
      run(
        () => readTimeline({ sessionId, afterRowId }),
        (page) =>
          setTimeline((current) => {
            if (!afterRowId || !current) return page;
            const seen = new Set(current.entries.map(({ rowId }) => rowId));
            return {
              entries: [
                ...current.entries,
                ...page.entries.filter(({ rowId }) => !seen.has(rowId)),
              ],
              nextCursor: page.nextCursor,
            };
          })
      ),
    [readTimeline, run, sessionId]
  );

  useEffect(() => {
    void loadTimeline(0);
    return () => {
      requestGeneration.current += 1;
    };
  }, [loadTimeline]);
  const branch = async () => {
    if (!onBranch || !anchor) return;
    const generation = ++requestGeneration.current;
    setBusy(true);
    setBranchFailed(false);
    try {
      if (await onBranch(sessionId, anchor.rowId)) {
        if (requestGeneration.current === generation) onClose();
      } else if (requestGeneration.current === generation) {
        setBranchFailed(true);
      }
    } finally {
      if (requestGeneration.current === generation) setBusy(false);
    }
  };
  const messages = anchor
    ? projectOriaCoreHistory(anchor.messages, sessionId).messages.filter(
        ({ role }) => role === 'user' || role === 'assistant'
      )
    : [];

  return (
    <Modal isOpen onClose={onClose} title={label('title')} size="lg">
      <div aria-busy={busy} className="max-h-[65vh] space-y-3 overflow-y-auto">
        {retry && (
          <div role="alert" className="flex items-center gap-2 text-sm text-danger">
            {label('error')}
            <button type="button" className={buttonClass} onClick={retry}>
              {label('retry')}
            </button>
          </div>
        )}
        {busy && (
          <p role="status" className="text-sm text-text-400">
            {label('loading')}
          </p>
        )}
        {anchor ? (
          <>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                onClick={() => {
                  setBranchFailed(false);
                  setAnchor(null);
                }}
              >
                {label('back')}
              </button>
              {onBranch && (
                <button
                  type="button"
                  className={buttonClass}
                  disabled={busy}
                  onClick={() => void branch()}
                >
                  {label('branch')}
                </button>
              )}
            </div>
            {branchFailed && (
              <p role="alert" className="text-sm text-danger">
                {label('branchFailed')}
              </p>
            )}
            <div className="space-y-3" data-oria-core-history-preview>
              {messages.map((message) => (
                <article key={message.id} className="rounded-md border border-border-subtle p-2">
                  <h3 className="text-xs text-text-400">{label(message.role)}</h3>
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm">
                    {message.role === 'user'
                      ? userMessageDisplayText(
                          message.content,
                          tLang(language, 'thread.userMessageNavigation.noContent'),
                          language
                        )
                      : assistantMessageDisplayText(message.content, {
                          language: language === 'zh' ? 'zh' : 'en',
                          compactCards: true,
                        })}
                  </p>
                </article>
              ))}
              {(anchor.hasOlder || anchor.hasNewer) && (
                <p className="text-xs text-text-400">{label('bounded')}</p>
              )}
            </div>
          </>
        ) : timeline ? (
          <>
            {timeline.entries.length === 0 && (
              <p className="text-sm text-text-400">{label('empty')}</p>
            )}
            <ul className="space-y-1">
              {timeline.entries.map(({ rowId, preview }) => (
                <li key={rowId}>
                  <button
                    type="button"
                    className={`${buttonClass} w-full break-words text-left`}
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () => readAnchor({ sessionId, rowId }),
                        (page) => setAnchor({ ...page, rowId })
                      )
                    }
                  >
                    {userMessageDisplayText(
                      preview,
                      tLang(language, 'thread.userMessageNavigation.noContent'),
                      language
                    )}
                  </button>
                </li>
              ))}
            </ul>
            {timeline.nextCursor !== null && (
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                onClick={() => void loadTimeline(timeline.nextCursor!)}
              >
                {label('more')}
              </button>
            )}
          </>
        ) : null}
      </div>
    </Modal>
  );
}
