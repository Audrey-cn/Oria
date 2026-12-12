import { ShieldAlert } from 'lucide-react';
import type { ChangesTabCopy, ReviewFinding } from './changes-types';

interface CodeReviewPanelProps {
  reviewFindings: ReviewFinding[];
  t: ChangesTabCopy;
  onUpdateFindingStatus: (findingId: string, status: string) => void;
  onClose: () => void;
}

export function CodeReviewPanel({
  reviewFindings,
  t,
  onUpdateFindingStatus,
  onClose,
}: CodeReviewPanelProps) {
  return (
    <div className="rounded-md border border-border-subtle bg-panel/70">
      <div className="flex items-center justify-between gap-2 border-b border-border-subtle px-2 py-1.5">
        <div className="flex items-center gap-1.5">
          <ShieldAlert size={13} className="text-accent" />
          <span className="text-[10px] font-medium uppercase tracking-wider text-text-500">
            {t.codeReviewHeading}
          </span>
          <span className="rounded-full bg-danger/10 px-1.5 text-[10px] text-danger">
            {reviewFindings.filter((f) => f.status === 'open').length}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="flex h-5 w-5 items-center justify-center rounded text-text-500 hover:bg-control-hover hover:text-text-100"
        >
          ✕
        </button>
      </div>
      <div className="space-y-1 p-1.5">
        {reviewFindings.map((f) => {
          const severityColor =
            f.severity === 'critical'
              ? 'text-danger'
              : f.severity === 'warning'
                ? 'text-warning'
                : 'text-text-500';
          return (
            <div key={f.id} className="rounded-md bg-panel/50 p-1.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1 text-[11px]">
                  <span className={`font-medium ${severityColor}`}>
                    {f.severity === 'critical' ? '🔴 ' : f.severity === 'warning' ? '🟡 ' : '🔵 '}
                    {f.title}
                  </span>
                  <span className="ml-1 text-[10px] text-text-500">{f.checker}</span>
                  <p className="mt-0.5 leading-4 text-text-400">{f.description}</p>
                  {f.suggestion && (
                    <p className="mt-0.5 leading-4 text-text-500">💡 {f.suggestion}</p>
                  )}
                  <p className="mt-0.5 text-[10px] text-text-500">
                    {f.filePath}
                    {f.lineStart ? `:${f.lineStart}` : ''}
                  </p>
                </div>
                <span
                  className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9px] uppercase ${
                    f.status === 'fixed'
                      ? 'bg-success/10 text-success'
                      : f.status === 'fixing'
                        ? 'bg-warning/10 text-warning'
                        : f.status === 'ignored'
                          ? 'bg-control text-text-500'
                          : 'bg-danger/10 text-danger'
                  }`}
                >
                  {f.status}
                </span>
              </div>
              {f.status !== 'fixed' && f.status !== 'ignored' && (
                <div className="mt-1 flex gap-1">
                  {f.status !== 'fixing' && (
                    <button
                      type="button"
                      onClick={() => onUpdateFindingStatus(f.id, 'fixing')}
                      className="inline-flex h-5 items-center rounded px-1.5 text-[9px] text-warning hover:bg-warning/10"
                    >
                      {t.fixing}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onUpdateFindingStatus(f.id, 'fixed')}
                    className="inline-flex h-5 items-center rounded px-1.5 text-[9px] text-success hover:bg-success/10"
                  >
                    {t.fixed}
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateFindingStatus(f.id, 'ignored')}
                    className="inline-flex h-5 items-center rounded px-1.5 text-[9px] text-text-500 hover:bg-control-hover"
                  >
                    {t.ignore}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
