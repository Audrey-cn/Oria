import { localFilePath, resolveArtifactPath } from '../../../shared/lib/localArtifacts';
import { parseUnifiedDiff } from '../../../widgets/diff-viewer';
import type { BotFileChange, BotToolStep } from './types';

function record(input: unknown): Record<string, unknown> {
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input);
    } catch {
      return {};
    }
  }
  return input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

function isFileChangeTool(name: string): boolean {
  return /^(?:write(?:_file)?|edit(?:_file)?|multi_?edit|patch(?:_file)?|apply_patch)$/i.test(
    name.trim()
  );
}

function filePath(input: unknown): input is string {
  return (
    typeof input === 'string' &&
    !!input.trim() &&
    !/[\0\r\n]/.test(input) &&
    !/^[a-z][\w+.-]*:\/\//i.test(input)
  );
}

/** Project only file names and counts. Tool arguments and diff bodies stay out of the card state. */
export function toolFileChanges(
  name: string,
  argsValue: unknown,
  resultValue?: unknown
): BotFileChange[] | undefined {
  if (!isFileChangeTool(name)) return;
  const args = record(argsValue);
  const result = record(resultValue);
  if (
    result.error ||
    result.is_error ||
    result.success === false ||
    result.status === 'failed' ||
    result.status === 'error'
  )
    return [];
  const reportedPaths = Array.isArray(result.files_modified)
    ? result.files_modified.filter(filePath)
    : [];
  const path = result.resolved_path ?? result.path ?? args.path ?? args.file_path ?? args.filePath;
  if (!reportedPaths.length && filePath(path)) reportedPaths.push(path);
  const diff =
    result.diff ??
    (typeof resultValue === 'string' && /^(?:diff --git |--- |@@ )/.test(resultValue)
      ? resultValue
      : undefined);
  if (typeof diff === 'string' && diff.trim()) {
    const files = parseUnifiedDiff(diff);
    if (files.length)
      return files
        .map((file) => ({
          path:
            reportedPaths.find(
              (path) =>
                path === file.filePath || path.replaceAll('\\', '/').endsWith('/' + file.filePath)
            ) ??
            (files.length === 1 && reportedPaths.length === 1 ? reportedPaths[0] : file.filePath),
          additions: file.additions,
          deletions: file.deletions,
        }))
        .filter((file) => filePath(file.path));
  }
  if (!reportedPaths.length && typeof args.patch === 'string') {
    for (const match of args.patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm))
      if (filePath(match[1])) reportedPaths.push(match[1].trim());
  }
  if (reportedPaths.length) return [...new Set(reportedPaths)].map((path) => ({ path }));
}

// Older snapshots kept only the tool label. Accept a path or an explicit write
// receipt, without treating incidental file names in prose as modifications.
function archivedFileChange(summary?: string): BotFileChange[] {
  if (!summary) return [];
  const match =
    /^(?:(?:wrote|written|edited|patched|updated|created)\s+)?[`"']?([^\r\n`"']+?)[`"']?\.?$/i.exec(
      summary.trim()
    );
  const path = match && localFilePath(match[1]);
  return path ? [{ path }] : [];
}

export function collectBotFileChanges(
  steps?: readonly BotToolStep[],
  workspace?: string | null
): BotFileChange[] {
  const files = new Map<string, BotFileChange>();
  for (const step of steps ?? []) {
    if (step.status !== 'complete' || !isFileChangeTool(step.name)) continue;
    for (const change of step.changes ?? archivedFileChange(step.summary)) {
      const path = resolveArtifactPath(change.path, workspace);
      const previous = files.get(path);
      files.set(path, {
        path,
        additions:
          change.additions === undefined || (previous && previous.additions === undefined)
            ? undefined
            : (previous?.additions ?? 0) + change.additions,
        deletions:
          change.deletions === undefined || (previous && previous.deletions === undefined)
            ? undefined
            : (previous?.deletions ?? 0) + change.deletions,
      });
    }
  }
  return [...files.values()];
}
