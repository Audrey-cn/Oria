// NC 特有功能（不参与镜像对账）：转写端点听写流程（MediaRecorder → voiceInput.transcribe）。
// Codex 原生端听写走浏览器内识别；Oria 提供可配置 OpenAI 兼容 /v1/audio/transcriptions
// 上行路径。本模块把该流程抽成纯工厂（可注入 getUserMedia / MediaRecorder / transcribe），
// 无需渲染 InputArea 即可单测。失败不静默回退：所有失败均以显式状态上抛。

import { acquireMicrophone } from '../../../shared/lib/acquireMicrophone';
import { NO_AUDIO_CAPTURED } from '../../../shared/lib/voiceFeedback';
import { bytesToBase64 } from '../../../shared/utils/bytesToBase64';
import { isLoopbackTranscriptionEndpoint } from '../../../../electron/shared/voiceTranscriptionEndpoint';

export interface MediaRecorderLike {
  start(timeslice?: number): void;
  stop(): void;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((event: unknown) => void) | null;
  readonly mimeType: string;
}

export type MediaRecorderFactory = (stream: MediaStream) => MediaRecorderLike;

export type TranscribeFn = (input: {
  audioBase64: string;
  endpoint: string;
  model: string;
  apiKey?: string;
  partial?: boolean;
}) => Promise<{ ok: boolean; transcript?: string; error?: string }>;

export type EndpointDictationStatus =
  | { kind: 'recording' }
  | { kind: 'transcribing' }
  | { kind: 'transcript'; text: string }
  | { kind: 'partial'; text: string }
  | { kind: 'permissionDenied' }
  | { kind: 'startError'; detail?: string }
  | { kind: 'transcribeError'; detail?: string }
  | { kind: 'idle' };

export interface EndpointDictationOptions {
  endpoint: string;
  model?: string;
  apiKey?: string;
  deviceId?: string;
  /** 录音上限（毫秒），超时自动停止并转写。默认 60_000。 */
  maxDurationMs?: number;
  handsFree?: boolean;
  getUserMedia?: typeof navigator.mediaDevices.getUserMedia;
  createRecorder?: MediaRecorderFactory;
  transcribe?: TranscribeFn;
  onStatus?: (status: EndpointDictationStatus) => void;
  onTranscript?: (text: string) => void;
}

export interface EndpointDictationController {
  toggle(): Promise<void>;
  dispose(): void;
}

const DEFAULT_MAX_DURATION_MS = 60_000;
const PARTIAL_INTERVAL_MS = 3_000;
const SPEECH_RMS_THRESHOLD = 0.015;
const SILENCE_DURATION_MS = 1_400;

function watchForSpeechEnd(stream: MediaStream, onSpeechEnd: () => void): () => void {
  if (typeof AudioContext === 'undefined') return () => {};
  let context: AudioContext | undefined;
  try {
    const audio = new AudioContext();
    context = audio;
    const source = audio.createMediaStreamSource(stream);
    const analyser = audio.createAnalyser();
    source.connect(analyser);
    void audio.resume().catch(() => {});
    const samples = new Float32Array(analyser.fftSize);
    let lastSpeechAt: number | undefined;
    const interval = setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      let energy = 0;
      for (const sample of samples) energy += sample * sample;
      const now = performance.now();
      if (Math.sqrt(energy / samples.length) >= SPEECH_RMS_THRESHOLD) lastSpeechAt = now;
      else if (lastSpeechAt !== undefined && now - lastSpeechAt >= SILENCE_DURATION_MS)
        onSpeechEnd();
    }, 100);
    return () => {
      clearInterval(interval);
      void audio.close().catch(() => {});
    };
  } catch {
    void context?.close().catch(() => {});
    return () => {};
  }
}

