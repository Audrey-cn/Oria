# Default Project Dir

## Responsibility

Settings default-project-dir trio bridge for the renderer (F16 parity
with the official Hermes Desktop `settings` preload trio):
`getDefaultProjectDir` / `setDefaultProjectDir` /
`pickDefaultProjectDir`. Main owns the persisted "Default project
directory" preference — `userData/project-dir.json` — plus its
validation chain and the native directory chooser.
Ported from the official `main.ts` handlers (~L11476-11512) and the
`readDefaultProjectDir` / `writeDefaultProjectDir` / `resolveOriaCoreCwd`
block (~L3809-3905).

`WorkspaceSettingsSection` presents the saved preference, tracks unsaved
changes and checks the persisted value after Save. Its upstream counterpart
is `app/settings/sessions-settings.tsx`.

## Fixed API

- `settings:defaultProjectDir:get` (invoke, `()`) →
  `{ dir: string|null, unavailableDir?: string, defaultLabel: string, resolvedCwd: string }`.
  The result includes the validated folder, an inaccessible saved path if
  applicable, the home directory label and the computed fallback. Read errors
  reject the request so the user can refresh before editing.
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
`shared/durable-fs`). A failed write or unavailable store returns
`ok: false` so the draft remains editable. Choosing or clearing a directory
only changes the draft until Save. GET additionally returns `unavailableDir`
for an inaccessible saved path so it can be restored or explicitly cleared.
READ validation mirrors the official:
`dir` must be a non-empty string → `path.resolve` → the directory MUST
exist → else null; a missing/malformed file is null.

`resolvedCwd` reports the Oria adaptation of `resolveOriaCoreCwd()`.
Oria sessions take an explicit renderer-supplied cwd. Saving a preference
alone does not change a session's workspace. The candidate order is
persisted default dir → `ORIA_CORE_DESKTOP_CWD` env hint → (dev builds only)
`INIT_CWD` → (dev builds only) `process.cwd()` → home. Each candidate
must resolve to an existing directory. Home is the final fallback.
Documented deviations: the official `isPackagedInstallPath` skip is
omitted (Oria has no install-root registry; the candidates it guards
are already excluded in packaged builds, and the rest are an explicit
user choice or home), and the official dev-only `SOURCE_REPO_ROOT`
candidate is omitted (in Oria dev launches `process.cwd()` already is
the repo root).

Registration attempts to initialize the store. Handlers retry if the data
directory was unavailable. The preference is read on demand.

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
- `tests/unit/default-project-dir-ui.test.tsx` covers drafts and readback.
  `tests/electron/settings-reliability.spec.ts` exercises navigation, an
  actual failed atomic write and retry in a disposable profile.
- Run `npm run typecheck` and
  `npx vitest run tests/unit/default-project-dir.test.ts` for bridge
  consistency.
