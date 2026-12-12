# Run Oria from source

## Install and start

This walkthrough uses Git, Node.js 22.x (22.22.2 or newer), npm 11.11.0
and uv 0.13.6 or newer. On macOS, install Xcode Command Line Tools.
Other platforms may need native build tools if a dependency compiles from source.
The first install downloads Electron, Python and dependencies. For a private
checkout, authenticate Git with a GitHub account that has repository access.

```sh
git clone https://github.com/Audrey-cn/Oria.git
cd Oria
node tools/install-locked.mjs
```

The installer runs `npm ci` with the repository lockfile and all lifecycle scripts.
It adapts the older streaming API used by two native add-on installers to tar 8.
On platforms with the bundled SQLite binary, the installer opens an in-memory
database and runs a query before accepting the prebuild. If that check fails,
npm can still compile the native module. Global npm settings stay unchanged.

Run **one** preparation command. Match the platform and architecture reported
by `node -p "process.platform + '-' + process.arch"`.

| Node output                    | Prepare Oria Core                            |
| ------------------------------ | -------------------------------------------- |
| `darwin-arm64` (Apple Silicon) | `npm run oria-core:python:prepare:arm64`     |
| `darwin-x64` (Intel Mac)       | `npm run oria-core:python:prepare:x64`       |
| `win32-x64`                    | `npm run oria-core:python:prepare:win-x64`   |
| `win32-arm64`                  | `npm run oria-core:python:prepare:win-arm64` |
| `linux-x64`                    | `npm run oria-core:python:prepare:linux-x64` |

Run preparation again after pulling changes to the runtime manifest, source
or dependency locks. If verification reports a source digest mismatch, check
that your checkout is complete and prepare the matching target again.

Verify the runtime, then start Oria. Keep this terminal open while you work.

```sh
npm run oria-core:python:verify
npm run dev
```

## First launch

1. On **Meet Oria**, choose a companion and click **Next**. Your display name is optional.
2. On **Connect a model**, select your provider, check where Oria will send
   your API key, then enter the key and click **Connect & Continue**. Use
   **Advanced** for a custom API base URL or model name.
3. Select **Workbench** and click **Enter Workbench**. Use the switch at the
   bottom of the sidebar to move between [Workbench](../README.md#workbench)
   and [Bots](../README.md#bots).

To look around without a key, choose **Explore first, configure later** in
step 2. When you’re ready, click your avatar at the bottom of the Workbench
sidebar and open **Settings → Models** to connect a provider and select a model.

Oria stores sessions and workspace files locally. External model providers,
MCP servers and plugins you use may receive prompts and project content.
[Review what can leave your machine](../SECURITY.md#security-model).

## Try a first task

In Workbench, click **Choose a work folder** or use the **+** beside **Project**
in the sidebar and select **Choose local project folder**. Open
[`docs/demo/parcelkit`](demo/parcelkit/) in your checkout and send this request.

> Compare `rates.py` with `test_rates.py`. What does standard domestic shipping
> cost on a $50 order, and what does the test expect? Leave the files unchanged.

Check the answer against [the code](demo/parcelkit/rates.py) and
[the test](demo/parcelkit/test_rates.py). The code charges $5 because it
checks `subtotal > 50`. The test expects free shipping at exactly $50.

[Run the ParcelKit tests in the background](demo/parcelkit/README.md) ·
[Development and verification](../CONTRIBUTING.md)

## Build the Intel Mac disk image

On an Intel Mac, install the source dependencies as described above and run:

```sh
npm run oria-core:python:prepare:x64
npm run build
npx electron-builder --mac dmg --x64 --publish never
npm run verify:package-runtime
npm run verify:packaged-oria-core-runtime -- --target darwin-x64
```

The Intel build pins CPython 3.14.11 for its `ctypes` fix. The final check
runs the signed interpreter, calls a native C function, verifies an RPE file
delivery and starts the packaged Gateway. The resulting disk image is in
`release/`. Local builds use ad hoc signing by default. Apple checks
[Developer ID and notarization](https://support.apple.com/en-us/102445) when a Mac opens a downloaded app.

## Build the Windows x64 installer

After preparing Oria Core for `win32-x64`, run these commands on Windows x64.
The release workflow uses the installed native binaries and verifies them inside
the packaged Electron runtime.

```powershell
npm run build
npx electron-builder --win nsis --x64 --config.npmRebuild=false --publish never
npm run verify:package-runtime
```

The runtime check runs an in-memory SQLite query, loads the native window
binding, launches a ConPTY child process and verifies a ClassicLevel write and read.
