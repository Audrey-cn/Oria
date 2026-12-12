// R14-D01 test helper: a short, unique temp root for fixtures that really bind a
// unix domain socket. `sun_path` is bounded (Darwin unix(4): 104 bytes), and the
// shared `setup()` root under `os.tmpdir()` can exceed it when the ambient tmpdir
// is a long isolated root (r14: 75-byte TMPDIR, 121-byte naive listen path ->
// `listen EINVAL`). This helper allocates the fixture under the short POSIX
// parent `/tmp` instead of changing process.env.TMPDIR/TMP/TEMP or the shared
// setup() behavior. Pure budget math is exported so it is unit-testable without
// the bundled Hermes runtime; see tests/unit/helpers/short-unix-socket-temp-root.test.ts.
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';

/** mkdtemp prefix kept from the original fixture (fits the budget under /tmp). */
export const FIXTURE_TMP_PREFIX = 'newcc-initialize-';
/** Listen path below the mkdtemp root (22 bytes, all ASCII). */
export const LISTEN_SUFFIX = '/.hermes/memories/sock';
/**
 * Full suffix below the temp parent for a worst-case (6-character mkdtemp id)
 * listen path: `/newcc-initialize-XXXXXX/.hermes/memories/sock` = 46 bytes.
 */
export const NAIVE_LISTEN_SUFFIX = '/newcc-initialize-XXXXXX/.hermes/memories/sock';
export const NAIVE_LISTEN_SUFFIX_BYTES = 46;
/** Darwin unix(4): `struct sockaddr_un { ... char sun_path[104]; }`. */
export const SUN_PATH_BUDGET_BYTES = 104;
/** Conservative budget when the trailing NUL must fit inside sun_path. */
export const CONSERVATIVE_SUN_PATH_BUDGET_BYTES = 103;
/**
 * POSIX short parent. On Darwin a leading `/tmp` resolves to `/private/tmp`
 * (+8 bytes), so the budget math below always assumes the longer spelling.
 */
export const SHORT_TMP_PARENT = '/tmp';

/** UTF-8 byte length (all fixture paths are ASCII, so this equals .length). */
export function utf8Bytes(input: string): number {
  return Buffer.byteLength(input, 'utf8');
}

function withoutTrailingSlash(input: string): string {
  return input.length > 1 ? input.replace(/\/+$/, '') : input;
}

/** Darwin realpath rewrite: a leading `/tmp` becomes `/private/tmp` (+8 bytes). */
export function darwinNormalizedPath(input: string): string {
  const trimmed = withoutTrailingSlash(input);
  if (trimmed === '/tmp' || trimmed.startsWith('/tmp/')) return `/private${trimmed}`;
  return trimmed;
}

/** Concrete listen path for a fixture root: `root + /.hermes/memories/sock`. */
export function listenPathFor(root: string): string {
  return `${withoutTrailingSlash(root)}${LISTEN_SUFFIX}`;
}

/** Listen-path UTF-8 bytes for a concrete root, as returned (no /private rewrite). */
export function listenPathBytes(root: string): number {
  return utf8Bytes(listenPathFor(root));
}

/** Listen-path UTF-8 bytes after the Darwin `/tmp` -> `/private/tmp` rewrite. */
export function darwinListenPathBytes(root: string): number {
  return utf8Bytes(listenPathFor(darwinNormalizedPath(root)));
}

/** Naive os.tmpdir()-based listen bytes: ambient parent + the 46-byte suffix. */
export function naiveListenPathBytes(ambientTmpDir: string): number {
  return utf8Bytes(withoutTrailingSlash(ambientTmpDir)) + NAIVE_LISTEN_SUFFIX_BYTES;
}

export interface ShortUnixSocketTempRootPlan {
  /** Ambient tmpdir considered (input only; never read from or written to the process). */
  ambientTmpDir: string;
  /** Naive listen bytes if the fixture were allocated under the ambient tmpdir. */
  naiveListenBytes: number;
  naiveFitsSunPath: boolean;
  /** Chosen short parent for mkdtemp (always `/tmp`). */
  parent: string;
  /** Worst-case listen bytes from the parent, incl. the Darwin /private/tmp rewrite. */
  chosenListenBytes: number;
  chosenFitsSunPath: boolean;
}

/**
 * Decision used by the unix-socket fixture: always allocate under the short
 * `/tmp` parent so the listen path stays within sun_path even when the ambient
 * tmpdir is a long isolated root. Pure: the ambient tmpdir is a parameter, not a
 * process.env read, so the budget math is testable without mutating globals.
 */
export function planShortUnixSocketTempRoot(ambientTmpDir: string): ShortUnixSocketTempRootPlan {
  const naiveListenBytes = naiveListenPathBytes(ambientTmpDir);
  const chosenListenBytes =
    utf8Bytes(darwinNormalizedPath(SHORT_TMP_PARENT)) + NAIVE_LISTEN_SUFFIX_BYTES;
  return {
    ambientTmpDir,
    naiveListenBytes,
    naiveFitsSunPath: naiveListenBytes <= SUN_PATH_BUDGET_BYTES,
    parent: SHORT_TMP_PARENT,
    chosenListenBytes,
    chosenFitsSunPath: chosenListenBytes <= SUN_PATH_BUDGET_BYTES,
  };
}

/**
 * Allocate a unique fixture root under the short parent. Reads no environment
 * variable and never touches process.env (R14-D01: shortening must not come
 * from a TMPDIR rewrite). The caller owns cleanup of the returned root.
 */
export async function allocateShortUnixSocketFixtureRoot(): Promise<string> {
  return mkdtemp(path.join(SHORT_TMP_PARENT, FIXTURE_TMP_PREFIX));
}
