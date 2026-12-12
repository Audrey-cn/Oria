# Build and verify Oria on macOS

Build on the target architecture with Xcode Command Line Tools, Node.js 22,
npm 11 and uv 0.13.6 or newer. The Python preparation command verifies the
runtime manifest and exports the locked dependencies before packaging.

## Apple Silicon build

```bash
node tools/install-locked.mjs
npm run verify:oria-core-lock
npm run oria-core:source:verify
npm run oria-core:python:prepare:arm64
npm run oria-core:python:verify
npm run build
npx electron-builder --mac --arm64
codesign --verify --deep --strict --verbose=2 'release/mac-arm64/Oria.app'
npm run verify:package-runtime
npm run verify:packaged-oria-core-runtime -- --target darwin-arm64
npm run test:electron:packaged
```

### Intel Mac status

This release ships an Apple silicon installer. On an Intel Mac with macOS 15.6,
the source build passed the desktop startup, settings reload and quit tests.
The signed Intel bundle passed integrity verification but its history worker
stalled on the first Python `_ctypes` import, before the gateway was ready.
The packaged RPE check stalled on the same import. No Intel installer is
distributed. Leave hardened runtime enabled.

For a source build, use `npm run oria-core:python:prepare:x64`. Native builds
of Python dependencies may also need a Rust toolchain. If the supplied Python
build references a missing archiver, set `AR="$(xcrun --find ar)"` and
`RANLIB="$(xcrun --find ranlib)"` in the build environment.

To retest an Intel package, build with `electron-builder --mac --x64`, run
`verify:packaged-oria-core-runtime` with `--target darwin-x64` against
`release/mac/Oria.app`, and check first launch in a fresh profile.

## Size and contents

The size gates cap the DMG at 370,000,000 bytes and `app.asar` at 105,000,000
bytes. To
inspect the bundle after an Apple Silicon build, use the packaging analyzer.

```bash
node tools/analyze-packaging.mjs \
  --asar 'release/mac-arm64/Oria.app/Contents/Resources/app.asar' \
  --tree 'release/mac-arm64/Oria.app'
```

The package includes the platform-specific Python runtime, locked dependencies,
the selected Oria Core source files and upstream license notices. Packaging
validates the installed subset against the source inventory.

## Signing and distribution

The default local build uses ad-hoc signing with hardened runtime. The signing
step verifies the prepared Python tree and signs its Mach-O files before
signing the app. For public distribution, use a Developer ID, notarize and
staple the release, then verify Gatekeeper acceptance on macOS.

- [Contribution and release checks](../../CONTRIBUTING.md)
- [Oria Core update policy](../oria-core/2026-08-20-update-and-local-modification-policy.md)
