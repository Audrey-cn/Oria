# Bundled Oria Core Python runtimes

Each generated target directory contains the `python/` distribution and
`runtime-artifact.json`. Git ignores these generated files. The [preparation
script](../../tools/prepare-oria-core-python.mjs) verifies the archive pinned
in [the runtime manifest](../engine-manifest.json), installs the production
dependencies from [the Core lockfile](../oria-engine/uv.lock) and adds a
relative `oria_core_source.pth` entry for the separately packaged Core source.

Follow [the preparation steps for your platform](../../docs/QUICKSTART.md#install-and-start).
For example, on an Intel Mac, run

```bash
npm run oria-core:python:prepare:x64
npm run oria-core:python:verify -- --target darwin-x64
```

The verifier accepts `darwin-arm64`, `darwin-x64`, `win32-arm64`, `win32-x64`
and `linux-x64`. Check the runtime on the target host and verify the packaged
desktop separately. See [macOS packaging](../../docs/packaging/macos.md) for
the Intel and Apple silicon checks.

Do not edit generated runtime files by hand. Select a new official artifact through the application
release process and update the source/runtime manifest in one reviewed change.

Build and hash these trees on a filesystem that preserves POSIX modes (APFS, ext4, or another
native local filesystem). ExFAT and some network filesystems can expose every file as executable
and create AppleDouble metadata; because the runtime tree digest includes the executable bit, a
digest mismatch observed there is filesystem noise until reproduced on a native filesystem.
