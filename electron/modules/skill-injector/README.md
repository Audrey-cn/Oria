# Skill Injector

## Responsibility

- Scan directories recursively for `SKILL.md` files and Claude-compatible `*.md` command files, parsing frontmatter and body content into `SkillDefinition` objects.
- Load real `SKILL.md` bodies from installed, enabled plugin roots selected by the plugin registry; only the manifest-declared `skills` directory is eligible.
- Match skills to a user prompt by keyword triggers (explicit frontmatter triggers plus name-derived tokens).
- Build a structured instruction block for injection into the agent system prompt.
- Security-scan skills before injection and withhold any skill whose body triggers a critical security finding (prompt injection, destructive commands, credential exfiltration).
- Respect the independent Skill disabled marker on runtime paths while allowing management views to request disabled entries explicitly.
- Keep plugin/cache/runtime roots out of standalone recursive discovery so a disabled parent plugin cannot leak its Skills through `userData` scanning.
- Cache parsed skill results per root directory and visibility mode for performance.

## Non-Goals

- Does not install, uninstall, or manage skill files on disk; that is `skill-marketplace`.
- Does not execute skill bodies; injection is a text operation, not code execution.
- Does not own the agent prompt assembly pipeline; the caller decides where to insert the injected text.
- Does not register IPC handlers directly; skill IPC is registered in `electron/ipc/handlers/skillHandlers.ts`.

## Public Entry

- `skillScanner.ts`: `scanSkills`, `scanClaudeCommands`, `scanDeclaredPluginSkills`, `collectLocalSkills`, `collectRuntimeSkills`, `matchSkills`, `buildSkillInstruction`, `clearSkillCache`, `SkillDefinition`.
- `index.ts`: barrel export of all public symbols.

## IPC / Events

No IPC handlers registered in this module. Skill-related IPC is registered externally in `electron/ipc/handlers/skillHandlers.ts`:

- `skill:list` — list all locally available skills.
- `skill:get-content` — get skill body by id.
- `skill:match` — match skills to a message.
- `skill:build-injection` — build injection text for a message.
- `skill:rescan` — clear cache and rescan.

## Safety Boundary

- `buildSkillInstruction` calls `partitionSkillsBySecurity` before injection; skills with critical findings are logged and withheld from the prompt.
- Skill scanning skips hidden directories (`.`-prefixed), `node_modules`, managed plugin/cache/runtime roots, disabled Skills, oversized files, invalid UTF-8, and NUL-bearing content.
- Plugin skill loading canonicalizes every root and file path, rejects manifest/symlink escapes, reads only regular UTF-8 text files, and caps manifest, file, source, and per-plugin counts before parsing.
- The module operates on local filesystem paths only; no network requests are made.

## Verification

- `npm run typecheck`
- `npm run lint`
- Manual: place a `SKILL.md` in a test directory, call `skill:list` via IPC, verify it appears; call `skill:match` with a keyword, verify matching.
- Focused: `npx vitest run tests/unit/plugin-skill-runtime.test.ts tests/unit/skill-progressive-disclosure.test.ts`.

## Known Gaps

- Skill cache is keyed by root directory path; if skill files change on disk without calling `clearSkillCache`, stale definitions are served.
- Trigger matching is case-insensitive substring matching, which can produce false positives for short or common trigger words.
- `scanClaudeCommands` infers triggers from the filename only; rich trigger metadata requires explicit frontmatter in the command file.
