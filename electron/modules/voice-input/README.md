# Voice Input

## Responsibility

- Platform-native recognition captures microphone audio and returns a text transcript.
  - Windows uses `System.Speech.Recognition` through PowerShell.
  - macOS uses a Swift helper with AVFoundation and Speech:
    `SFSpeechRecognizer`, `SFSpeechAudioBufferRecognitionRequest`, and `AVAudioEngine`.
  - Both stream interim text to the recording window and return one final transcript.
  - Linux native capture remains unavailable.
- Endpoint transcription: `transcribeAudio()` sends base64 WebM audio to a user-configured
  OpenAI-compatible `/v1/audio/transcriptions` service (Groq, OpenAI, local compat layers).
  Optional `Authorization: Bearer <apiKey>` header; 60s timeout; no silent fallback.
- `testTranscriptionEndpoint()` probes `GET {base}/v1/models` (with auth) for the settings
  page "Test connection"; 401/403 surface a distinct unauthorized error.
- `isVoiceRecognitionAvailable()` checks native prerequisites synchronously: Windows
  returns `true`; macOS requires an executable helper override or an executable `swiftc`;
  Linux returns `false`. This lightweight filesystem check does not request permissions,
  compile Swift, open the microphone, or prove that recognition is available at runtime.

## Non-Goals

- No background listening or full-duplex audio dialogue. Dictation runs only after the user starts it in the composer.
- No wake-word detection or voice replies.
- Does not own the UI for the microphone button; the renderer handles that.
- The composer dictation flow (MediaRecorder → endpoint) lives in the renderer
  (`src/widgets/composer/model/endpointDictation.ts`); this module serves its IPC.

## Public Entry

- `service.ts`: `startVoiceRecognition(signal?, onPreview?)` returns `{ ok, transcript }`
  or `{ ok, error }`; `isVoiceRecognitionAvailable()` checks native prerequisites.
- `transcription.ts`: `transcribeAudio()`, `testTranscriptionEndpoint()`, `resolveTranscriptionUrl()`, `resolveModelsUrl()`.
- `ipc.ts`: `registerVoiceInputIpc()` registers IPC handlers.

## macOS Helper

`NEW_CC_MACOS_SPEECH_HELPER` selects an executable helper override. Without an override,
Oria compiles the Swift helper once with `swiftc` and reuses a deterministic SHA256
cache under `os.tmpdir()`. Compilation uses a temporary location and publishes the
completed executable atomically. The Swift source is embedded in the main-process
bundle with `?raw`; packaged execution does not depend on a source file beside the app.
The default compilation path requires Xcode Command Line Tools. Missing tools and
compilation failures return explicit errors rather than silently changing recognition paths.

The app's `build.mac.extendInfo` supplies `NSSpeechRecognitionUsageDescription` and
`NSMicrophoneUsageDescription`. The compiled helper also embeds these permission usage
descriptions in its executable. `build/entitlements.mac.plist` includes the hardened
runtime audio-input entitlement; the existing macOS signing configuration uses this
plist for the app and inherited entitlements. Usage descriptions and entitlements do
not grant authorization: macOS still controls microphone and Speech permissions.

The helper requests microphone and Speech authorization before capture. Capture runs
for at most 24 seconds, or ends after about 1.8 seconds without speech changes once
speech has started. It stops `AVAudioEngine`, removes the input tap, calls `endAudio()`,
and allows a short bounded recognition finalization. Permission waiting, capture, and
finalization share a 30-second helper deadline. `SIGTERM` and `SIGINT` stop capture and
cancel recognition; the caller's `AbortSignal` terminates the helper. Denied/restricted
permissions, unavailable recognition, invalid audio hardware, and no speech surface as
errors. Apple Speech recognition may use Apple's speech services; native dictation is
not guaranteed to work offline.

## Native Stream Protocol

Windows and macOS use JSON lines on stdout:

