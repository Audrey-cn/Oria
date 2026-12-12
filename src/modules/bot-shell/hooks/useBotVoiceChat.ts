import { formatBotUserError } from '../model/botErrorFormatting';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { botStrings } from '../model/strings';
import type { BotLanguage } from '../model/types';
import { useAppStore } from '../../../stores/useAppStore';
import { openVoiceDictationSettings } from '../../../shared/lib/voiceDictationSettings';
import {
  abortBrowserDictation,
  createEndpointDictation,
  getSpeechRecognitionConstructor,
  readFinalSpeechTranscript,
  type EndpointDictationController,
  type SpeechRecognitionLike,
} from '../../../widgets/composer';

type VoiceApi = NonNullable<ElectronAPI['voiceInput']>;
interface VoiceCapture {
  api?: VoiceApi;
  recognition?: SpeechRecognitionLike;
  started: boolean;
  stopping: boolean;
  unsubscribe?: () => void;
  endpoint?: EndpointDictationController;
}

/** A capture owns its preview subscription and may deliver only one final transcript. */
export function useBotVoiceChat({
  language,
  conversationId,
  enabled,
  disabledReason,
  onTranscript,
}: {
  language: BotLanguage;
  conversationId?: string;
  enabled: boolean;
  disabledReason?: string;
  onTranscript: (text: string, handsFree: boolean) => Promise<void>;
}) {
  const t = botStrings(language);
  const settings = useAppStore((state) => state.settings);
  const settingEnabled = settings.voiceDictationEnabled === true;
  const dictationEnabled = enabled && settingEnabled;
  const capture = useRef<VoiceCapture | null>(null);
  const [listening, setListening] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');

  const release = useCallback(() => {
    const current = capture.current;
    capture.current = null;
    current?.unsubscribe?.();
    if (current) current.unsubscribe = undefined;
    if (current?.endpoint) {
      current.endpoint.dispose();
    } else if (current?.recognition) {
      abortBrowserDictation(current.recognition);
    } else if (current?.started) {
      // A cancelled capture may still resolve; identity checks below discard that result.
      void current.api?.cancel?.().catch(() => {});
    }
  }, []);

  const cancel = useCallback(() => {
    release();
    setListening(false);
    setFinishing(false);
    setPreview('');
  }, [release]);

  useLayoutEffect(() => {
    cancel();
    setError('');
    return release;
  }, [conversationId, cancel, release]);
  useLayoutEffect(() => {
    if (!dictationEnabled) cancel();
  }, [dictationEnabled, cancel]);
  useLayoutEffect(
    () => cancel(),
    [
      settings.voiceTranscriptionEndpoint,
      settings.voiceTranscriptionModel,
      settings.voiceTranscriptionApiKey,
      settings.voiceDictationDeviceId,
      cancel,
    ]
  );

  function reportVoiceError(cause: unknown) {
    const detail = formatBotUserError(cause, language);
    setError(detail ? `${t.voiceFailed}: ${detail}` : t.voiceFailed);
  }

  async function startEndpoint(handsFree: boolean) {
    const session: VoiceCapture = { started: false, stopping: false };
    capture.current = session;
    setListening(true);
    setPreview('');
    const fail = (detail: unknown) => {
      if (capture.current !== session) return;
      cancel();
      reportVoiceError(detail);
    };
    const endpoint = createEndpointDictation({
      endpoint: settings.voiceTranscriptionEndpoint,
      model: settings.voiceTranscriptionModel,
      apiKey: settings.voiceTranscriptionApiKey || undefined,
      deviceId: settings.voiceDictationDeviceId || undefined,
      handsFree,
      onStatus: (status) => {
        if (capture.current !== session) return;
        if (status.kind === 'partial') setPreview(status.text);
        else setPreview('');
        if (status.kind === 'recording') setListening(true);
        if (status.kind === 'transcribing') {
          session.stopping = true;
          setListening(false);
          setFinishing(true);
        }
        if (status.kind === 'permissionDenied')
          fail(language === 'zh' ? '麦克风权限被拒绝。' : 'Microphone permission denied.');
        if (status.kind === 'startError' || status.kind === 'transcribeError') fail(status.detail);
      },
      onTranscript: (transcript) => {
        if (capture.current !== session) return;
        release();
        setListening(false);
        setFinishing(false);
        setPreview('');
        const text = transcript.trim();
        if (text) void onTranscript(text, handsFree).catch(reportVoiceError);
      },
    });
    session.endpoint = endpoint;
    try {
      await endpoint.toggle();
      session.started = true;
      // The shared controller ignores stop while permission is pending. Honor that
      // second click as soon as the recorder has actually started.
      if (capture.current === session && session.stopping) await endpoint.toggle();
    } catch (reason) {
      fail(reason);
    }
  }

  function startBrowser(handsFree: boolean) {
    const Recognition = getSpeechRecognitionConstructor();
    if (!Recognition) {
      setError(t.voiceUnavailable);
      return;
    }
    let recognition: SpeechRecognitionLike;
    try {
      recognition = new Recognition();
    } catch (reason) {
      reportVoiceError(reason);
      return;
    }
    const consumed = new Set<number>();
    const session: VoiceCapture = { recognition, started: true, stopping: false };
    let transcript = '';
    capture.current = session;
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.lang = language === 'zh' ? 'zh-CN' : 'en-US';
    recognition.onresult = (event) => {
      if (capture.current !== session) return;
      const text = readFinalSpeechTranscript(event, consumed);
      if (text) transcript = transcript ? `${transcript} ${text}` : text;
    };
    recognition.onerror = ({ error }) => {
      if (capture.current !== session) return;
      cancel();
      reportVoiceError(error);
    };
    recognition.onend = () => {
      if (capture.current !== session) return;
      capture.current = null;
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      setListening(false);
      setFinishing(false);
      if (transcript) void onTranscript(transcript, handsFree).catch(reportVoiceError);
    };
    try {
      recognition.start();
      setListening(true);
    } catch (reason) {
      cancel();
      reportVoiceError(reason);
    }
  }

  async function toggle({ handsFree = false } = {}) {
    const current = capture.current;
    if (current) {
      if (current.stopping) return;
      current.stopping = true;
      setListening(false);
      setFinishing(true);
      try {
        if (current.endpoint) {
          if (current.started) await current.endpoint.toggle();
        } else if (current.recognition) {
          current.recognition.stop();
        } else if (current.started) {
          await current.api?.stop?.();
        }
      } catch (reason) {
        if (capture.current === current) {
          cancel();
          reportVoiceError(reason);
        }
      }
      return;
    }
    if (!settingEnabled) {
      setError('');
      openVoiceDictationSettings();
      return;
    }
    if (!dictationEnabled) {
      setError(disabledReason ?? t.voiceUnavailable);
      return;
    }
    const api = window.electronAPI?.voiceInput;
    setError('');
    if (settings.voiceTranscriptionEndpoint) {
      if (api?.transcribe) await startEndpoint(handsFree);
      else setError(t.voiceUnavailable);
      return;
    }
    if (!api?.startWithPreview && !api?.start) {
      startBrowser(handsFree);
      return;
    }
    const session: VoiceCapture = { api, started: false, stopping: false };
    capture.current = session;
    setListening(true);
    setPreview('');
    try {
      const available = api.isAvailable ? await api.isAvailable() : true;
      if (capture.current !== session) return;
      if (!available) {
        capture.current = null;
        setListening(false);
        setFinishing(false);
        if (!session.stopping) startBrowser(handsFree);
        return;
      }
      const requestId = crypto.randomUUID();
      if (api.startWithPreview) {
        session.unsubscribe = api.onPreview?.((update) => {
          if (capture.current === session && update.requestId === requestId) {
            setPreview(update.text);
          }
        });
      }
      session.started = true;
      const recognition = api.startWithPreview ? api.startWithPreview(requestId) : api.start();
      // A stop requested during the availability check must reach the new capture.
      if (session.stopping) {
        void api.stop?.().catch((reason: unknown) => {
          if (capture.current === session) {
            cancel();
            reportVoiceError(reason);
          }
        });
      }
      const result = await recognition;
      if (capture.current !== session) return;
      capture.current = null;
      session.unsubscribe?.();
      session.unsubscribe = undefined;
      setListening(false);
      setFinishing(false);
      setPreview('');
      if (!result.ok) {
        reportVoiceError(result.error);
        return;
      }
      const transcript = result.transcript?.trim();
      if (transcript) await onTranscript(transcript, handsFree).catch(reportVoiceError);
    } catch (reason) {
      if (capture.current === session) {
        reportVoiceError(reason);
      }
    } finally {
      session.unsubscribe?.();
      if (capture.current === session) {
        capture.current = null;
        setListening(false);
        setFinishing(false);
        setPreview('');
      }
    }
  }

  return { listening, finishing, preview, error, toggle, cancel };
}

/** Match Workbench transcript spacing while keeping dictated text editable. */
export function appendBotVoiceTranscript(current: string, transcript: string): string {
  const text = transcript.replace(/\s+/g, ' ').trim();
  if (!text) return current;
  const draft = current.trimEnd();
  return `${draft}${draft ? (/[。！？.!?]$/.test(draft) ? ' ' : '\n') : ''}${text}`;
}
