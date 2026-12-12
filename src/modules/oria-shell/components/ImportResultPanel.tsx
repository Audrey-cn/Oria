import { useOriaRecoveryTranslation } from '../../../features/oria-engine-recovery';
import { useOriaCoreImportResult } from '../model/oriaCoreImportResultStore';

/** Language-neutral byte formatting for progress and capacity numbers. */
function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

/**
 * Presentational view of the latest import run state from
 * `oriaCoreImportResultStore`. Shared by `ImportChoice` (settings / first-run
 * form) and `OriaEngineRepair` so both surfaces show the same sanitized
 * report, diagnostic and in-progress status across remounts. Renders nothing
 * when the store is empty. Dismiss controls stay with the consumers: only an
 * explicit user action may clear the store.
 */
export function ImportResultPanel({ language }: { language?: string } = {}) {
  const tk = useOriaRecoveryTranslation(language);
  const result = useOriaCoreImportResult();
  if (!result) return null;
  if (result.status === 'running')
    return (
      <>
        <p role="status">{tk('settings.oriaCoreInit.busy')}</p>
        {result.progress && result.progress.totalFiles > 0 && (
          <p role="status">
            {tk('settings.oriaCoreInit.progress', {
              processed: String(result.progress.processedFiles),
              total: String(result.progress.totalFiles),
              done: formatBytes(result.progress.processedBytes),
              size: formatBytes(result.progress.totalBytes),
            })}
          </p>
        )}
      </>
    );
  if (result.status === 'cancelled')
    return <p role="status">{tk('settings.oriaCoreInit.cancelSuccess')}</p>;
  if (result.status === 'failure')
    return (
      <>
        {result.space ? (
          <p role="alert">
            {tk('settings.oriaCoreInit.insufficientSpace', {
              needed: formatBytes(result.space.neededBytes),
              available: formatBytes(result.space.availableBytes),
            })}
          </p>
        ) : (
          <p role="alert">{tk(result.errorKey)}</p>
        )}
        {result.diagnostic && (
          <p>
            <code data-oria-core-import-diagnostic>{result.diagnostic}</code>
          </p>
        )}
      </>
    );
  const report = result.report;
  if (!report) return <p role="status">{tk('settings.oriaCoreImport.finished')}</p>;
  return (
    <>
      <p>
        {tk('settings.oriaCoreInit.report', {
          copied: String(report.copiedFiles),
          archived: String(report.archivedFiles),
        })}
      </p>
      {report.largeFiles?.map((entry) => (
        <p key={`${entry.entry}:${entry.bytes}`} data-oria-core-import-large-file>
          {tk('settings.oriaCoreInit.largeFileWarning', {
            entry: entry.entry,
            size: formatBytes(entry.bytes),
          })}
        </p>
      ))}
      {(report.largeFilesTotal ?? 0) > (report.largeFiles?.length ?? 0) && (
        <p data-oria-core-import-large-file-total>
          {tk('settings.oriaCoreInit.largeFilesMore', {
            count: String((report.largeFilesTotal ?? 0) - (report.largeFiles?.length ?? 0)),
          })}
        </p>
      )}
      {report.history && (
        <p>
          {tk('settings.oriaCoreInit.historyReport', {
            imported: String(report.history.importedSessions),
            skipped: String(report.history.skippedSessions),
            conflicts: String(report.history.conflictSessions),
          })}
          {report.history.completeness === 'partial' ? tk('settings.oriaCoreInit.partial') : ''}
        </p>
      )}
      <p>
        {tk('settings.oriaCoreInit.conflictReport', { count: String(report.keptConflicts ?? 0) })}
      </p>
      {(report.skipped?.length ?? 0) > 0 && (
        <div data-oria-core-import-skipped>
          <p>
            {tk('settings.oriaCoreImportSkip.count', {
              count: String(report.skippedTotal ?? report.skipped!.length),
            })}
          </p>
          <ul>
            {report.skipped!.map((entry, index) => (
              <li key={`${entry.path}-${index}`}>
                <code>{entry.path}</code> ·{' '}
                {tk(`settings.oriaCoreImportSkip.reason.${entry.reason}`)}
              </li>
            ))}
          </ul>
          <p>{tk('settings.oriaCoreImportSkip.hint')}</p>
        </div>
      )}
    </>
  );
}
