export const OPEN_VOICE_DICTATION_SETTINGS = 'oria:open-voice-dictation-settings';

export function openVoiceDictationSettings() {
  window.dispatchEvent(new Event(OPEN_VOICE_DICTATION_SETTINGS));
}
