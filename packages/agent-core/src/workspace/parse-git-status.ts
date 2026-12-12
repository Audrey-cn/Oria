/**
 * parse-git-status — parse `git status --porcelain=v2 --branch` output.
 *
 * Original New CC implementation. Porcelain v2 is the stable, machine-readable
 * git status format: header lines (`# branch.*`) carry branch/upstream/ahead-
 * behind, and each subsequent line is a changed (`1`/`2`), unmerged (`u`), or
 * untracked (`?`) entry. Parsing it ourselves (vs shelling out to multiple git
 * commands) is one round-trip and fully unit-testable from captured fixtures.
 */

export interface GitStatus {
  branch?: string;
  upstream?: string;
  ahead: number;
  behind: number;
  /** Count of changed/staged/unmerged entries. */
  changed: number;
  /** Count of untracked entries. */
  untracked: number;
  /** Any changed, unmerged, or untracked entry present. */
  isDirty: boolean;
}

const DETACHED = '(detached)';

export function parseGitStatus(output: string): GitStatus {
  let branch: string | undefined;
  let upstream: string | undefined;
  let ahead = 0;
  let behind = 0;
  let changed = 0;
  let untracked = 0;

  for (const raw of output.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line === '') continue;
    if (line.startsWith('# branch.head ')) {
      const head = line.slice('# branch.head '.length).trim();
      branch = head === DETACHED ? undefined : head;
    } else if (line.startsWith('# branch.upstream ')) {
      upstream = line.slice('# branch.upstream '.length).trim();
    } else if (line.startsWith('# branch.ab ')) {
      // Format: "+<ahead> -<behind>"
      const m = line.match(/\+(-?\d+)\s+-(-?\d+)/);
      if (m) {
        ahead = Number(m[1]);
        behind = Number(m[2]);
      }
    } else if (line.startsWith('#')) {
      // other header (branch.oid, etc.) — ignore
      continue;
    } else if (line.startsWith('? ')) {
      untracked += 1;
    } else if (line.startsWith('1 ') || line.startsWith('2 ') || line.startsWith('u ')) {
      changed += 1;
    }
  }

  return {
    branch,
    upstream,
    ahead,
    behind,
    changed,
    untracked,
    isDirty: changed > 0 || untracked > 0,
  };
}
