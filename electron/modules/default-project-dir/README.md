# Default Project Dir

## Responsibility

Settings default-project-dir trio bridge for the renderer (F16 parity
with the official Hermes Desktop `settings` preload trio):
`getDefaultProjectDir` / `setDefaultProjectDir` /
`pickDefaultProjectDir`. Main owns the persisted "Default project
directory" preference — `userData/project-dir.json` — plus its
validation chain and the native directory chooser, so the future
sessions-settings picker row reads one validated, persisted value.
Ported from the official `main.ts` handlers (~L11476-11512) and the
`readDefaultProjectDir` / `writeDefaultProjectDir` / `resolveOriaCoreCwd`
block (~L3809-3905).

No renderer UI this slice — the official consumer is the
sessions-settings picker row (`app/settings/sessions-settings.tsx`
upstream), a later slice; the bridge is renderer-ready.

## Fixed API

- `settings:defaultProjectDir:get` (invoke, `()`) →
  `{ dir: string|null, defaultLabel: string, resolvedCwd: string }`:
  the persisted dir (null = "no preference, fall back to the usual
  chain"), the home dir as the UI label for the default entry, and the
  effective cwd the next session spawn would resolve given the current
  preference.
- `settings:defaultProjectDir:set` (invoke, `(dir)`) →
  `{ ok: true, dir: string|null }` or `{ ok: false, error }`: trims a
  non-empty string to the value to persist; ANY other input clears the
  preference (`{}` payload, `dir: null`). A set dir is created
  (recursive) BEFORE persisting; on mkdir failure the official throws —
  Oria returns the error envelope with the official wording
  `Could not create directory: <message>`.
- `settings:defaultProjectDir:pick` (invoke, `()`) →
  `{ canceled: boolean, dir: string|null }`: the native directory
  chooser with the official title/properties, seeded at the persisted
  dir (else home); cancel/empty → `{ canceled: true, dir: null }`.

## Lifecycle

Persistence lives in `userData/project-dir.json` with the official
shapes: `{ dir }` when set (resolved absolute path), `{}` when cleared.
Writes are atomic (temp file → fsync → rename → directory fsync via
`shared/durable-fs`) and best-effort like the official: a disk failure
logs and never throws. READ validation mirrors the official exactly:
`dir` must be a non-empty string → `path.resolve` → the directory MUST
exist → else null; a missing/malformed file is null.

`resolvedCwd` is the Oria adaptation of the official
`resolveOriaCoreCwd()` — the cwd a new session would get given current
preferences. Oria sessions take an explicit renderer-supplied cwd
(there is no main-process spawn chain), so the GET surface reports the
honest nearest chain with the official candidate order: persisted
default dir → `HERMES_DESKTOP_CWD` env hint → (dev builds only)
`INIT_CWD` → (dev builds only) `process.cwd()` → home; each candidate
must resolve to an existing directory, home is the final fallback.
Documented deviations: the official `isPackagedInstallPath` skip is
omitted (Oria has no install-root registry; the candidates it guards
are already excluded in packaged builds, and the rest are an explicit
user choice or home), and the official dev-only `SOURCE_REPO_ROOT`
candidate is omitted (in Oria dev launches `process.cwd()` already is
the repo root).

The store is created lazily on first handler call (registration runs
before `app.whenReady()`). No cold-launch restore is needed — the
preference is read on demand.

## Verification

- `tests/unit/default-project-dir.test.ts` covers the read matrix
  (valid dir → resolved; dir missing on disk → null; malformed JSON →
  null; empty-string dir → null; `{}` → null), the set matrix (trim;
  non-string/empty → clear with `{}` payload and `dir: null`; mkdir
  failure → error envelope with the official wording; success persists
  the resolved path — real temp-dir round trip), the pick matrix
  (canceled → `{canceled:true,dir:null}`; selected →
  `{canceled:false,dir}`; defaultPath prefers the persisted dir else
  home; official title/properties), the get shape (dir/defaultLabel/
  resolvedCwd all present, resolvedCwd follows the chain), and the
  preload surface (exact channels/args).
- Run `npm run typecheck` and
  `npx vitest run tests/unit/default-project-dir.test.ts` for bridge
  consistency.
