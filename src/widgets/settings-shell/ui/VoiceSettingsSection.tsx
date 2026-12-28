import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { classifyDiscoveredModel } from '../../../shared/lib/modelDiscoveryFilter';
import {
  Button,
  SettingsCard,
  SettingsField,
  SettingsRowStack,
  SettingsSection,
  Select,
  Toggle,
} from '../../../shared/ui';
import type { AppSettings } from '../../../types';
import { acquireMicrophone } from '../../../shared/lib/acquireMicrophone';
import {
  describeEmptyRecording,
  describeTranscriptionFailure,
} from '../../../shared/lib/voiceFeedback';
import { bytesToBase64 } from '../../../shared/utils/bytesToBase64';

interface MicCapture {
  acquisition: AbortController;
  stream?: MediaStream;
  context?: AudioContext;
  frame?: number;
  recorder?: MediaRecorder;
  stopping?: boolean;
  sample?: Blob;
  url?: string;
}

function releaseMicInput(attempt: MicCapture) {
  attempt.acquisition.abort();
  if (attempt.frame !== undefined) cancelAnimationFrame(attempt.frame);
  attempt.frame = undefined;
  attempt.stream?.getTracks().forEach((track) => track.stop());
  attempt.stream = undefined;
  if (attempt.context) void Promise.resolve(attempt.context.close()).catch(() => undefined);
  attempt.context = undefined;
}

// 镜像自 Codex v26.818.41509 voice 页听写组（settings.general.dictation* R1 标签）。
// 真实绑定：听写开关/麦克风 → AppSettings 持久化；转写端点（含 Bearer 密钥）→
// OpenAI 兼容 /v1/audio/transcriptions 上行（Groq / OpenAI / 本地兼容服务），2026-09-10
// 起已接入 composer 听写主流程（endpointDictation 工厂）；测试连接 GET /v1/models。
// 无端点时听写走平台原生识别（voiceInput.start IPC，Windows 和 macOS）。

