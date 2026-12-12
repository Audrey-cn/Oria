# Bundled Hermes Python runtimes

This directory is the local build output for self-contained Python runtimes used by the bundled
Hermes Agent. Binary trees are intentionally ignored by Git and are rebuilt from the pinned
artifacts in `runtime/hermes-runtime.json`.

Supported Stage 1 targets:

- `darwin-arm64`
- `darwin-x64`
- `linux-x64`

Build and verify the current Apple Silicon target:

```bash
npm run hermes:python:prepare:arm64
npm run hermes:python:verify -- --target darwin-arm64
```

Build and verify the current Linux x64 target:

```bash
npm run hermes:python:prepare:linux-x64
npm run hermes:python:verify -- --target linux-x64
```

Each target contains the extracted `python/` distribution plus `runtime-artifact.json`. The build
script verifies the upstream archive SHA-256 before extraction, exports production requirements
from Hermes' committed `uv.lock`, and installs them into the standalone interpreter. Hermes upstream
explicitly forbids wheel builds outside Nix, so New CC adds a relative `.pth` source bridge that
resolves the separately packaged, unmodified `hermes-agent` tree. Runtime execution never looks up
Python on `PATH`.

Do not edit generated runtime files by hand. Select a new official artifact through the application
release process and update the source/runtime manifest in one reviewed change.

Verification is target-host evidence. A Linux host can fully verify `linux-x64`; darwin targets
require the matching macOS host (or an explicitly approved execution environment). Injected unit
tests may check paths and manifests, but they do not replace execution of the Mach-O interpreter
or packaged-app smoke tests.

Build and hash these trees on a filesystem that preserves POSIX modes (APFS, ext4, or another
native local filesystem). ExFAT and some network filesystems can expose every file as executable
and create AppleDouble metadata; because the runtime tree digest includes the executable bit, a
digest mismatch observed there is filesystem noise until reproduced on a native filesystem.
