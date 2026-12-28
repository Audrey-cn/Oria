import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { VoiceSettingsSection } from '../../src/widgets/settings-shell/ui/VoiceSettingsSection';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';
import type { AppSettings } from '../../src/types';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('checks the configured endpoint and reports authentication errors without recording', async () => {
  const testEndpoint = vi.fn(async () => ({ ok: false, error: 'HTTP 401' }));
  vi.stubGlobal('electronAPI', { voiceInput: { testEndpoint } });
  const settings = {
    voiceTranscriptionEndpoint: 'https://example.test/v1',
    voiceTranscriptionApiKey: 'secret',
    voiceTranscriptionModel: 'whisper-1',
    voiceDictationEnabled: false,
    voiceDictationDeviceId: '',
  } as AppSettings;
  render(<VoiceSettingsSection settings={settings} t={i18n.en} onUpdate={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
  expect(await screen.findByRole('status')).toHaveTextContent('HTTP 401');
  expect(testEndpoint).toHaveBeenCalledWith({
    endpoint: 'https://example.test/v1',
    apiKey: 'secret',
  });
});

const voiceSettings = {
  language: 'en',
  voiceTranscriptionEndpoint: 'https://example.test/v1',
  voiceTranscriptionApiKey: '',
  voiceTranscriptionModel: 'private-deployment',
  voiceDictationEnabled: false,
  voiceDictationDeviceId: '',
} as AppSettings;

it('offers only transcription choices from the explicit probe and keeps custom and blank values', async () => {
  const testEndpoint = vi.fn(async () => ({
    ok: true,
    models: ['gpt-4o', 'tts-1', 'unknown', 'whisper-1', 'gpt-4o-mini-transcribe'],
  }));
  vi.stubGlobal('electronAPI', { voiceInput: { testEndpoint } });
  const onUpdate = vi.fn();
  const { rerender } = render(
    <VoiceSettingsSection settings={voiceSettings} t={i18n.en} onUpdate={onUpdate} />
  );
  const selector = screen.getByRole('combobox', { name: 'Model' });
  expect(testEndpoint).not.toHaveBeenCalled();
  expect(screen.getByText(/Test the connection to list/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
  await screen.findByRole('option', { name: 'whisper-1' });
  expect(screen.getByRole('option', { name: 'gpt-4o-mini-transcribe' })).toBeInTheDocument();
  expect(screen.queryByRole('option', { name: /^(gpt-4o|tts-1|unknown)$/ })).toBeNull();
  expect(screen.getByRole('option', { name: 'Saved · private-deployment' })).toBeInTheDocument();
  expect(screen.queryByRole('textbox', { name: 'Custom model ID' })).toBeNull();
  expect(onUpdate).not.toHaveBeenCalled();
  fireEvent.change(selector, { target: { value: 'whisper-1' } });
  expect(onUpdate).toHaveBeenLastCalledWith({ voiceTranscriptionModel: 'whisper-1' });
  rerender(
    <VoiceSettingsSection
      settings={{ ...voiceSettings, voiceTranscriptionModel: 'whisper-1' }}
      t={i18n.en}
      onUpdate={onUpdate}
    />
  );
  expect(selector).toHaveValue('whisper-1');
  expect(screen.queryByRole('textbox', { name: 'Custom model ID' })).toBeNull();
  fireEvent.change(selector, { target: { value: 'custom' } });
  expect(onUpdate).toHaveBeenCalledTimes(1);
  const input = screen.getByRole('textbox', { name: 'Custom model ID' });
  expect(input).toHaveValue('whisper-1');
  fireEvent.change(input, { target: { value: 'local' } });
  expect(onUpdate).toHaveBeenLastCalledWith({ voiceTranscriptionModel: 'local' });
  fireEvent.change(selector, { target: { value: '' } });
  expect(onUpdate).toHaveBeenLastCalledWith({ voiceTranscriptionModel: '' });
  expect(testEndpoint).toHaveBeenCalledTimes(1);
});

it.each(['voiceTranscriptionEndpoint', 'voiceTranscriptionApiKey'] as const)(
  'drops old choices and ignores a pending result after changing %s',
  async (field) => {
    let finish!: (value: { ok: boolean; models: string[] }) => void;
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const testEndpoint = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, models: ['whisper-1'] })
      .mockReturnValueOnce(pending);
    vi.stubGlobal('electronAPI', { voiceInput: { testEndpoint } });
    const onUpdate = vi.fn();
    const { rerender } = render(
      <VoiceSettingsSection settings={voiceSettings} t={i18n.en} onUpdate={onUpdate} />
    );
    const probe = screen.getByRole('button', { name: 'Test connection' });
    fireEvent.click(probe);
    await screen.findByRole('option', { name: 'whisper-1' });
    const changed = { ...voiceSettings, [field]: 'new-value' };
    rerender(<VoiceSettingsSection settings={changed} t={i18n.en} onUpdate={onUpdate} />);
    expect(screen.queryByRole('option', { name: 'whisper-1' })).toBeNull();
    fireEvent.click(probe);
    rerender(<VoiceSettingsSection settings={voiceSettings} t={i18n.en} onUpdate={onUpdate} />);
    await act(async () => {
      finish({ ok: true, models: ['whisper-stale'] });
      await pending;
    });
    expect(screen.queryByRole('option', { name: 'whisper-stale' })).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('option', { name: 'Saved · private-deployment' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Custom model ID' })).toBeNull();
    expect(onUpdate).not.toHaveBeenCalled();
  }
);

it('explains the blank and manual fallback when the endpoint has no recognizable ASR model', async () => {
  const testEndpoint = vi.fn(async () => ({ ok: true, models: ['gpt-4o', 'private-deployment'] }));
  vi.stubGlobal('electronAPI', { voiceInput: { testEndpoint } });
  const settings = { ...voiceSettings, language: 'zh' as const, voiceTranscriptionModel: '' };
  render(<VoiceSettingsSection settings={settings} t={i18n.zh} onUpdate={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: '测试连接' }));
  expect(await screen.findByText(/未发现可识别的转写模型/)).toBeInTheDocument();
  const selector = screen.getByRole('combobox', { name: '模型' });
  expect(selector).toHaveValue('');
  expect(screen.getByRole('option', { name: '不指定模型' })).toBeEnabled();
  fireEvent.change(selector, { target: { value: 'custom' } });
  expect(screen.getByRole('textbox', { name: '自定义模型 ID' })).toHaveValue('');
});

function fakeRecording() {
  const stopTrack = vi.fn();
  const stream = { getTracks: () => [{ stop: stopTrack }] };
  const getUserMedia = vi.fn(async () => stream);
  const enumerateDevices = vi.fn(async () => [
    { kind: 'audioinput', deviceId: '', label: '' },
    { kind: 'audioinput', deviceId: 'usb', label: 'USB mic' },
  ]);
  vi.stubGlobal('navigator', { mediaDevices: { enumerateDevices, getUserMedia } });
  const close = vi.fn(async () => {});
  const start = vi.fn();
  const stop = vi.fn();
  const frame = vi.fn(() => 17);
  const cancelFrame = vi.fn();
  vi.stubGlobal('requestAnimationFrame', frame);
  vi.stubGlobal('cancelAnimationFrame', cancelFrame);
  const revoke = vi.fn();
  const create = vi.fn(() => 'blob:sample');
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    }
  );
  vi.stubGlobal(
    'AudioContext',
    class {
      createMediaStreamSource() {
        return { connect: vi.fn() };
      }
      createAnalyser() {
        return { frequencyBinCount: 1, getByteFrequencyData: vi.fn() };
      }
      close = close;
    }
  );
  const recorders: MockRecorder[] = [];
  class MockRecorder {
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    onerror?: () => void;
    mimeType = 'audio/webm';
    state = 'inactive';
    constructor() {
      recorders.push(this);
    }
    start() {
      start();
      this.state = 'recording';
    }
    stop() {
      stop();
      this.state = 'inactive';
    }
    complete() {
      this.ondataavailable?.({ data: new Blob(['fixture']) });
      this.onstop?.();
    }
  }
  vi.stubGlobal('MediaRecorder', MockRecorder);
  function hold() {
    let grant!: () => void;
    getUserMedia.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          grant = () => resolve(stream);
        })
    );
    return () => grant();
  }
  const onUpdate = vi.fn();
  const element = (voiceDictationDeviceId = '') => (
    <VoiceSettingsSection
      settings={{ ...voiceSettings, voiceDictationDeviceId }}
      t={i18n.en}
      onUpdate={onUpdate}
    />
  );
  return {
    getUserMedia,
    hold,
    stopTrack,
    close,
    start,
    stop,
    frame,
    cancelFrame,
    create,
    revoke,
    recorders,
    onUpdate,
    element,
  };
}