export function createEndpointDictation(
  options: EndpointDictationOptions
): EndpointDictationController {
  const {
    endpoint,
    model = '',
    apiKey,
    deviceId,
    maxDurationMs = DEFAULT_MAX_DURATION_MS,
    handsFree = false,
    getUserMedia = (input) => navigator.mediaDevices.getUserMedia(input),
    createRecorder = (stream) => new MediaRecorder(stream) as unknown as MediaRecorderLike,
    transcribe = (input) =>
      window.electronAPI?.voiceInput?.transcribe(input) ??
      Promise.resolve({ ok: false, error: 'Voice transcription bridge not available.' }),
    onStatus = () => {},
    onTranscript = () => {},
  } = options;
  const emit = onStatus;

  let state: 'idle' | 'starting' | 'recording' | 'stopping' | 'transcribing' = 'idle';
  const localEndpoint = isLoopbackTranscriptionEndpoint(endpoint);
  let disposed = false;
  const lifetime = new AbortController();
  let partialRequest: Promise<void> | null = null;
  let recorder: MediaRecorderLike | null = null;
  let stream: MediaStream | null = null;
  let chunks: Blob[] = [];
  let stopWatchingSpeech: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const releaseStream = () => {
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
  };

  const clearTimer = () => {
    stopWatchingSpeech?.();
    stopWatchingSpeech = undefined;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const fail = (status: EndpointDictationStatus) => {
    clearTimer();
    releaseStream();
    recorder = null;
    chunks = [];
    state = 'idle';
    emit(status);
  };

  // onstop 触发；onerror 先行 fail 置 idle 后的迟到 onstop 在此被挡下。
  const finalize = async (): Promise<void> => {
    if (disposed || state !== 'stopping') return;
    clearTimer();
    releaseStream();
    const captured = chunks;
    const mimeType = recorder?.mimeType || 'audio/webm';
    recorder = null;
    chunks = [];
    if (captured.length === 0) {
      state = 'idle';
      emit({ kind: 'startError', detail: NO_AUDIO_CAPTURED });
      return;
    }
    state = 'transcribing';
    emit({ kind: 'transcribing' });
    try {
      const blob = new Blob(captured, { type: mimeType });
      const audioBase64 = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
      await partialRequest;
      if (disposed) return;
      const result = await transcribe({ audioBase64, endpoint, model, apiKey });
      if (disposed) return;
      if (result.ok && result.transcript) {
        onTranscript(result.transcript);
        emit({ kind: 'transcript', text: result.transcript });
      } else {
        emit({ kind: 'transcribeError', detail: result.error });
      }
    } catch (error) {
      if (!disposed) {
        emit({
          kind: 'transcribeError',
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    } finally {
      state = 'idle';
      if (!disposed) emit({ kind: 'idle' });
    }
  };

  const requestPartial = async (activeRecorder: MediaRecorderLike) => {
    // Individual MediaRecorder chunks can lack WebM headers. Send a recording prefix.
    const snapshot = new Blob(chunks, { type: activeRecorder.mimeType });
    try {
      const audioBase64 = bytesToBase64(new Uint8Array(await snapshot.arrayBuffer()));
      if (recorder !== activeRecorder || state !== 'recording') return;
      const result = await transcribe({ audioBase64, endpoint, model, apiKey, partial: true });
      if (recorder === activeRecorder && state === 'recording' && result.ok && result.transcript) {
        emit({ kind: 'partial', text: result.transcript });
      }
    } catch {
      // A server may reject unfinished media. The full recording remains available on stop.
    }
  };

  const wireRecorder = (created: MediaRecorderLike) => {
    created.ondataavailable = (event) => {
      if (recorder !== created || event.data.size === 0) return;
      chunks.push(event.data);
      if (
        localEndpoint &&
        created.mimeType.startsWith('audio/webm') &&
        state === 'recording' &&
        !partialRequest
      ) {
        partialRequest = requestPartial(created).finally(() => {
          partialRequest = null;
        });
      }
    };
    created.onstop = () => {
      if (recorder === created) void finalize();
    };
    created.onerror = () => {
      if (recorder === created && (state === 'recording' || state === 'stopping')) {
        fail({ kind: 'transcribeError', detail: 'Recorder error.' });
      }
    };
  };

  const stopRecording = () => {
    if (state !== 'recording') return;
    state = 'stopping';
    clearTimer();
    try {
      recorder?.stop();
    } catch (error) {
      fail({
        kind: 'transcribeError',
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const toggle = async (): Promise<void> => {
    if (disposed || state === 'starting' || state === 'stopping' || state === 'transcribing') {
      return;
    }
    if (state === 'recording') {
      stopRecording();
      return;
    }

    state = 'starting';
    try {
      stream = await acquireMicrophone(
        getUserMedia(deviceId ? { audio: { deviceId: { exact: deviceId } } } : { audio: true }),
        lifetime.signal
      );
      if (disposed) {
        releaseStream();
        return;
      }
    } catch (error) {
      if (disposed) return;
      if (
        error instanceof DOMException &&
        (error.name === 'NotAllowedError' || error.name === 'SecurityError')
      ) {
        fail({ kind: 'permissionDenied' });
        return;
      }
      fail({ kind: 'startError', detail: error instanceof Error ? error.message : String(error) });
      return;
    }

    try {
      const created = createRecorder(stream);
      wireRecorder(created);
      recorder = created;
      chunks = [];
      if (localEndpoint) created.start(PARTIAL_INTERVAL_MS);
      else created.start();
      state = 'recording';
      emit({ kind: 'recording' });
      timer = setTimeout(stopRecording, maxDurationMs);
      if (handsFree) stopWatchingSpeech = watchForSpeechEnd(stream, stopRecording);
    } catch (error) {
      releaseStream();
      recorder = null;
      chunks = [];
      state = 'idle';
      emit({ kind: 'startError', detail: error instanceof Error ? error.message : String(error) });
    }
  };

  const dispose = (): void => {
    disposed = true;
    lifetime.abort();
    clearTimer();
    if (state === 'recording' || state === 'stopping') {
      try {
        recorder?.stop();
      } catch {
        // 未启动/已停止时忽略。
      }
    }
    releaseStream();
    recorder = null;
    chunks = [];
    state = 'idle';
  };

  return { toggle, dispose };
}
