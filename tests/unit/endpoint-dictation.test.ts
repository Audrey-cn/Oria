// @vitest-environment jsdom
import { describe, expect, it, vi, type Mock } from 'vitest';

import {
  createEndpointDictation,
  type EndpointDictationStatus,
  type MediaRecorderLike,
} from '../../src/widgets/composer/model/endpointDictation';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

interface Harness {
  controller: ReturnType<typeof createEndpointDictation>;
  statuses: EndpointDictationStatus[];
  transcripts: string[];
  getUserMedia: Mock;
  createRecorder: Mock;
  recorder: MediaRecorderLike & { start: Mock; stop: Mock };
  transcribe: Mock;
  stream: { getTracks: () => Array<{ stop: Mock }> };
  track: { stop: Mock };
}

function createHarness(overrides: Record<string, unknown> = {}): Harness {
  const statuses: EndpointDictationStatus[] = [];
  const transcripts: string[] = [];
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] };
  const recorder = {
    start: vi.fn(),
    stop: vi.fn(),
    ondataavailable: null,
    onstop: null,
    onerror: null,
    mimeType: 'audio/webm;codecs=opus',
  };
  const harness: Harness = {
    controller: null as unknown as Harness['controller'],
    statuses,
    transcripts,
    getUserMedia: vi.fn().mockResolvedValue(stream),
    createRecorder: vi.fn().mockReturnValue(recorder),
    recorder: recorder as unknown as Harness['recorder'],
    transcribe: vi.fn().mockResolvedValue({ ok: true, transcript: 'hello' }),
    stream: stream as unknown as Harness['stream'],
    track: track as unknown as Harness['track'],
  };
  harness.controller = createEndpointDictation({
    endpoint: 'https://api.example.com',
    model: 'whisper-1',
    apiKey: 'sk-test',
    deviceId: 'mic-1',
    getUserMedia: harness.getUserMedia as unknown as typeof navigator.mediaDevices.getUserMedia,
    createRecorder: harness.createRecorder,
    transcribe: harness.transcribe,
    onStatus: (status) => statuses.push(status),
    onTranscript: (text) => transcripts.push(text),
    ...overrides,
  });
  return harness;
}

