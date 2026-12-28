// getUserMedia can stay pending after a device or permission prompt stalls.
// The browser cannot cancel that request. Release late tracks at this boundary,
// before they can be mistaken for a later recording in the same window.
export function acquireMicrophone(
  request: Promise<MediaStream>,
  signal: AbortSignal
): Promise<MediaStream> {
  return new Promise((resolve, reject) => {
    let finished = false;
    const finish = () => {
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    };
    const cancel = () => {
      finish();
      reject(new DOMException('Microphone request cancelled.', 'AbortError'));
    };
    const timer = setTimeout(() => {
      finish();
      reject(
        new DOMException(
          'Microphone did not start. Check the input device and microphone permission, then try again.',
          'TimeoutError'
        )
      );
    }, 30_000);
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel);
    request.then(
      (stream) => {
        if (finished) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        finish();
        resolve(stream);
      },
      (error) => {
        if (finished) return;
        finish();
        reject(error);
      }
    );
  });
}
