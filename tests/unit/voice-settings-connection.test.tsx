import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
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
