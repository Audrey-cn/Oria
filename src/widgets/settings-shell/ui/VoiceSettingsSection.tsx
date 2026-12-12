import { useCallback, useEffect, useRef, useState } from 'react';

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
import { bytesToBase64 } from '../../../shared/utils/bytesToBase64';

// 镜像自 Codex v26.818.41509 voice 页听写组（settings.general.dictation* R1 标签）。
// 真实绑定：听写开关/麦克风 → AppSettings 持久化；转写端点（含 Bearer 密钥）→
// OpenAI 兼容 /v1/audio/transcriptions 上行（Groq / OpenAI / 本地兼容服务），2026-09-10
// 起已接入 composer 听写主流程（endpointDictation 工厂）；测试连接 GET /v1/models。
// 无端点时听写走平台原生识别（voiceInput.start IPC，仅 Windows 真实现）。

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

  const enumerate = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      setDevices([]);
      return;
    }
    void navigator.mediaDevices
      .enumerateDevices()
      .then((list) => setDevices(list.filter((device) => device.kind === 'audioinput')))
      .catch(() => setDevices([]));
  }, []);

  useEffect(() => {
    enumerate();
  }, [enumerate]);

  // ── 麦克风测试 ──
  const [testState, setTestState] = useState<'idle' | 'recording' | 'recorded' | 'transcribing'>(
    'idle'
  );
  const [testLevel, setTestLevel] = useState(0);
  const [testError, setTestError] = useState('');
  const [testUrl, setTestUrl] = useState('');
  const [transcript, setTranscript] = useState('');
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef(0);

  const stopTest = useCallback(() => {
    recorderRef.current?.stop();
    cancelAnimationFrame(rafRef.current);
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setTestLevel(0);
  }, []);

  const startTest = useCallback(async () => {
    setTestError('');
    setTranscript('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: settings.voiceDictationDeviceId
          ? { deviceId: { exact: settings.voiceDictationDeviceId } }
          : true,
      });
      streamRef.current = stream;
      const context = new AudioContext();
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const buffer = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteFrequencyData(buffer);
        const avg = buffer.reduce((sum, value) => sum + value, 0) / buffer.length;
        setTestLevel(Math.min(100, Math.round((avg / 128) * 100)));
        rafRef.current = requestAnimationFrame(tick);
      };
      tick();
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        const url = URL.createObjectURL(new Blob(chunksRef.current, { type: recorder.mimeType }));
        setTestUrl(url);
        void context.close();
        setTestState('recorded');
      };
      recorder.start();
      recorderRef.current = recorder;
      setTestState('recording');
    } catch (error) {
      setTestError(
        error instanceof DOMException && error.name === 'NotAllowedError'
          ? (t.voiceMicTestDenied ?? 'Microphone access was denied.')
          : error instanceof Error
            ? error.message
            : String(error)
      );
    }
  }, [settings.voiceDictationDeviceId, t]);

  const transcribeTest = useCallback(async () => {
    if (chunksRef.current.length === 0) return;
    setTestState('transcribing');
    setTranscript('');
    try {
      const blob = new Blob(chunksRef.current, {
        type: recorderRef.current?.mimeType ?? 'audio/webm',
      });
      const buffer = await blob.arrayBuffer();
      const audioBase64 = bytesToBase64(new Uint8Array(buffer));
      const api = typeof window === 'undefined' ? undefined : window.electronAPI?.voiceInput;
      if (typeof api?.transcribe !== 'function') {
        setTestError('Voice transcription bridge not available.');
        setTestState('recorded');
        return;
      }
      const result = await api.transcribe({
        audioBase64,
        endpoint: settings.voiceTranscriptionEndpoint,
        model: settings.voiceTranscriptionModel,
        apiKey: settings.voiceTranscriptionApiKey || undefined,
      });
      if (result.ok && result.transcript) {
        setTranscript(result.transcript);
        setTestState('recorded');
      } else {
        setTestError(result.error ?? 'Transcription failed.');
        setTestState('recorded');
      }
    } catch (error) {
      setTestError(error instanceof Error ? error.message : String(error));
      setTestState('recorded');
    }
  }, [
    settings.voiceTranscriptionEndpoint,
    settings.voiceTranscriptionModel,
    settings.voiceTranscriptionApiKey,
  ]);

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

  useEffect(
    () => () => {
      stopTest();
      if (testUrl) URL.revokeObjectURL(testUrl);
    },
    [stopTest, testUrl]
  );

  // 设备值唯一化：deviceId 可能为空（mock/未授权枚举），空值会让选项 key 冲突；
  // 缺 id 时用序号合成稳定 value，保证 Select 选项可区分。
  const options = [
    { value: '', label: t.voiceMicrophoneSystemDefault ?? 'System default' },
    ...(devices ?? []).map((device, index) => ({
      value: device.deviceId || `mic-${index}`,
      label: device.label || `${t.voiceMicrophone ?? 'Microphone'} ${index + 1}`,
    })),
  ];
  const zh = settings.language === 'zh';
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
                {devices && devices.length === 0 ? (
                  <span className="text-sm text-text-400">
                    {t.voiceMicrophoneNone ?? 'No microphone found'}
                  </span>
                ) : (
                  <Select
                    options={options}
                    value={settings.voiceDictationDeviceId}
                    onChange={(value) => onUpdate({ voiceDictationDeviceId: value })}
                  />
                )}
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
                  {testState === 'recording' ? (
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
                <div className="px-4 pb-3 text-sm leading-[18px] text-danger">{testError}</div>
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
