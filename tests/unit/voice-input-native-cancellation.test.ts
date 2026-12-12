import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { registerVoiceInputIpc } from '../../electron/modules/voice-input/ipc';

const { handlers, recognize } = vi.hoisted(() => ({
  handlers: new Map<string, (event: { sender: EventEmitter }, requestId?: string) => unknown>(),
  recognize:
    vi.fn<
      (
        signal: AbortSignal,
        onPreview?: (text: string) => void,
        stopSignal?: AbortSignal
      ) => Promise<{ ok: boolean; transcript?: string }>
    >(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: { sender: EventEmitter }) => unknown) =>
      handlers.set(channel, handler),
  },
}));

vi.mock('../../electron/modules/voice-input/service', () => ({
  isVoiceRecognitionAvailable: () => true,
  startVoiceRecognition: recognize,
}));

describe('native voice IPC ownership', () => {
  beforeEach(() => {
    handlers.clear();
    recognize.mockReset();
    registerVoiceInputIpc();
  });

  it('only allows the owner to stop and preserves the final transcript', async () => {
    const sender = new EventEmitter();
    const start = handlers.get('voice-input:start')!;
    let finish!: () => void;
    recognize.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ ok: true, transcript: 'finalized speech' });
        })
    );
    const result = start({ sender });
    try {
      const stop = handlers.get('voice-input:stop');
      expect(stop).toBeTypeOf('function');
      const [cancelSignal, , stopSignal] = recognize.mock.calls[0];
      stop!({ sender: new EventEmitter() });
      expect(stopSignal?.aborted).toBe(false);
      stop!({ sender });
      expect(stopSignal?.aborted).toBe(true);
      expect(cancelSignal.aborted).toBe(false);
      await expect(start({ sender })).resolves.toMatchObject({ ok: false });
      finish();
      await expect(result).resolves.toEqual({ ok: true, transcript: 'finalized speech' });
      expect(sender.listenerCount('destroyed')).toBe(0);
    } finally {
      finish();
      await result;
    }
  });

  it('only allows the recording window to cancel and discards the cancelled transcript', async () => {
    const sender = new EventEmitter();
    let finish!: () => void;
    recognize.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ ok: true, transcript: 'late' });
        })
    );
    const result = handlers.get('voice-input:start')!({ sender });
    const duplicate = handlers.get('voice-input:start')!({ sender: new EventEmitter() });
    expect(handlers.has('voice-input:cancel')).toBe(true);
    await expect(duplicate).resolves.toMatchObject({ ok: false });
    expect(recognize).toHaveBeenCalledTimes(1);
    const cancel = handlers.get('voice-input:cancel')!;
    const signal = recognize.mock.calls[0][0];
    const aborted = vi.fn();
    signal.addEventListener('abort', aborted);
    cancel({ sender: new EventEmitter() });
    expect(aborted).not.toHaveBeenCalled();
    cancel({ sender });
    expect(aborted).toHaveBeenCalledOnce();
    finish();
    await expect(result).resolves.toMatchObject({ ok: false });
    expect(sender.listenerCount('destroyed')).toBe(0);
  });

  it('delivers previews only to the active stream and ignores late recognition events', async () => {
    const sender = Object.assign(new EventEmitter(), { send: vi.fn(), isDestroyed: () => false });
    const other = Object.assign(new EventEmitter(), { send: vi.fn(), isDestroyed: () => false });
    let finish!: () => void;
    recognize.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ ok: true, transcript: 'Final result' });
        })
    );
    const start = handlers.get('voice-input:start-preview')!;
    expect(start).toBeTypeOf('function');
    const first = start({ sender }, 'recording-1');
    await expect(start({ sender: other }, 'recording-2')).resolves.toMatchObject({ ok: false });
    const preview = recognize.mock.calls[0][1]!;
    preview('Preview');
    expect(sender.send).toHaveBeenCalledExactlyOnceWith('voice-input:preview', {
      requestId: 'recording-1',
      text: 'Preview',
    });
    expect(other.send).not.toHaveBeenCalled();
    handlers.get('voice-input:cancel')!({ sender });
    preview('Late preview');
    finish();
    await expect(first).resolves.toMatchObject({ ok: false });
    expect(sender.send).toHaveBeenCalledTimes(1);
  });

  it('cancels on window destruction and releases recording ownership', async () => {
    const sender = new EventEmitter();
    recognize.mockImplementationOnce(
      (signal) =>
        new Promise((resolve) =>
          signal.addEventListener('abort', () => resolve({ ok: false }), { once: true })
        )
    );
    const start = handlers.get('voice-input:start')!;
    const first = start({ sender });
    expect(recognize.mock.calls[0][0]).toBeInstanceOf(AbortSignal);
    sender.emit('destroyed');
    await expect(first).resolves.toMatchObject({ ok: false });
    recognize.mockResolvedValueOnce({ ok: true, transcript: 'next session' });
    await expect(start({ sender: new EventEmitter() })).resolves.toMatchObject({
      ok: true,
      transcript: 'next session',
    });
  });
});
