interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0?: {
    transcript?: string;
  };
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

export interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

type SpeechRecognitionBridge = Window & {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
};

export function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | undefined {
  const bridge = window as SpeechRecognitionBridge;
  return bridge.SpeechRecognition ?? bridge.webkitSpeechRecognition;
}

export function abortBrowserDictation(recognition: SpeechRecognitionLike): void {
  recognition.onresult = null;
  recognition.onerror = null;
  recognition.onend = null;
  try {
    recognition.abort();
  } catch {
    // The browser may already have closed the recognizer after a failed stop.
  }
}

export function readFinalSpeechTranscript(
  event: SpeechRecognitionEventLike,
  consumed?: Set<number>
): string {
  const parts: string[] = [];
  for (let index = event.resultIndex; index < event.results.length; index += 1) {
    const result = event.results[index];
    // Final entries in the browser's cumulative result list are immutable. Replayed
    // indices are duplicates, but identical words at a new index are genuine speech.
    if (result?.isFinal && result[0]?.transcript && !consumed?.has(index)) {
      consumed?.add(index);
      parts.push(result[0].transcript);
    }
  }
  return parts.join(' ').trim();
}