it.each(['unmount', 'change device', 'cancel'])(
  'disposes a late microphone grant after %s',
  async (action) => {
    const mic = fakeRecording();
    const grant = mic.hold();
    const view = render(mic.element());
    await screen.findByRole('option', { name: 'USB mic' });
    const start = screen.getByRole('button', { name: i18n.en.voiceMicTestStart });
    fireEvent.click(start);
    fireEvent.click(start);
    expect(mic.getUserMedia).toHaveBeenCalledOnce();
    if (action === 'unmount') view.unmount();
    else if (action === 'change device') view.rerender(mic.element('usb'));
    else fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await act(async () => grant());
    expect(mic.stopTrack).toHaveBeenCalledOnce();
    expect(mic.start).not.toHaveBeenCalled();
    expect(mic.frame).not.toHaveBeenCalled();
  }
);

it('releases the sample and its meter on stop, retest, device change and unmount', async () => {
  const mic = fakeRecording();
  const view = render(mic.element());
  await screen.findByRole('option', { name: 'USB mic' });
  const selector = screen.getByRole('combobox', { name: i18n.en.voiceMicrophone });
  expect(
    within(selector)
      .getAllByRole('option')
      .map((option) => (option as HTMLOptionElement).value)
  ).toEqual(['', 'usb']);
  expect(mic.onUpdate).not.toHaveBeenCalled();
  const record = () =>
    act(async () =>
      fireEvent.click(screen.getByRole('button', { name: i18n.en.voiceMicTestStart }))
    );
  await record();
  expect(mic.getUserMedia).toHaveBeenCalledWith({ audio: true });
  fireEvent.click(screen.getByRole('button', { name: i18n.en.voiceMicTestStop }));
  expect(mic.stopTrack).toHaveBeenCalledOnce();
  expect(mic.cancelFrame).toHaveBeenCalledWith(17);
  expect(mic.close).toHaveBeenCalledOnce();
  act(() => mic.recorders[0].complete());
  expect(mic.create).toHaveBeenCalledOnce();
  await record();
  expect(mic.revoke).toHaveBeenCalledWith('blob:sample');
  const stale = mic.recorders[1].onstop;
  view.rerender(mic.element('usb'));
  act(() => stale?.());
  expect(mic.create).toHaveBeenCalledOnce();
  expect(mic.stopTrack).toHaveBeenCalledTimes(2);
  await record();
  expect(mic.getUserMedia).toHaveBeenLastCalledWith({ audio: { deviceId: { exact: 'usb' } } });
  view.unmount();
  expect(mic.close).toHaveBeenCalledTimes(3);
  expect(mic.stopTrack).toHaveBeenCalledTimes(3);
  expect(mic.stop).toHaveBeenCalledTimes(3);
});

