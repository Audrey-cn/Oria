// 镜像自 Codex v26.818.41509 · composer.dictation.*（C2-2，zh: zh-CN-BQr_ouOR.js / en: app-initial defaultMessage）
// 逐字转录仅限 Oria 语音按钮（InputArea handleToggleVoiceInput / InputToolbar 麦克风）真实存在的状态，
// 不假绑定：aria（听写/按钮 aria-label）· tooltip（点击开始听写/空闲 tooltip）·
// cancel.aria + cancel.tooltip（听写中按钮即取消键——Codex 录音态取消按钮语义同构，两键同值）·
// unsupported（无识别后端）· startError（启动失败）· transcribeError（识别过程失败）·
// microphonePermissionDeniedWithSettings（按 R3 去 <settings> 富文本标记：tooltip 无富文本 +
// Oria 无麦克风设置路由 → 链接行为待开发，同 C1-3/C2-1 <link> 先例）。
// 待开发（Oria 无对应 UI 面，不假绑定）：abort/abortTranscription（Codex 转录卡片操作栏——Oria
// 转录直接追加进输入框，无卡片）、retry.aria/retry.tooltip/submit.aria/transcriptionError.retry/
// transcriptionError.viewRecording（Codex 转录失败卡片重试/查看录音/提交工作流）。
// transcribing（Codex 转录卡「正在转写」瞬态）：2026-09-10 起真实绑定 —— 转写端点路径下
// MediaRecorder 停止后进入 voiceInput.transcribe 等待期，按钮 title 显示该状态。
// endpointRequired：NC 特有功能（不参与镜像对账）：Codex 原生端可开箱听写；Oria macOS 原生
// 识别为必败 stub（voice-input README Known Gaps），无端点时以该文案提示先配置转写端点。
// composer.realtime.*（39 键）Oria 无语音通话域（唯一语音能力 = voiceInput 单次转录 capture-once，
// electron/modules/voice-input + app-protocol capabilities `limited`）→ 全部待开发，见契约 §1.11。
export const DICTATION_COPY = {
  zh: {
    // dictation.aria
    aria: '听写',
    // dictation.tooltip
    tooltip: '点击开始听写',
    // dictation.cancel.aria + cancel.tooltip
    cancel: '停止听写',
    // dictation.unsupported
    unsupported: '此设备不支持听写',
    // dictation.startError
    startError: '无法开始听写',
    // dictation.transcribeError
    transcribeError: '无法转录音频',
    // dictation.transcribing（Codex 转录卡瞬态文案；2026-09-10 起绑定端点转写等待态）
    transcribing: '正在转写',
    // NC 特有功能（不参与镜像对账）：无原生识别可用时提示配置转写端点
    endpointRequired: '配置转写端点后可用听写',
    // dictation.microphonePermissionDeniedWithSettings（R3 去 <settings> 链接）
    permissionDenied: '允许访问麦克风以使用听写',
  },
  en: {
    aria: 'Dictate',
    tooltip: 'Click to dictate',
    cancel: 'Stop dictation',
    unsupported: 'Dictation is not available on this device',
    startError: 'Unable to start dictation',
    transcribeError: 'Unable to transcribe audio',
    // dictation.transcribing（contract defaultMessage）
    transcribing: 'Transcribing',
    // NC 特有功能（不参与镜像对账）
    endpointRequired: 'Configure a transcription endpoint to enable dictation',
    permissionDenied: 'Allow microphone access to use dictation',
  },
} as const;

export type DictationCopy = (typeof DICTATION_COPY)[keyof typeof DICTATION_COPY];

/** Maps a Web Speech API error code onto the Codex dictation status copy. */
export function resolveDictationStatus(errorCode: string | undefined, copy: DictationCopy): string {
  if (errorCode === 'not-allowed' || errorCode === 'service-not-allowed') {
    return copy.permissionDenied;
  }
  return copy.transcribeError;
}
