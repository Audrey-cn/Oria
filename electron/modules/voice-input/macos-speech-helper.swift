import Foundation
import AVFoundation
import Speech
import Darwin

// LaunchServices starts this helper inside its own app bundle, whose Info.plist
// supplies the Speech Recognition and Microphone usage descriptions for TCC.

// AVAudioEngine delivers buffers on an audio thread. The gate serializes append
// with endAudio; every other piece of capture state belongs to the main queue.
private final class AudioBufferGate: @unchecked Sendable {
    private let lock = NSLock()
    private let request: SFSpeechAudioBufferRecognitionRequest
    private var acceptingAudio = true

    init(request: SFSpeechAudioBufferRecognitionRequest) {
        self.request = request
    }

    func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        defer { lock.unlock() }
        if acceptingAudio {
            request.append(buffer)
        }
    }

    func endAudio() {
        lock.lock()
        defer { lock.unlock() }
        guard acceptingAudio else { return }
        acceptingAudio = false
        request.endAudio()
    }
}

// Authorization and recognition callbacks marshal only their values to main.
// @unchecked Sendable is confined to that queue and the locked audio gate above.
private final class SpeechCapture: @unchecked Sendable {
    private enum Phase {
        case authorizing, capturing, finalizing, finished
    }

    private let maximumCaptureDuration: TimeInterval = 24
    private let silenceDuration: TimeInterval = 1.8
    private let finalizationDuration: TimeInterval = 2
    // Emit the helper's actionable permission/timeout error before the caller's
    // 30-second hard stop, allowing for process startup and JSON delivery.
    private let maximumProcessDuration: TimeInterval = 28

    private var phase = Phase.authorizing
    private var processDeadline: TimeInterval = 0
    private var captureDeadline: TimeInterval = 0
    private var finalizationDeadline: TimeInterval = 0
    private var lastSpeechChange: TimeInterval?
    private var latestText = ""
    private var lastPreview = ""

    private var recognizer: SFSpeechRecognizer?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var audioEngine: AVAudioEngine?
    private var audioGate: AudioBufferGate?
    private var tapInstalled = false
    private var watchdog: DispatchSourceTimer?
    private var captureTimer: DispatchSourceTimer?
    private var processTimer: DispatchSourceTimer?
    private var signalSources: [DispatchSourceSignal] = []

    private var now: TimeInterval {
        ProcessInfo.processInfo.systemUptime
    }

    func start() {
        dispatchPrecondition(condition: .onQueue(.main))
        processDeadline = now + maximumProcessDuration
        installSignalHandlers()
        if let index = CommandLine.arguments.firstIndex(of: "--pid-file") {
            guard index + 1 < CommandLine.arguments.count else {
                fail("Missing path for --pid-file.")
                return
            }
            do {
                try String(ProcessInfo.processInfo.processIdentifier).write(
                    toFile: CommandLine.arguments[index + 1], atomically: true, encoding: .utf8)
            } catch {
                fail("Could not write speech helper PID: \(error.localizedDescription)")
                return
            }
        }
        startTimers()

        SFSpeechRecognizer.requestAuthorization { [weak self] status in
            DispatchQueue.main.async {
                self?.speechAuthorizationCompleted(status)
            }
        }
    }