it('keeps a missing microphone preference until an explicit switch to system default', async () => {
  const mic = fakeRecording();
  const view = render(mic.element('mic-0'));
  await screen.findByRole('option', { name: 'USB mic' });
  expect(screen.getByRole('option', { name: 'Saved microphone unavailable' })).toHaveValue('mic-0');
  expect(screen.getByRole('button', { name: i18n.en.voiceMicTestStart })).toBeDisabled();
  expect(mic.onUpdate).not.toHaveBeenCalled();
  expect(mic.getUserMedia).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('combobox', { name: i18n.en.voiceMicrophone }), {
    target: { value: '' },
  });
  expect(mic.onUpdate).toHaveBeenCalledWith({ voiceDictationDeviceId: '' });
  view.rerender(mic.element());
  expect(screen.getByRole('button', { name: i18n.en.voiceMicTestStart })).toBeEnabled();
});

it('does not let a cancelled request stop a newer capture and releases a finished URL on exit', async () => {
  const mic = fakeRecording();
  const grant = mic.hold();
  const view = render(mic.element());
  await screen.findByRole('option', { name: 'USB mic' });
  fireEvent.click(screen.getByRole('button', { name: i18n.en.voiceMicTestStart }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: i18n.en.voiceMicTestStart }))
  );
  await act(async () => grant());
  expect(mic.start).toHaveBeenCalledOnce();
  expect(mic.stop).not.toHaveBeenCalled();
  expect(mic.stopTrack).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: i18n.en.voiceMicTestStop }));
  act(() => mic.recorders[0].complete());
  view.unmount();
  expect(mic.revoke).toHaveBeenCalledExactlyOnceWith('blob:sample');
});