```json
{"kind":"preview","text":"An interim hypothesis"}
{"kind":"final","text":"The completed transcript"}
{"kind":"error","error":"Speech recognition is unavailable"}
```

Previews are deduplicated and update the recording window without inserting text into
the composer. Successful recognition returns one final transcript. Structured errors
return a failed result; they do not become transcript text. Cancellation suppresses
late previews and the eventual result.

## IPC / Events

- `voice-input:start` — begin native voice recognition and return the transcript.
- `voice-input:start-preview` — start with a request ID and return the same final result.
- `voice-input:preview` — send interim text and its request ID to the recording window.
- `voice-input:cancel` — stop the current native recognition process from the owning window.
- `voice-input:is-available` — return whether native recognition prerequisites are present.
- `voice-input:transcribe` — `{ audioBase64, endpoint, model, apiKey? }` → endpoint transcription.
- `voice-input:test-endpoint` — `{ endpoint, apiKey? }` → models probe result.

## Safety Boundary

- Native recognition has a hard 30-second helper timeout; endpoint transcription has a
  60-second timeout. macOS compilation is a separate bounded preparation step.
- Native recognition permits one active process. Cancelling, switching conversations, or closing
  the input window stops capture. The composer clears that request's preview and discards its eventual transcript.
- With an endpoint configured, dictation audio is sent to that service. Without one,
  native recognition uses the operating system's speech stack, which may send audio
  to OS speech services. A loopback endpoint can also proxy to a remote service.
- The API key is sent only as the `Authorization` header to the configured endpoint and is
  never logged.

## Verification

Run the project checks and focused voice/composer regressions:

```sh
npm run typecheck
npm run lint
npm run build
npm run check:boundaries
npm run verify:ipc
npm run oria-core:source:verify
npx vitest run tests/unit/voice-input-macos-native.test.ts tests/unit/voice-input-native-cancellation.test.ts tests/unit/voice-input-transcription.test.ts tests/unit/endpoint-dictation.test.ts tests/unit/composer-dictation.test.tsx tests/unit/composer-turn-controls.test.tsx
```

The native service tests cover helper availability, protocol parsing, errors, timeout,
preview deduplication, and cancellation. IPC tests cover window ownership, request IDs,
and discarded late results; endpoint/composer tests cover preview, final insertion,
and recording cleanup. These tests use controlled processes and audio fixtures.

Compile the helper on macOS without executing it or requesting microphone access:

```sh
/usr/bin/swiftc -framework Foundation -framework AVFoundation -framework Speech electron/modules/voice-input/macos-speech-helper.swift -o /tmp/new-cc-macos-speech-verify
```

This is a compile-only check. The service's runtime compile additionally embeds the
helper usage-description plist. In restricted environments, set `CLANG_MODULE_CACHE_PATH`
and `SWIFT_MODULECACHE_PATH` to writable temporary directories if the compiler's
normal module cache is unavailable.

Manual acceptance remains required for real microphone recognition quality,
interactive macOS permission prompts, and packaged-app TCC behavior. On macOS and
Windows, start dictation in the composer and speak two phrases: previews should
appear while listening and the final text should enter once. Cancel a second recording
and verify that its preview clears without inserting text. Test denied permissions
and reauthorization in the packaged macOS app. No automated compile or fixture check
establishes those outcomes. Linux should report native recognition unavailable and
guide users to a transcription endpoint.

## Known Gaps

- Real microphone quality, interactive macOS permission prompts, and packaged TCC UX
  remain manually unverified.
- Linux native capture, voice replies, and full-duplex audio dialogue remain pending.
- No audio format control (server default codec), language selection, or noise filtering.
- whisper.cpp's official server route is `/inference`, not OpenAI-compatible; point the
  endpoint at an OpenAI-compatible layer instead.

## Future direction

Add Linux native capture and language/device selection. Validate microphone and
packaged permission behavior on supported platforms, then develop voice replies and
full-duplex behavior as separate features.
