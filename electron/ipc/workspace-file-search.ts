/** Pure fuzzy ranking for the repo-wide `@` file search (no Electron deps). */

export const WORKSPACE_SEARCH_SKIP_SEGMENTS = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  '.next',
  'build',
  '__pycache__',
  '.cache',
  '.venv',
  'venv',
  '.pytest_cache',
  'coverage',
  '.turbo',
  '.idea',
  '.vscode',
]);

export const WORKSPACE_SEARCH_MAX_FILES = 20_000;

export function isWorkspaceSearchPath(relativePath: string): boolean {
  return !relativePath
    .split(/[\\/]/)
    .some((segment) => !segment || WORKSPACE_SEARCH_SKIP_SEGMENTS.has(segment));
}

function subsequenceGaps(candidate: string, query: string): number | null {
  let cursor = 0;
  let gaps = 0;
  for (const character of query) {
    const found = candidate.indexOf(character, cursor);
    if (found < 0) return null;
    gaps += found - cursor;
    cursor = found + 1;
  }
  return gaps;
}

/**
 * Rank relative paths for a fuzzy `@query`, dropping ignored directories.
 * Contiguous matches (especially on the basename) outrank segment-wise fuzzy
 * matches; the shorter path wins ties.
 */
export function rankWorkspaceFilePaths(
  paths: readonly string[],
  query: string,
  limit = 30
): string[] {
  const normalizedQuery = query.trim().replaceAll('\\', '/').replace(/^\/+/, '').toLowerCase();
  const max = Math.max(1, Math.min(Math.trunc(limit) || 30, 200));
  const candidates = paths.filter(isWorkspaceSearchPath);
  if (!normalizedQuery) {
    return [...candidates]
      .sort((left, right) => left.length - right.length || left.localeCompare(right))
      .slice(0, max);
  }
  const querySegments = normalizedQuery.split('/').filter(Boolean);
  const scored: Array<{ path: string; score: number }> = [];
  for (const candidate of candidates) {
    const lower = candidate.toLowerCase();
    const contiguous = lower.indexOf(normalizedQuery);
    if (contiguous >= 0) {
      const basenameBonus = lower.includes(`/${normalizedQuery}`) ? 200 : 0;
      scored.push({
        path: candidate,
        score: 1000 + basenameBonus - lower.length * 0.01 - contiguous,
      });
      continue;
    }
    const segments = lower.split('/');
    let segmentCursor = 0;
    let gaps = 0;
    let lastSegment = -1;
    let matchedAll = true;
    for (const querySegment of querySegments) {
      let matched = -1;
      let matchedGaps = 0;
      for (let index = segmentCursor; index < segments.length; index += 1) {
        const segmentGaps = subsequenceGaps(segments[index], querySegment);
        if (segmentGaps !== null) {
          matched = index;
          matchedGaps = segmentGaps;
          break;
        }
      }
      if (matched < 0) {
        matchedAll = false;
        break;
      }
      gaps += matchedGaps;
      lastSegment = matched;
      segmentCursor = matched + 1;
    }
    if (!matchedAll) continue;
    // The final query segment should land on the filename when possible.
    const basenameBonus = lastSegment === segments.length - 1 ? 60 : 0;
    scored.push({
      path: candidate,
      score:
        300 +
        basenameBonus -
        gaps -
        (segments.length - querySegments.length) * 4 -
        lower.length * 0.01,
    });
  }
  scored.sort(
    (left, right) =>
      right.score - left.score ||
      left.path.length - right.path.length ||
      left.path.localeCompare(right.path)
  );
  return scored.slice(0, max).map((entry) => entry.path);
}
