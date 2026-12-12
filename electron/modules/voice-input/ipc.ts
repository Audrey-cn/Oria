import { ipcMain, type WebContents } from 'electron';
import { isVoiceRecognitionAvailable, startVoiceRecognition } from './service';
import { transcribeAudio, testTranscriptionEndpoint } from './transcription';
import { windowRegistryService } from '../window-registry';

type VoiceInputIpcEvent = {
  sender?: { id?: number; isDestroyed?: () => boolean };
};

function assertMainWindowAuthorized(event: VoiceInputIpcEvent | null | undefined): void {
  const sender = event?.sender;
  if (
    sender?.isDestroyed?.() === true ||
    typeof sender?.id !== 'number' ||
    windowRegistryService.getByWebContentsId(sender.id)?.type !== 'main'
  ) {
    throw new Error('Main window access required.');
  }
}

export function registerVoiceInputIpc(): void {
  let active:
    { sender: WebContents; controller: AbortController; stop: AbortController } | undefined;
  const start = async (sender: WebContents, requestId?: string) => {
    if (active) return { ok: false, error: 'Voice recognition is already running.' };
    const controller = new AbortController();
    const stop = new AbortController();
    const cancel = () => controller.abort();
    active = { sender, controller, stop };
    sender.once('destroyed', cancel);
    try {
      const result = await startVoiceRecognition(
        controller.signal,
        requestId === undefined
          ? undefined
          : (text) => {
              if (
                active?.controller !== controller ||
                controller.signal.aborted ||
                sender.isDestroyed()
              )
                return;
              sender.send('voice-input:preview', { requestId, text });
            },
        stop.signal
      );
      return controller.signal.aborted
        ? { ok: false, error: 'Voice recognition cancelled.' }
        : result;
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      sender.removeListener('destroyed', cancel);
      active = undefined;
    }
  };
  ipcMain.handle('voice-input:start', ({ sender }) => start(sender));
  ipcMain.handle('voice-input:start-preview', ({ sender }, requestId: unknown) => {
    if (typeof requestId !== 'string' || !requestId || requestId.length > 100) {
      return { ok: false, error: 'Invalid voice recognition request.' };
    }
    return start(sender, requestId);
  });

  ipcMain.handle('voice-input:cancel', ({ sender }) => {
    if (active?.sender === sender) active.controller.abort();
  });

  ipcMain.handle('voice-input:stop', ({ sender }) => {
    if (active?.sender === sender) active.stop.abort();
  });

  ipcMain.handle('voice-input:is-available', () => {
    return isVoiceRecognitionAvailable();
  });

  ipcMain.handle('voice-input:transcribe', async (_event, input: unknown) => {
    const args = input as {
      audioBase64?: string;
      endpoint?: string;
      model?: string;
      apiKey?: string;
      partial?: boolean;
    };
    if (!args?.audioBase64 || !args?.endpoint) {
      return { ok: false, error: 'Missing audioBase64 or endpoint.' };
    }
    return transcribeAudio(
      args.audioBase64,
      args.endpoint,
      args.model ?? '',
      args.apiKey,
      args.partial === true
    );
  });

  // Settings-only probe of a caller-supplied URL with the user's API key.
  // `voice-input:transcribe` stays open to every window because the composer
  // dictates from thread and quick windows too; the endpoint it sends is
  // validated in transcription.ts, which is the real control there.
  ipcMain.handle('voice-input:test-endpoint', async (event, input: unknown) => {
    assertMainWindowAuthorized(event);
    const args = input as { endpoint?: string; apiKey?: string };
    if (typeof args?.endpoint !== 'string' || !args.endpoint) {
      return { ok: false, error: 'Endpoint is empty.' };
    }
    return testTranscriptionEndpoint(args.endpoint, args.apiKey);
  });
}