describe('createEndpointDictation', () => {
  it('records, then stop-and-transcribes on the second toggle', async () => {
    const h = createHarness();

    await h.controller.toggle();

    expect(h.statuses).toEqual([{ kind: 'recording' }]);
    expect(h.recorder.start).toHaveBeenCalledTimes(1);
    expect(h.getUserMedia).toHaveBeenCalledWith({
      audio: { deviceId: { exact: 'mic-1' } },
    });

    await h.controller.toggle();
    expect(h.recorder.stop).toHaveBeenCalledTimes(1);

    h.recorder.ondataavailable?.({ data: new Blob(['x']) });
    h.recorder.onstop?.();
    await flush();

    expect(h.statuses).toEqual([
      { kind: 'recording' },
      { kind: 'transcribing' },
      { kind: 'transcript', text: 'hello' },
      { kind: 'idle' },
    ]);
    expect(h.transcripts).toEqual(['hello']);
    expect(h.transcribe).toHaveBeenCalledWith({
      audioBase64: 'eA==',
      endpoint: 'https://api.example.com',
      model: 'whisper-1',
      apiKey: 'sk-test',
    });
  });

  it('stops a hands-free recording after speech followed by silence', async () => {
    vi.useFakeTimers({
      toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'],
    });
    const close = vi.fn(async () => {});
    let amplitude = 0;
    vi.stubGlobal(
      'AudioContext',
      class {
        createMediaStreamSource() {
          return { connect: vi.fn() };
        }
        createAnalyser() {
          return {
            fftSize: 32,
            getFloatTimeDomainData: (samples: Float32Array) => samples.fill(amplitude),
          };
        }
        resume() {
          return Promise.resolve();
        }
        close = close;
      }
    );
    const h = createHarness({ handsFree: true });
    try {
      await h.controller.toggle();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(h.recorder.stop).not.toHaveBeenCalled();
      amplitude = 0.1;
      await vi.advanceTimersByTimeAsync(200);
      amplitude = 0;
      await vi.advanceTimersByTimeAsync(1_500);
      expect(h.recorder.stop).toHaveBeenCalledOnce();
      expect(close).toHaveBeenCalledOnce();

      h.recorder.ondataavailable?.({ data: new Blob(['x']) });
      h.recorder.onstop?.();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
    await flush();
    expect(h.transcripts).toEqual(['hello']);
    h.controller.dispose();
  });

  it('previews cumulative loopback snapshots and commits only the full stop result', async () => {
    const transcribe = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, transcript: 'preview' })
      .mockRejectedValueOnce(new Error('unfinished media rejected'))
      .mockResolvedValueOnce({ ok: true, transcript: 'final' });
    const h = createHarness({ endpoint: 'http://127.0.0.1:8080/v1', transcribe });

    await h.controller.toggle();
    expect(h.recorder.start).toHaveBeenCalledWith(3000);
    h.recorder.ondataavailable?.({ data: new Blob(['a']) });
    await flush();
    expect(h.statuses.at(-1)).toEqual({ kind: 'partial', text: 'preview' });
    expect(h.transcripts).toEqual([]);

    h.recorder.ondataavailable?.({ data: new Blob(['b']) });
    await flush();
    expect(transcribe.mock.calls[1]?.[0]).toMatchObject({ audioBase64: 'YWI=', partial: true });
    expect(h.statuses.at(-1)).toEqual({ kind: 'partial', text: 'preview' });
    await h.controller.toggle();
    h.recorder.ondataavailable?.({ data: new Blob(['c']) });
    h.recorder.onstop?.();
    await flush();
    expect(transcribe.mock.calls[2]?.[0]).toMatchObject({ audioBase64: 'YWJj' });
    expect(transcribe.mock.calls[2]?.[0]).not.toHaveProperty('partial');
    expect(h.transcripts).toEqual(['final']);
  });

  it('coalesces chunks while a partial is pending and drops its result after disposal', async () => {
    let finish!: (result: { ok: boolean; transcript: string }) => void;
    const transcribe = vi.fn().mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const h = createHarness({ endpoint: 'http://localhost:8080', transcribe });
    await h.controller.toggle();
    h.recorder.ondataavailable?.({ data: new Blob(['a']) });
    await flush();
    h.recorder.ondataavailable?.({ data: new Blob(['b']) });
    await flush();
    expect(transcribe).toHaveBeenCalledTimes(1);
    h.controller.dispose();
    finish({ ok: true, transcript: 'late' });
    await flush();
    expect(h.statuses).toEqual([{ kind: 'recording' }]);
    expect(h.transcripts).toEqual([]);
  });

  it('does not send a chunk preview to a remote endpoint', async () => {
    const h = createHarness();
    await h.controller.toggle();
    expect(h.recorder.start).toHaveBeenCalledWith();
    h.recorder.ondataavailable?.({ data: new Blob(['a']) });
    await flush();
    expect(h.transcribe).not.toHaveBeenCalled();
    h.controller.dispose();
  });

  it('maps a failed transcription to transcribeError and goes idle', async () => {
    const h = createHarness({
      transcribe: vi.fn().mockResolvedValue({ ok: false, error: 'HTTP 500: boom' }),
    });

    await h.controller.toggle();
    await h.controller.toggle();
    h.recorder.ondataavailable?.({ data: new Blob(['x']) });
    h.recorder.onstop?.();
    await flush();

    expect(h.statuses).toEqual([
      { kind: 'recording' },
      { kind: 'transcribing' },
      { kind: 'transcribeError', detail: 'HTTP 500: boom' },
      { kind: 'idle' },
    ]);
    expect(h.transcripts).toEqual([]);
  });

  it('maps a thrown transcription to transcribeError with the message', async () => {
    const h = createHarness({
      transcribe: vi.fn().mockRejectedValue(new Error('network down')),
    });

    await h.controller.toggle();
    await h.controller.toggle();
    h.recorder.ondataavailable?.({ data: new Blob(['x']) });
    h.recorder.onstop?.();
    await flush();

    expect(h.statuses).toEqual([
      { kind: 'recording' },
      { kind: 'transcribing' },
      { kind: 'transcribeError', detail: 'network down' },
      { kind: 'idle' },
    ]);
  });

  it('reports permission denied without creating a recorder', async () => {
    const h = createHarness({
      getUserMedia: vi.fn().mockRejectedValue(new DOMException('denied', 'NotAllowedError')),
    });

    await h.controller.toggle();

    expect(h.statuses).toEqual([{ kind: 'permissionDenied' }]);
    expect(h.createRecorder).not.toHaveBeenCalled();
  });

  it('reports a generic start error with its message', async () => {
    const h = createHarness({
      getUserMedia: vi.fn().mockRejectedValue(new Error('no mic found')),
    });

    await h.controller.toggle();

    expect(h.statuses).toEqual([{ kind: 'startError', detail: 'no mic found' }]);
  });

  it('auto-stops and transcribes after maxDurationMs', async () => {
    vi.useFakeTimers();
    try {
      const h = createHarness({ maxDurationMs: 1000 });

      const started = h.controller.toggle();
      await vi.advanceTimersByTimeAsync(0);
      await started;
      expect(h.recorder.start).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1000);
      expect(h.recorder.stop).toHaveBeenCalledTimes(1);

      h.recorder.ondataavailable?.({ data: new Blob(['x']) });
      h.recorder.onstop?.();
      await vi.advanceTimersByTimeAsync(0);

      expect(h.statuses).toEqual([
        { kind: 'recording' },
        { kind: 'transcribing' },
        { kind: 'transcript', text: 'hello' },
        { kind: 'idle' },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores toggles while stopping or transcribing', async () => {
    const pending = new Promise<{ ok: boolean; transcript?: string }>(() => {});
    const h = createHarness({ transcribe: vi.fn().mockReturnValue(pending) });

    await h.controller.toggle();
    await h.controller.toggle();
    expect(h.recorder.stop).toHaveBeenCalledTimes(1);

    // stopping 状态：再次 toggle 不追加 stop。
    await h.controller.toggle();
    expect(h.recorder.stop).toHaveBeenCalledTimes(1);

    h.recorder.ondataavailable?.({ data: new Blob(['x']) });
    h.recorder.onstop?.();
    await flush();

    // transcribing 状态：再次 toggle 不发起新录音。
    await h.controller.toggle();
    expect(h.getUserMedia).toHaveBeenCalledTimes(1);
    expect(h.statuses.filter((status) => status.kind === 'recording')).toHaveLength(1);
  });

  it('dispose stops tracks and the recorder during recording', async () => {
    const h = createHarness();

    await h.controller.toggle();
    h.controller.dispose();

    expect(h.track.stop).toHaveBeenCalledTimes(1);
    expect(h.recorder.stop).toHaveBeenCalledTimes(1);
  });

  it('reports an error when no audio was captured', async () => {
    const h = createHarness();

    await h.controller.toggle();
    await h.controller.toggle();
    // 不触发 ondataavailable —— 直接 onstop。
    h.recorder.onstop?.();
    await flush();

    expect(h.statuses).toEqual([
      { kind: 'recording' },
      { kind: 'startError', detail: 'No audio captured.' },
    ]);
    expect(h.transcribe).not.toHaveBeenCalled();
  });

  it('blocks a late onstop after an onerror fail', async () => {
    const h = createHarness();

    await h.controller.toggle();
    h.recorder.onerror?.(new Event('error'));
    h.recorder.ondataavailable?.({ data: new Blob(['x']) });
    h.recorder.onstop?.();
    await flush();

    expect(h.statuses).toEqual([
      { kind: 'recording' },
      { kind: 'transcribeError', detail: 'Recorder error.' },
    ]);
    expect(h.transcribe).not.toHaveBeenCalled();
  });
});

it('releases a timed-out grant without taking over a newer dictation', async () => {
  vi.useFakeTimers();
  try {
    const h = createHarness();
    const old = { stop: vi.fn() };
    let grant!: () => void;
    h.getUserMedia.mockReturnValueOnce(
      new Promise((resolve) => {
        grant = () => resolve({ getTracks: () => [old] });
      })
    );
    const starting = h.controller.toggle();
    await vi.advanceTimersByTimeAsync(30_000);
    await starting;
    expect(h.statuses).toEqual([
      { kind: 'startError', detail: expect.stringContaining('Microphone') },
    ]);
    await h.controller.toggle();
    grant();
    await Promise.resolve();
    expect(old.stop).toHaveBeenCalledOnce();
    expect(h.track.stop).not.toHaveBeenCalled();
    expect(h.recorder.start).toHaveBeenCalledOnce();
    h.controller.dispose();
    expect(h.track.stop).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