it('releases streams after a failed recorder start or async recorder error and allows retry', async () => {
  const mic = fakeRecording();
  mic.start.mockImplementationOnce(() => {
    throw new Error('Test recorder unavailable');
  });
  render(mic.element());
  await screen.findByRole('option', { name: 'USB mic' });
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: i18n.en.voiceMicTestStart }))
  );
  expect(screen.getByText('Test recorder unavailable')).toBeTruthy();
  expect(mic.close).toHaveBeenCalledOnce();
  expect(mic.stopTrack).toHaveBeenCalledOnce();
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: i18n.en.voiceMicTestStart }))
  );
  act(() => mic.recorders[1].onerror?.());
  expect(mic.close).toHaveBeenCalledTimes(2);
  expect(mic.stopTrack).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('button', { name: i18n.en.voiceMicTestStart })).toBeEnabled();
});

it('restores the microphone test after device startup stalls and releases the late grant', async () => {
  const mic = fakeRecording();
  const grant = mic.hold();
  render(mic.element());
  await screen.findByRole('option', { name: 'USB mic' });
  vi.useFakeTimers();
  try {
    const start = () => screen.getByRole('button', { name: i18n.en.voiceMicTestStart });
    fireEvent.click(start());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(screen.getByText(/Microphone did not start/)).toBeVisible();
    expect(start()).toBeEnabled();
    await act(async () => grant());
    expect(mic.stopTrack).toHaveBeenCalledOnce();
    expect(mic.start).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(start());
    });
    expect(mic.start).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it('offers a retry without playback or upload when the recorder stops with zero bytes', async () => {
  const mic = fakeRecording();
  const { container } = render(mic.element());
  const start = screen.getByRole('button', { name: i18n.en.voiceMicTestStart });
  fireEvent.click(start);
  fireEvent.click(await screen.findByRole('button', { name: i18n.en.voiceMicTestStop }));
  act(() => {
    mic.recorders[0].ondataavailable?.({ data: new Blob([]) });
    mic.recorders[0].onstop?.();
  });
  expect(screen.getByRole('alert')).toHaveTextContent('No audio was recorded');
  expect(container.querySelector('audio, [data-voice-test-transcribe]')).toBeNull();
  expect(mic.create).not.toHaveBeenCalled();
  expect(mic.stopTrack).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: i18n.en.voiceMicTestStart }));
  await screen.findByRole('button', { name: i18n.en.voiceMicTestStop });
  expect(screen.queryByRole('alert')).toBeNull();
});

it('explains an empty transcript in Chinese and lets users retry the sample', async () => {
  const mic = fakeRecording();
  const transcribe = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, error: 'Empty transcript returned.' })
    .mockResolvedValueOnce({ ok: false, error: 'HTTP 503' })
    .mockResolvedValueOnce({ ok: true, transcript: '你好' });
  vi.stubGlobal('electronAPI', { voiceInput: { transcribe } });
  render(
    <VoiceSettingsSection
      settings={{ ...voiceSettings, language: 'zh' }}
      t={i18n.zh}
      onUpdate={vi.fn()}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: i18n.zh.voiceMicTestStart }));
  fireEvent.click(await screen.findByRole('button', { name: i18n.zh.voiceMicTestStop }));
  act(() => mic.recorders[0].complete());
  const retry = () =>
    fireEvent.click(screen.getByRole('button', { name: i18n.zh.voiceMicTestTranscribe }));
  retry();
  expect(await screen.findByRole('alert')).toHaveTextContent('未识别出文字');
  retry();
  expect(await screen.findByRole('alert')).toHaveTextContent('HTTP 503');
  retry();
  await screen.findByText('你好');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(mic.getUserMedia).toHaveBeenCalledOnce();
});
