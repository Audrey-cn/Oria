import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;

const harness = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  getByWebContentsId: vi.fn((id: number) => {
    if (id === 1) return { id: 'main', webContentsId: 1, type: 'main' };
    if (id === 2) return { id: 'thread-a', webContentsId: 2, type: 'thread', sessionId: 'a' };
    if (id === 3) return { id: 'quick', webContentsId: 3, type: 'quick' };
    return undefined;
  }),
  testTranscriptionEndpoint: vi.fn(async () => ({ ok: true })),
  transcribeAudio: vi.fn(async () => ({ ok: true, transcript: 'hi' })),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => harness.handlers.set(channel, handler)),
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: { getByWebContentsId: harness.getByWebContentsId },
}));

vi.mock('@electron/modules/voice-input/service', () => ({
  isVoiceRecognitionAvailable: vi.fn(() => true),
  startVoiceRecognition: vi.fn(async () => ({ ok: true, transcript: '' })),
}));

vi.mock('@electron/modules/voice-input/transcription', () => ({
  transcribeAudio: harness.transcribeAudio,
  testTranscriptionEndpoint: harness.testTranscriptionEndpoint,
}));

const mainEvent = { sender: { id: 1, isDestroyed: () => false } };

const nonMainEvents: Array<[unknown, string]> = [
  [{ sender: { id: 2, isDestroyed: () => false } }, 'thread window'],
  [{ sender: { id: 3, isDestroyed: () => false } }, 'quick window'],
  [{}, 'missing sender'],
  [{ sender: { id: 1, isDestroyed: () => true } }, 'destroyed main sender'],
  [{ sender: { id: 99, isDestroyed: () => false } }, 'unregistered sender'],
];

const request = { endpoint: 'https://api.example.test/v1', apiKey: 'sk-test' };

describe('voice input IPC boundary', () => {
  beforeAll(async () => {
    const { registerVoiceInputIpc } = await import('@electron/modules/voice-input/ipc');
    registerVoiceInputIpc();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('voice-input:test-endpoint', () => {
    const invoke = (event: unknown) =>
      Promise.resolve().then(() =>
        harness.handlers.get('voice-input:test-endpoint')?.(event, request)
      );

    it.each(nonMainEvents)('rejects a %s without probing the endpoint', async (event) => {
      await expect(invoke(event)).rejects.toThrow('Main window access required.');
      expect(harness.testTranscriptionEndpoint).not.toHaveBeenCalled();
    });

    it('allows the main window through to the transcription probe', async () => {
      await expect(invoke(mainEvent)).resolves.toEqual({ ok: true });
      expect(harness.testTranscriptionEndpoint).toHaveBeenCalledWith(
        request.endpoint,
        request.apiKey
      );
    });
  });

  // The composer dictates from thread and quick windows, so transcription stays
  // open to every window; the endpoint it carries is validated in transcription.ts.
  it('keeps voice-input:transcribe open to a thread window', async () => {
    const result = await Promise.resolve().then(() =>
      harness.handlers
        .get('voice-input:transcribe')
        ?.(
          { sender: { id: 2, isDestroyed: () => false } },
          { audioBase64: 'AAAA', endpoint: request.endpoint, model: 'whisper-1' }
        )
    );
    expect(result).toEqual({ ok: true, transcript: 'hi' });
    expect(harness.transcribeAudio).toHaveBeenCalled();
  });
});
