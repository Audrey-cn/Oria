import { EMPTY_TRANSCRIPT } from '../../../electron/shared/voiceTranscriptionEndpoint';

export const NO_AUDIO_CAPTURED = 'No audio captured.';

export function describeEmptyRecording(zh: boolean): string {
  return zh
    ? '未录到音频。请检查麦克风，开始录音后说一句话再停止。'
    : 'No audio was recorded. Check your microphone and speak before stopping.';
}

export function describeTranscriptionFailure(
  error: string | undefined,
  zh: boolean,
  fallback: string
): string {
  if (error !== EMPTY_TRANSCRIPT) return fallback;
  return zh
    ? '未识别出文字。请靠近麦克风说一句话，再试一次。'
    : 'No speech was recognized. Speak closer to the microphone and try again.';
}
