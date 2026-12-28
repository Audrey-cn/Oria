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
npx electron-builder --mac dmg zip --arm64 --publish never
codesign --verify --deep --strict --verbose=2 'release/mac-arm64/Oria.app'
npm run verify:package-runtime
npm run verify:packaged-oria-core-runtime -- --target darwin-arm64
npm run test:electron:packaged
```

## Intel Mac build

The [release workflow](../../.github/workflows/release.yml) builds both
architectures. Use a native Intel host to check the x64 package. The pinned
Intel interpreter is CPython 3.14.11. An earlier build stalled during the
first `_ctypes` import, so verify the signed interpreter and the packaged
Gateway as well as the desktop. Keep hardened runtime enabled.

```bash
node tools/install-locked.mjs
npm run verify:oria-core-lock
npm run oria-core:source:verify
npm run oria-core:python:prepare:x64
npm run oria-core:python:verify -- --target darwin-x64
npm run build
npx electron-builder --mac dmg zip --x64 --publish never
codesign --verify --deep --strict --verbose=2 'release/mac/Oria.app'
npm run verify:package-runtime
npm run verify:packaged-oria-core-runtime -- --target darwin-x64
```

Some native Python dependencies need a Rust toolchain. If a build
references a missing archiver, set `AR="$(xcrun --find ar)"` and
`RANLIB="$(xcrun --find ranlib)"` in the build environment.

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