    private func speechAuthorizationCompleted(_ status: SFSpeechRecognizerAuthorizationStatus) {
        guard phase == .authorizing else { return }
        switch status {
        case .authorized:
            AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
                DispatchQueue.main.async {
                    self?.microphoneAuthorizationCompleted(granted: granted)
                }
            }
        case .denied:
            fail("Speech recognition permission denied. Allow Speech Recognition in System Settings > Privacy & Security.")
        case .restricted:
            fail("Speech recognition permission restricted by this device's policy.")
        case .notDetermined:
            fail("Speech recognition permission was not granted.")
        @unknown default:
            fail("Speech recognition permission has an unsupported authorization status.")
        }
    }

    private func microphoneAuthorizationCompleted(granted: Bool) {
        guard phase == .authorizing else { return }
        let status = AVCaptureDevice.authorizationStatus(for: .audio)
        switch status {
        case .restricted:
            fail("Microphone permission restricted by this device's policy.")
        case .denied:
            fail("Microphone permission denied. Allow Microphone access in System Settings > Privacy & Security.")
        case .authorized where granted:
            startCapture()
        case .authorized, .notDetermined:
            fail("Microphone permission was not granted.")
        @unknown default:
            fail("Microphone permission has an unsupported authorization status.")
        }
    }

    private func startCapture() {
        guard phase == .authorizing else { return }
        // Reserve the final two seconds even when a permission prompt took time.
        captureDeadline = min(now + maximumCaptureDuration, processDeadline - finalizationDuration)
        guard captureDeadline > now else {
            fail("Speech capture timed out while waiting for permission.")
            return
        }

        guard let recognizer = SFSpeechRecognizer(locale: Locale.current), recognizer.isAvailable else {
            fail("Speech recognizer unavailable for the current locale (\(Locale.current.identifier)).")
            return
        }
        self.recognizer = recognizer
        recognizer.queue = .main

        let engine = AVAudioEngine()
        self.audioEngine = engine
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.channelCount > 0, format.sampleRate.isFinite, format.sampleRate > 0 else {
            fail("Microphone unavailable: the audio input has an invalid channel count or sample rate.")
            return
        }

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.taskHint = .dictation
        let gate = AudioBufferGate(request: request)
        audioGate = gate
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            gate.append(buffer)
        }
        tapInstalled = true
        phase = .capturing

        recognitionTask = recognizer.recognitionTask(with: request) { [weak self] result, error in
            // Avoid carrying Speech objects across queues. Errors take precedence
            // even if the same callback also includes a usable final result.
            let text = result?.bestTranscription.formattedString
            let isFinal = result?.isFinal ?? false
            let errorMessage = error.map { error -> String in
                let failure = error as NSError
                return "Speech recognition failed (\(failure.domain):\(failure.code)): \(failure.localizedDescription)"
            }
            let deliver: @Sendable () -> Void = { [weak self] in
                self?.recognitionUpdated(text: text, isFinal: isFinal, errorMessage: errorMessage)
            }
            if Thread.isMainThread {
                deliver()
            } else {
                DispatchQueue.main.async(execute: deliver)
            }
        }

        do {
            engine.prepare()
            try engine.start()
            let timer = DispatchSource.makeTimerSource(queue: .main)
            timer.schedule(deadline: .now() + max(0, captureDeadline - now))
            timer.setEventHandler { [weak self] in self?.beginFinalization() }
            captureTimer = timer
            timer.resume()
        } catch {
            fail("Microphone capture could not start: \(error.localizedDescription)")
        }
    }

    private func recognitionUpdated(text: String?, isFinal: Bool, errorMessage: String?) {
        guard phase == .capturing || phase == .finalizing else { return }
        if let errorMessage {
            fail(errorMessage)
            return
        }

        if let text {
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty, trimmed != latestText {
                latestText = trimmed
                lastSpeechChange = now
            }
            if !isFinal, !trimmed.isEmpty, trimmed != lastPreview {
                lastPreview = trimmed
                guard emit(["kind": "preview", "text": trimmed]) else {
                    fail("Could not write speech recognition output.")
                    return
                }
            }
        }

        if isFinal {
            finishWithLatestText()
        }
    }

    private func startTimers() {
        let watchdog = DispatchSource.makeTimerSource(queue: .main)
        watchdog.schedule(deadline: .now(), repeating: .milliseconds(100), leeway: .milliseconds(10))
        watchdog.setEventHandler { [weak self] in self?.checkCaptureDeadline() }
        self.watchdog = watchdog
        watchdog.resume()

        let processTimer = DispatchSource.makeTimerSource(queue: .main)
        processTimer.schedule(deadline: .now() + max(0, processDeadline - now))
        processTimer.setEventHandler { [weak self] in
            guard let self, self.phase != .finished else { return }
            if self.phase == .authorizing {
                self.fail("Speech capture timed out while waiting for permission.")
            } else {
                self.finishWithLatestText()
            }
        }
        self.processTimer = processTimer
        processTimer.resume()
    }

    private func checkCaptureDeadline() {
        switch phase {
        case .capturing:
            let silenceExpired = lastSpeechChange.map { now - $0 >= silenceDuration } ?? false
            if now >= captureDeadline || silenceExpired {
                beginFinalization()
            }
        case .finalizing:
            if now >= finalizationDeadline {
                finishWithLatestText()
            }
        case .authorizing, .finished:
            break
        }
    }

    private func beginFinalization() {
        guard phase == .capturing else { return }
        phase = .finalizing
        captureTimer?.cancel()
        finalizationDeadline = min(now + finalizationDuration, processDeadline)
        stopAudio()
    }

    private func installSignalHandlers() {
        // Broken output pipes become write errors rather than abrupt termination.
        signal(SIGPIPE, SIG_IGN)
        for number in [SIGUSR1, SIGTERM, SIGINT] {
            signal(number, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
            source.setEventHandler { [weak self] in
                guard let self else { return }
                if number == SIGUSR1 {
                    switch self.phase {
                    case .capturing:
                        self.beginFinalization()
                    case .authorizing:
                        self.fail("Speech capture cancelled while waiting for permission.")
                    case .finalizing, .finished:
                        break
                    }
                } else {
                    self.finish(message: ["kind": "error", "error": "Speech capture cancelled (signal \(number))."], status: 128 + number)
                }
            }
            signalSources.append(source)
            source.resume()
        }
    }

    private func stopAudio() {
        if let engine = audioEngine {
            engine.stop()
            if tapInstalled {
                engine.inputNode.removeTap(onBus: 0)
                tapInstalled = false
            }
        }
        // Apple requires endAudio() to let the recognizer finalize its buffers.
        audioGate?.endAudio()
    }

    private func finishWithLatestText() {
        if latestText.isEmpty {
            fail("No speech detected. Please speak and try again.")
        } else {
            finish(message: ["kind": "final", "text": latestText], status: EXIT_SUCCESS)
        }
    }

    private func fail(_ error: String) {
        finish(message: ["kind": "error", "error": error], status: EXIT_FAILURE)
    }

    private func finish(message: [String: String], status: Int32) {
        guard phase != .finished else { return }
        // Fence all queued callbacks before cancellation can cause another one.
        phase = .finished
        watchdog?.cancel()
        captureTimer?.cancel()
        processTimer?.cancel()
        signalSources.forEach { $0.cancel() }
        stopAudio()
        recognitionTask?.cancel()
        recognitionTask = nil
        audioGate = nil
        audioEngine = nil
        recognizer = nil
        let wroteOutput = emit(message)
        exit(wroteOutput ? status : EXIT_FAILURE)
    }

    @discardableResult
    private func emit(_ message: [String: String]) -> Bool {
        do {
            var line = try JSONSerialization.data(withJSONObject: message, options: [.sortedKeys])
            line.append(0x0A)
            try FileHandle.standardOutput.write(contentsOf: line)
            return true
        } catch {
            return false
        }
    }
}

private let capture = SpeechCapture()
DispatchQueue.main.async { capture.start() }
// Speech/AVFoundation authorization needs the main thread's RunLoop, beyond
// merely draining DispatchQueue.main. In a command-line helper dispatchMain()
// parks that thread and can leave first-use permission callbacks undelivered.
RunLoop.main.run()
