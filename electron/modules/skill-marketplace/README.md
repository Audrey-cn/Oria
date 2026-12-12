# Skill Marketplace

## Responsibility

- Browse, search, and paginate skills from the SkillHub marketplace API (`api.skillhub.cn`).
- Install skills from the marketplace by downloading individual files with SHA-256 checksum verification.
- Resolve the mutable `latest` request alias through SkillHub detail metadata before downloading, so every package request is pinned to a concrete version.
- Install skills from local paths (directories or `.zip` packages containing `SKILL.md`).
- Maintain a local registry (`skill-installs.json`) tracking installed skills with metadata, version, and scope.
- Persist independent Skill enablement, expose explicit local/SkillHub updates, and preserve the state across updates.
- Uninstall skills by removing files and registry entries, then clearing the skill-injector cache.
- Combine marketplace reports with Oria's local content-security verdict; critical new installs are quarantined and critical updates cannot replace an existing version.

## Non-Goals

- Does not scan or parse skill content for agent injection; that is `skill-injector`.
- Does not execute skill bodies; this module handles storage and metadata only.
- Does not manage multiple marketplace sources; SkillHub is the only built-in source.
- Does not auto-update installed skills; every update is an explicit user action.

## Public Entry

- `service.ts`: `skillMarketplaceService` — singleton `SkillMarketplaceService` with `listMarketplace`, `getMarketplaceDetail`, `installFromMarketplace`, `installFromLocalPath`, `setEnabled`, `update`, `uninstall`, `listInstalled`, `listSources`.
- `types.ts`: `SkillMarketplaceItem`, `SkillMarketplaceDetail`, `InstalledSkillRecord`, `SkillInstallRequest`, `SkillLocalInstallRequest`, `SkillInstallResult`, `SkillMarketplaceQuery`, `SkillMarketplaceSource`, `SkillSecurityReport`.
- `index.ts`: barrel export.

## IPC / Events

IPC handlers registered externally in `electron/ipc/handlers/skillHandlers.ts`:

- `skill:list-marketplace` — search/paginate marketplace skills.
- `skill:get-marketplace-detail` — get detailed info for a skill by slug.
- `skill:list-marketplace-sources` — list configured marketplace sources.
- `skill:list-installed-records` — list locally installed skill records.
- `skill:install-from-marketplace` — download and install a marketplace skill.
- `skill:select-local-package` — open a native file picker for local skill packages.
- `skill:install-from-local-path` — install from a local path (directory or `.zip`).
- `skill:uninstall` — remove an installed skill.
- `skill:set-enabled` — enable or disable an independent Skill; plugin-owned Skills remain controlled by their parent plugin.
- `skill:update` — explicitly update from the pinned SkillHub latest version or the original local source.

## Safety Boundary

- `safeRelativePath` rejects path traversal (`..`), null bytes, and absolute paths to prevent directory escape during file extraction.
- Downloaded skill packages are size-capped at 25 MB (`MAX_INSTALL_BYTES`); downloads exceeding the limit are aborted.
- Every remote file must declare a valid SHA-256 checksum and exact declared sizes are enforced.
- Remote requests and redirects remain HTTPS-only and inside the trusted `skillhub.cn` host boundary.
- Marketplace install records keep the resolved concrete version and the existing SkillHub source/security metadata.
- Install/update uses staging, a recoverable old-version backup, and an atomic owner-only registry write; failed commits restore the previous files and enablement.
- Corrupt registries fail closed instead of being silently overwritten.
- Local packages reject symlinks/special files and enforce file-count/byte caps; `.git`, `node_modules`, and internal state markers are excluded.
- `SKILL.md` metadata is checked against the Agent Skills name/description/compatibility constraints before commit.

## Verification

- `npm run typecheck`
- `npm run lint`
- Manual: call `skill:list-marketplace` via IPC, verify marketplace response; install a skill, call `skill:list-installed-records`, verify entry.

## Known Gaps

- The marketplace API base URL (`https://api.skillhub.cn`) is hardcoded; there is no user-configurable alternative marketplace endpoint.
- `installFromLocalPath` extracts `.zip` files to the OS temp directory; if extraction fails mid-way, the temp directory is cleaned up but the error is rethrown without context about which file failed.
- The `transport` dependency is injectable for testing but the default uses Node HTTPS without proxy support.
- Frontmatter validation intentionally supports the flat scalar fields needed by the current Agent Skills contract; general YAML mappings are not interpreted by this storage service.
