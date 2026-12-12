# LaTeX

## Responsibility

- Compile LaTeX source to PDF using the locally installed engine (prefers `tectonic`, falls back to `pdflatex`).
- Detect which LaTeX engine is available on the system.
- Parse compiler log output to extract structured errors and warnings with line numbers.
- Provide built-in document templates (article, beamer, presentation).
- Manage temporary working directories for compilation and cleanup.

## Non-Goals

- Does not install LaTeX engines; `installTectonic` is a stub that returns `false`.
- Does not provide a live-preview or watch-mode compilation loop.
- Does not render PDFs; the renderer is responsible for displaying the output file.
- Does not manage bibliography files, external image assets, or multi-file projects.

## Public Entry

- `service.ts`: `compileLatex`, `isTectonicAvailable`, `installTectonic`, `getLatexTemplate`, `cleanupLatexWorkDir`, `LatexCompilationResult`.
- `ipc.ts`: `registerLatexIpc` -- registers all IPC handlers.
- `index.ts`: re-exports all public symbols.

## IPC / Events

IPC handlers registered via `registerLatexIpc`:

- `latex:compile` -- compile LaTeX source to PDF, returning success status, PDF path, log, errors, and warnings.
- `latex:check-available` -- return whether a LaTeX engine is installed.
- `latex:get-template` -- return a built-in template by name (defaults to `article`).

## Safety Boundary

- Compilation runs in a temporary directory under `os.tmpdir()`, isolated from the user's workspace.
- `execFile` is used (not `exec` or `spawn` with shell), preventing shell injection.
- Compilation has a 60-second timeout and 10 MB output buffer limit.
- Temporary directories can be cleaned up explicitly via `cleanupLatexWorkDir`.

## Verification

- Call `latex:check-available` and verify it returns `true` if `tectonic` or `pdflatex` is installed.
- Call `latex:compile` with a minimal `\documentclass{article}\begin{document}Hello\end{document}` and verify a PDF is produced.
- Call `latex:get-template` with `'beamer'` and verify the returned string contains `\documentclass{beamer}`.
- Run `npm run typecheck` to confirm type safety.

## Known Gaps

- `installTectonic` is not implemented; users must install LaTeX engines manually.
- Only `tectonic` and `pdflatex` are detected; other engines (xelatex, lualatex) are not supported.
- Multi-file projects with `\input` or `\include` are not supported; only single-source compilation works.
- Error parsing is regex-based and may miss non-standard error formats from some LaTeX packages.