export function VoiceSettingsSection({
  settings,
  t,
  onUpdate,
}: {
  settings: AppSettings;
  t: Record<string, string>;
  onUpdate: (updates: Partial<AppSettings>) => void;
}) {
  const [devices, setDevices] = useState<MediaDeviceInfo[] | null>(null);
  const [endpointStatus, setEndpointStatus] = useState<'idle' | 'testing' | 'ok' | 'fail'>('idle');
  const [endpointError, setEndpointError] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [editingCustom, setEditingCustom] = useState(false);
  const endpointAttempt = useRef(0);

  useEffect(() => {
    endpointAttempt.current += 1;
    setEndpointStatus('idle');
    setEndpointError('');
    setModels([]);
    setEditingCustom(false);
  }, [settings.voiceTranscriptionEndpoint, settings.voiceTranscriptionApiKey]);

  const zh = settings.language === 'zh';
  const deviceId = settings.voiceDictationDeviceId;
  const enumeration = useRef<symbol | null>(null);
  const enumerate = useCallback(() => {
    const attempt = Symbol();
    enumeration.current = attempt;
    if (!navigator.mediaDevices?.enumerateDevices) {
      setDevices([]);
      return;
    }
    void navigator.mediaDevices
      .enumerateDevices()
      .then((list) => {
        if (attempt === enumeration.current)
          setDevices(list.filter((device) => device.kind === 'audioinput'));
      })
      .catch(() => {
        if (attempt === enumeration.current) setDevices([]);
      });
  }, []);

  useEffect(() => {
    enumerate();
    const media = navigator.mediaDevices;
    media?.addEventListener?.('devicechange', enumerate);
    return () => {
      enumeration.current = null;
      media?.removeEventListener?.('devicechange', enumerate);
    };
  }, [enumerate]);

  // Every attempt owns its stream and sample. A grant can arrive long after
  // cancellation, a device change or leaving this page.
  const capture = useRef<MicCapture | null>(null);
  const [testState, setTestState] = useState<
    'idle' | 'starting' | 'recording' | 'stopping' | 'recorded' | 'transcribing'
  >('idle');
  const [testLevel, setTestLevel] = useState(0);
  const [testError, setTestError] = useState('');
  const [testUrl, setTestUrl] = useState('');
  const [transcript, setTranscript] = useState('');
  const transcribeAttempt = useRef(0);

  const disposeTest = useCallback(() => {
    const current = capture.current;
    capture.current = null;
    if (!current) return;
    if (current.recorder) {
      const recorder = current.recorder;
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      if (!current.stopping && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          /* The stream still needs releasing. */
        }
      }
    }
    releaseMicInput(current);
    if (current.url) URL.revokeObjectURL(current.url);
  }, []);

  const resetTest = useCallback(() => {
    disposeTest();
    setTestLevel(0);
    setTestUrl('');
    setTestError('');
    setTranscript('');
    setTestState('idle');
  }, [disposeTest]);

  useLayoutEffect(() => {
    resetTest();
    return disposeTest;
  }, [deviceId, resetTest, disposeTest]);

  useLayoutEffect(() => {
    transcribeAttempt.current++;
    setTranscript('');
    setTestState((state) => (state === 'transcribing' ? 'recorded' : state));
  }, [
    settings.voiceTranscriptionEndpoint,
    settings.voiceTranscriptionModel,
    settings.voiceTranscriptionApiKey,
  ]);

  const failTest = (error: unknown) => {
    resetTest();
    setTestError(
      error instanceof DOMException && error.name === 'NotAllowedError'
        ? (t.voiceMicTestDenied ?? 'Microphone access was denied.')
        : error instanceof Error
          ? error.message
          : String(error)
    );
  };

  const stopTest = () => {
    const current = capture.current;
    if (!current?.recorder || current.stopping) return;
    current.stopping = true;
    setTestState('stopping');
    try {
      current.recorder.stop();
      releaseMicInput(current);
      setTestLevel(0);
    } catch (error) {
      failTest(error);
    }
  };

  const startTest = async () => {
    if (capture.current && !capture.current.sample) return;
    resetTest();
    const attempt: MicCapture = { acquisition: new AbortController() };
    capture.current = attempt;
    setTestState('starting');
    try {
      attempt.stream = await acquireMicrophone(
        navigator.mediaDevices.getUserMedia({
          audio: deviceId ? { deviceId: { exact: deviceId } } : true,
        }),
        attempt.acquisition.signal
      );
      if (capture.current !== attempt) {
        releaseMicInput(attempt);
        return;
      }
      enumerate();
      const context = new AudioContext();
      attempt.context = context;
      const source = context.createMediaStreamSource(attempt.stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const buffer = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        if (capture.current !== attempt || !attempt.context) return;
        analyser.getByteFrequencyData(buffer);
        const avg = buffer.reduce((sum, value) => sum + value, 0) / buffer.length;
        setTestLevel(Math.min(100, Math.round((avg / 128) * 100)));
        attempt.frame = requestAnimationFrame(tick);
      };
      tick();
      const recorder = new MediaRecorder(attempt.stream);
      attempt.recorder = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (capture.current === attempt && event.data.size > 0) chunks.push(event.data);
      };
      recorder.onerror = () => {
        if (capture.current === attempt)
          failTest(
            zh
              ? '录音失败，请检查麦克风后重试。'
              : 'Recording failed. Check the microphone and try again.'
          );
      };
      recorder.onstop = () => {
        if (capture.current !== attempt || attempt.sample) return;
        releaseMicInput(attempt);
        attempt.recorder = undefined;
        setTestLevel(0);
        try {
          if (chunks.length === 0) {
            failTest(describeEmptyRecording(zh));
            return;
          }
          attempt.sample = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
          attempt.url = URL.createObjectURL(attempt.sample);
          setTestUrl(attempt.url);
          setTestState('recorded');
        } catch (error) {
          failTest(error);
        }
      };
      recorder.start();
      setTestState('recording');
    } catch (error) {
      if (capture.current === attempt) {
        failTest(
          zh && error instanceof DOMException && error.name === 'TimeoutError'
            ? '麦克风启动超时，请检查输入设备和麦克风权限后重试。'
            : error
        );
      }
    }
  };

  const transcribeTest = async () => {
    const current = capture.current;
    if (!current?.sample?.size) return;
    const attempt = ++transcribeAttempt.current;
    const active = () => capture.current === current && attempt === transcribeAttempt.current;
    setTestState('transcribing');
    setTranscript('');
    setTestError('');
    try {
      const buffer = await current.sample.arrayBuffer();
      if (!active()) return;
      const api = window.electronAPI?.voiceInput;
      if (!api?.transcribe) throw new Error('Voice transcription bridge not available.');
      const result = await api.transcribe({
        audioBase64: bytesToBase64(new Uint8Array(buffer)),
        endpoint: settings.voiceTranscriptionEndpoint,
        model: settings.voiceTranscriptionModel,
        apiKey: settings.voiceTranscriptionApiKey || undefined,
      });
      if (!active()) return;
      if (result.ok && result.transcript) setTranscript(result.transcript);
      else
        setTestError(
          describeTranscriptionFailure(
            result.error,
            zh,
            result.error ?? (zh ? '转写失败，请重试。' : 'Transcription failed.')
          )
        );
    } catch (error) {
      if (active()) setTestError(error instanceof Error ? error.message : String(error));
    } finally {
      if (active()) setTestState('recorded');
    }
  };

  const testEndpoint = useCallback(async () => {
    const attempt = ++endpointAttempt.current;
    setModels([]);
    const api = typeof window === 'undefined' ? undefined : window.electronAPI?.voiceInput;
    if (typeof api?.testEndpoint !== 'function') {
      setEndpointStatus('fail');
      setEndpointError('Voice API not available.');
      return;
    }
    setEndpointStatus('testing');
    setEndpointError('');
    try {
      const result = await api.testEndpoint({
        endpoint: settings.voiceTranscriptionEndpoint,
        apiKey: settings.voiceTranscriptionApiKey || undefined,
      });
      if (attempt !== endpointAttempt.current) return;
      setEndpointStatus(result.ok ? 'ok' : 'fail');
      if (!result.ok) {
        setEndpointError(result.error ?? '');
      } else {
        setModels(
          (result.models ?? [])
            .filter((id) => classifyDiscoveredModel(id).kind === 'asr')
            .slice(0, 128)
        );
      }
    } catch (error) {
      if (attempt !== endpointAttempt.current) return;
      setEndpointStatus('fail');
      setEndpointError(error instanceof Error ? error.message : String(error));
    }
  }, [settings.voiceTranscriptionEndpoint, settings.voiceTranscriptionApiKey]);

  // Before access is granted, browsers may return anonymous microphones.
  // Only a real device ID may be pinned and sent as an exact constraint.
  const options = [
    { value: '', label: t.voiceMicrophoneSystemDefault ?? 'System default' },
    ...(devices ?? [])
      .filter((device) => device.deviceId)
      .map((device, index) => ({
        value: device.deviceId,
        label: device.label || `${t.voiceMicrophone ?? 'Microphone'} ${index + 1}`,
      })),
  ];
  const missingDevice = !!deviceId && !options.some((option) => option.value === deviceId);
  if (missingDevice)
    options.push({
      value: deviceId,
      label: zh ? '已保存的麦克风暂不可用' : 'Saved microphone unavailable',
    });
  const model = settings.voiceTranscriptionModel || '';
  const saved = model !== '' && !models.includes(model);
  const customLabel = zh ? '自定义模型 ID' : 'Custom model ID';
  const modelHint = models.length
    ? undefined
    : endpointStatus === 'ok'
      ? zh
        ? '未发现可识别的转写模型，可手动输入模型 ID。'
        : 'No transcription models found. You can enter a custom model ID.'
      : zh
        ? '点击“测试连接”获取转写模型列表。'
        : 'Test the connection to list transcription models.';

  return (
    <div data-settings-view="voice">
      <div className="flex flex-col gap-[var(--settings-section-gap)]">
        <SettingsSection title={t.voiceDictation ?? 'Dictation'}>
          <SettingsCard>
            <SettingsRowStack>
              <SettingsField
                title={t.voiceDictation}
                description={t.voiceDictationDesc}
                rowId="voice.dictation"
              >
                <Toggle
                  checked={settings.voiceDictationEnabled}
                  onChange={(checked) => onUpdate({ voiceDictationEnabled: checked })}
                  aria-label={t.voiceDictation}
                />
              </SettingsField>
              <SettingsField
                title={t.voiceMicrophone}
                description={t.voiceMicrophoneDesc}
                rowId="voice.microphone"
              >
                <div className="flex flex-col items-end gap-1">
                  <Select
                    options={options}
                    placeholder=""
                    value={deviceId}
                    onChange={(value) => {
                      resetTest();
                      onUpdate({ voiceDictationDeviceId: value });
                    }}
                  />
                  {missingDevice && devices !== null ? (
                    <Button size="sm" variant="secondary" onClick={enumerate}>
                      {zh ? '重新检测麦克风' : 'Refresh microphones'}
                    </Button>
                  ) : devices?.length === 0 ? (
                    <span className="text-sm text-text-400">
                      {t.voiceMicrophoneNone ?? 'No microphone found'}
                    </span>
                  ) : null}
                </div>
              </SettingsField>
            </SettingsRowStack>
          </SettingsCard>
        </SettingsSection>

        <SettingsSection title={t.voiceTranscriptionEndpoint ?? 'Transcription endpoint'}>
          <SettingsCard className="@container">
            <SettingsRowStack>
              <SettingsField
                title={t.voiceTranscriptionEndpoint}
                description={t.voiceTranscriptionEndpointDesc}
                layout="responsive"
                rowId="voice.endpoint"
              >
                {(a11y) => (
                  <div className="flex w-full flex-wrap items-center justify-end gap-2">
                    <input
                      {...a11y}
                      value={settings.voiceTranscriptionEndpoint}
                      onChange={(event) => {
                        onUpdate({ voiceTranscriptionEndpoint: event.target.value });
                        setEndpointStatus('idle');
                      }}
                      placeholder={
                        t.voiceTranscriptionEndpointPlaceholder ?? 'http://localhost:8787'
                      }
                      className="h-8 w-56 min-w-0 max-w-full rounded-md border border-border bg-control px-2.5 text-sm text-text-100 outline-none focus:border-accent/50"
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={
                        !settings.voiceTranscriptionEndpoint || endpointStatus === 'testing'
                      }
                      onClick={testEndpoint}
                    >
                      {t.voiceTranscriptionEndpointTest ?? 'Test connection'}
                    </Button>
                  </div>
                )}
              </SettingsField>
              {endpointStatus !== 'idle' ? (
                <div
                  role="status"
                  className={`px-4 pb-3 text-sm ${endpointStatus === 'ok' ? 'text-status-success' : endpointStatus === 'testing' ? 'text-text-400' : 'text-amber-600'}`}
                >
                  {endpointStatus === 'ok'
                    ? (t.voiceTranscriptionEndpointOk ?? 'Endpoint reachable')
                    : endpointStatus === 'testing'
                      ? '…'
                      : `${t.voiceTranscriptionEndpointFail ?? 'Endpoint unreachable'}${endpointError ? `: ${endpointError}` : ''}`}
                </div>
              ) : null}
              <SettingsField
                title={t.voiceTranscriptionModel ?? 'Model'}
                description={modelHint}
                layout="responsive"
                rowId="voice.model"
              >
                <div className="flex w-56 max-w-full flex-col gap-2">
                  <Select
                    value={editingCustom ? 'custom' : saved ? 'saved' : model}
                    placeholder=""
                    options={[
                      { value: '', label: zh ? '不指定模型' : 'Leave model unspecified' },
                      ...(saved
                        ? [{ value: 'saved', label: (zh ? '已保存' : 'Saved') + ' · ' + model }]
                        : []),
                      ...models.map((id) => ({ value: id, label: id })),
                      { value: 'custom', label: customLabel },
                    ]}
                    onChange={(value) => {
                      if (value === 'saved') {
                        setEditingCustom(false);
                        return;
                      }
                      setEditingCustom(value === 'custom');
                      if (value !== 'custom') onUpdate({ voiceTranscriptionModel: value });
                    }}
                  />
                  {editingCustom ? (
                    <input
                      aria-label={customLabel}
                      value={model}
                      maxLength={128}
                      onChange={(event) => {
                        setEditingCustom(true);
                        onUpdate({ voiceTranscriptionModel: event.target.value });
                      }}
                      placeholder={t.voiceTranscriptionModelPlaceholder ?? 'whisper-1'}
                      className="h-8 w-full rounded-md border border-border bg-control px-2.5 text-sm text-text-100 outline-none focus:border-accent/50"
                    />
                  ) : null}
                </div>
              </SettingsField>
              {/* NC 特有功能（不参与镜像对账）：Bearer 密钥 —— 云端转写服务（OpenAI/Groq 等）需要，本地服务留空。 */}
              <SettingsField
                title={t.voiceTranscriptionApiKey ?? 'API key'}
                description={t.voiceTranscriptionApiKeyDesc}
                layout="responsive"
                rowId="voice.api-key"
              >
                <input
                  type="password"
                  value={settings.voiceTranscriptionApiKey}
                  onChange={(event) => onUpdate({ voiceTranscriptionApiKey: event.target.value })}
                  placeholder="sk-..."
                  className="h-8 w-40 rounded-md border border-border bg-control px-2.5 text-sm text-text-100 outline-none focus:border-accent/50"
                />
              </SettingsField>
            </SettingsRowStack>
          </SettingsCard>
        </SettingsSection>

        <SettingsSection title={t.voiceMicTest ?? 'Microphone test'}>
          <SettingsCard>
            <SettingsRowStack>
              <SettingsField
                title={t.voiceMicTest}
                description={
                  t.voiceMicTestDesc ??
                  'Record a short sample and play it back to verify the selected microphone.'
                }
                rowId="voice.mic-test"
              >
                <div className="flex w-full items-center justify-end gap-3">
                  {testState === 'starting' ? (
                    <>
                      <span className="text-xs text-text-400">
                        {zh ? '等待麦克风…' : 'Waiting for microphone…'}
                      </span>
                      <Button variant="secondary" size="sm" onClick={resetTest}>
                        {zh ? '取消' : 'Cancel'}
                      </Button>
                    </>
                  ) : testState === 'stopping' ? (
                    <span className="text-xs text-text-400">
                      {zh ? '正在停止录音…' : 'Stopping recording…'}
                    </span>
                  ) : testState === 'recording' ? (
                    <>
                      <div className="h-1.5 w-28 overflow-hidden rounded-[3px] bg-control">
                        <div
                          data-voice-level
                          className="h-full rounded-[3px] bg-accent transition-[width] duration-75"
                          style={{ width: `${testLevel}%` }}
                        />
                      </div>
                      <span className="text-xs text-text-400">
                        {t.voiceMicTestRecording ?? 'Recording…'}
                      </span>
                      <Button variant="danger" size="sm" data-voice-test-stop onClick={stopTest}>
                        {t.voiceMicTestStop ?? 'Stop'}
                      </Button>
                    </>
                  ) : testState === 'transcribing' ? (
                    <span className="text-xs text-text-400">
                      {t.voiceMicTestTranscribing ?? 'Transcribing…'}
                    </span>
                  ) : (
                    <>
                      <Button
                        variant="secondary"
                        size="sm"
                        data-voice-test-start
                        disabled={missingDevice}
                        onClick={startTest}
                      >
                        {t.voiceMicTestStart ?? 'Start recording'}
                      </Button>
                      {testState === 'recorded' && settings.voiceTranscriptionEndpoint ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          data-voice-test-transcribe
                          onClick={transcribeTest}
                        >
                          {t.voiceMicTestTranscribe ?? 'Transcribe recording'}
                        </Button>
                      ) : null}
                    </>
                  )}
                  {testState === 'recorded' && testUrl ? (
                    <audio controls src={testUrl} data-voice-test-playback className="h-8" />
                  ) : null}
                </div>
              </SettingsField>
              {testError ? (
                <div role="alert" className="px-4 pb-3 text-sm leading-[18px] text-danger">
                  {testError}
                </div>
              ) : null}
              {transcript ? (
                <div
                  data-voice-transcript
                  className="px-4 pb-3 text-sm leading-[18px] text-text-300"
                >
                  {transcript}
                </div>
              ) : null}
            </SettingsRowStack>
          </SettingsCard>
        </SettingsSection>
      </div>
    </div>
  );
}
