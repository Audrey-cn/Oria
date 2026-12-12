# Code Parser

## Responsibility

- Extract top-level code definitions (functions, classes, interfaces, types, enums, structs, traits, etc.) from source files using regex-based pattern matching.
- Support 16 languages: JS, JSX, TS, TSX, Python, Rust, Go, C, C++, C#, Ruby, Java, PHP, Swift, Kotlin.
- Walk directories recursively and parse all supported source files (skipping `node_modules`, `.git`, `dist`, `build`).
- Report definition name, type, file path, and line range (start/end) for each symbol found.
- List directory entries filtered against common ignore directories.

## Non-Goals

- Does not perform full AST parsing; uses regex patterns, which may miss complex or unusual declaration forms.
- Does not resolve imports, cross-file references, or type information.
- Does not analyze runtime behavior, call graphs, or dependencies.
- Does not modify source files.

## Public Entry

- `service.ts`: `CodeParserService` class, `codeParserService` singleton -- `parseFile`, `parseDirectory`, `getSupportedExtensions`.
- `ipc.ts`: `registerCodeParserIpc` -- registers all IPC handlers.
- `types.ts`: `CodeDefinition`, `ParseResult`, `SupportedLanguage`.
- `index.ts`: re-exports all public symbols.

## IPC / Events

IPC handlers registered via `registerCodeParserIpc`:

- `code-parser:parse-file` -- parse a single file and return its definitions.
- `code-parser:parse-directory` -- walk a directory and parse all supported files (optional `maxFiles` limit, default 50).
- `code-parser:supported-extensions` -- return the list of supported file extensions.
- `code-parser:list-directory` -- list directory entries (files and subdirectories), filtered against ignore patterns.

## Safety Boundary

- Directory walking skips dotfiles, `node_modules`, `.git`, `dist`, `build`, and other common non-source directories.
- `list-directory` applies a broader ignore set including `.cache`, `.vscode`, `__pycache__`, `venv`, `.turbo`, and others.
- `parseDirectory` enforces a `maxFiles` cap (default 50) to prevent unbounded filesystem traversal.

## Verification

- Call `code-parser:parse-file` on a known TypeScript file and verify returned definitions match expected symbols.
- Call `code-parser:parse-directory` on the project root and confirm it returns results without scanning `node_modules`.
- Run `npm run typecheck` to confirm type safety.

## Known Gaps

- Regex-based extraction may produce false positives on commented-out or string-embedded declarations.
- Brace-counting for end-line detection does not account for all string escape edge cases (e.g., template literals containing braces).
- Languages with non-brace-delimited blocks (Python, Ruby) use match-line count for end-line, so multi-line definitions may report inaccurate ranges.
