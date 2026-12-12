// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import {
  DICTATION_COPY,
  resolveDictationStatus,
} from '../../src/widgets/composer/model/dictationCopy';
import { InputToolbar, type InputToolbarProps } from '../../src/widgets/composer/ui/InputToolbar';

function toolbarMarkup(overrides: Partial<InputToolbarProps> = {}) {
  const props = {
    language: 'en',
    modelProvider: 'ollama',
    modelName: 'qwen2.5',
    runMode: 'standard' as const,
    isControlsCompact: false,
    isControlsTight: false,
    isControlsIconOnly: false,
    isResponding: false,
    isLocalComposerCommand: false,
    canSend: true,
    voiceStatus: '',
    isVoiceListening: false,
    textareaRef: { current: null },
    onOpenSettings: vi.fn(),
    onOpenFileExplorer: vi.fn(),
    onStop: vi.fn(),
    onToggleVoiceInput: vi.fn(),
    onSelectFiles: vi.fn(),
    goalLabel: 'Goal',
    setGoalLabel: 'Set goal',
    editGoalLabel: 'Edit goal',
    pauseGoalLabel: 'Pause goal',
    resumeGoalLabel: 'Resume goal',
    completeGoalLabel: 'Complete goal',
    clearGoalLabel: 'Clear goal',
    attachLabel: 'Add content',
    attachButtonLabel: 'Add files and more',
    uploadFilesLabel: 'Upload files',
    attachFolderLabel: 'Add folder or context',
    attachmentHintLabel: 'Files will be used as context',
    voiceLabel: 'Dictate',
    voiceTooltip: 'Click to dictate',
    voiceListeningLabel: 'Stop dictation',
    sendLabel: 'Send',
    sendHintLabel: 'Enter to send',
    queueLabel: 'Queue',
    queueHintLabel: 'Queue · Enter',
    steerLabel: 'Steer',
    steerHintLabel: 'Steer · Enter',
    runningHintLabel: 'Enter queues',
    runningHintId: 'running-hint',
    stopLabel: 'Stop',
    onInputChange: vi.fn(),
    sessionId: 'dictation-test-session',
    ...overrides,
  } as unknown as InputToolbarProps;

  return renderToStaticMarkup(<InputToolbar {...props} />);
}

function voiceButton(html: string): { ariaLabel: string; title: string; listening: string } {
  const tag = html.match(/<button[^>]*data-composer-action="voice"[^>]*>/);
  expect(tag).not.toBeNull();
  const element = tag![0];
  return {
    ariaLabel: element.match(/aria-label="([^"]*)"/)?.[1] ?? '',
    title: element.match(/title="([^"]*)"/)?.[1] ?? '',
    listening: element.match(/data-voice-listening="([^"]*)"/)?.[1] ?? '',
  };
}

describe('composer.dictation R1 copy (C2-2)', () => {
  it('transcribes the bound Codex dictation keys verbatim (zh)', () => {
    expect(DICTATION_COPY.zh).toEqual({
      aria: '听写',
      tooltip: '点击开始听写',
      cancel: '停止听写',
      unsupported: '此设备不支持听写',
      startError: '无法开始听写',
      transcribeError: '无法转录音频',
      transcribing: '正在转写',
      endpointRequired: '配置转写端点后可用听写',
      permissionDenied: '允许访问麦克风以使用听写',
    });
  });

  it('transcribes the bound Codex dictation keys verbatim (en)', () => {
    expect(DICTATION_COPY.en).toEqual({
      aria: 'Dictate',
      tooltip: 'Click to dictate',
      cancel: 'Stop dictation',
      unsupported: 'Dictation is not available on this device',
      startError: 'Unable to start dictation',
      transcribeError: 'Unable to transcribe audio',
      transcribing: 'Transcribing',
      endpointRequired: 'Configure a transcription endpoint to enable dictation',
      permissionDenied: 'Allow microphone access to use dictation',
    });
  });

  it.each([
    ['not-allowed', DICTATION_COPY.en.permissionDenied],
    ['service-not-allowed', DICTATION_COPY.en.permissionDenied],
    ['no-speech', DICTATION_COPY.en.transcribeError],
    ['audio-capture', DICTATION_COPY.en.transcribeError],
    [undefined, DICTATION_COPY.en.transcribeError],
  ])('maps Web Speech error %s onto dictation status copy', (code, expected) => {
    expect(resolveDictationStatus(code, DICTATION_COPY.en)).toBe(expected);
  });

  it('shows the Codex idle aria + click-to-dictate tooltip (en)', () => {
    const button = voiceButton(toolbarMarkup());
    expect(button.ariaLabel).toBe('Dictate'); // dictation.aria
    expect(button.title).toBe('Click to dictate'); // dictation.tooltip
    expect(button.listening).toBe('false');
  });

  it('falls back to the aria label when no idle tooltip is provided', () => {
    const button = voiceButton(toolbarMarkup({ voiceTooltip: undefined }));
    expect(button.title).toBe('Dictate');
  });

  it('swaps the button to the Codex cancel label while dictating (en)', () => {
    const button = voiceButton(toolbarMarkup({ isVoiceListening: true }));
    expect(button.ariaLabel).toBe('Stop dictation'); // dictation.cancel.aria
    expect(button.title).toBe('Stop dictation'); // dictation.cancel.tooltip
    expect(button.listening).toBe('true');
  });

  it('lets an active status override the tooltip', () => {
    const button = voiceButton(toolbarMarkup({ voiceStatus: DICTATION_COPY.en.startError }));
    expect(button.title).toBe('Unable to start dictation');
  });

  it('mirrors the same dictation label pair (zh)', () => {
    const button = voiceButton(
      toolbarMarkup({
        voiceLabel: DICTATION_COPY.zh.aria,
        voiceTooltip: DICTATION_COPY.zh.tooltip,
        voiceListeningLabel: DICTATION_COPY.zh.cancel,
      })
    );
    expect(button.ariaLabel).toBe('听写');
    expect(button.title).toBe('点击开始听写');
    const listening = voiceButton(
      toolbarMarkup({
        isVoiceListening: true,
        voiceLabel: DICTATION_COPY.zh.aria,
        voiceTooltip: DICTATION_COPY.zh.tooltip,
        voiceListeningLabel: DICTATION_COPY.zh.cancel,
      })
    );
    expect(listening.ariaLabel).toBe('停止听写');
  });
});
