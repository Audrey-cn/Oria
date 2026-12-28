// Stable error value shared by the transcription bridge and its UI clients.
export const EMPTY_TRANSCRIPT = 'Empty transcript returned.';

/** Only explicit loopback hosts use recording-time dictation previews. */
export function isLoopbackTranscriptionEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      !url.username &&
      !url.password &&
      (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]')
    );
  } catch {
    return false;
  }
}
