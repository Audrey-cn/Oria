/**
 * Friendly composer error mapping (Line N).
 *
 * The composer error rail must never show raw Electron transport strings
 * (`Error invoking remote method 'oria-engine:…'`) or internal channel
 * names. This module classifies an error into a small set of user-readable
 * kinds with `oriaCore.composer.error.*` message keys.
 *
 * Protocol: structured codes are preferred — when a backend error carries a
 * recognizable `code`/`kind`, it wins. Until every backend returns a code,
 * the string fallback mapper below fixes the already-wrapped Electron errors
 * that reach the UI today.
 *
 * The classifier keeps authored business failures available to callers.
 * Display formatting localizes common provider and connection failures and
 * strips the transport wrapper from other authored messages.
 */

import { tLang } from '../../i18n';
import { rateLimitGuidance } from './gatewayTurnErrors';
import { desktopBridgeFailureKind } from '../bridgeRead';

export type OriaCoreComposerErrorKind =
  | 'starting'
  | 'stopped'
  | 'unavailable'
  | 'invalid'
  | 'crashed'
  | 'connectionLost'
  | 'requestTimeout'
  | 'queueReadFailed'
  | 'sessionUnavailable'
  | 'modelCatalog'
  | 'unknown';

/** Kinds that describe gateway lifecycle rather than a failed operation. */
const LIFECYCLE_KINDS: ReadonlySet<OriaCoreComposerErrorKind> = new Set([
  'starting',
  'stopped',
  'unavailable',
  'invalid',
  'crashed',
  'connectionLost',
]);

export interface OriaCoreComposerErrorView {
  /** 'business' = authored failure passthrough (auth denial, revision conflict…). */
  kind: OriaCoreComposerErrorKind | 'business';
  /** i18n key (`oriaCore.composer.error.<kind>`) for mapped kinds, else null. */
  messageKey: string | null;
  /** Human message for business passthrough, else null. */
  rawMessage: string | null;
}

export function oriaCoreComposerErrorMessageKey(kind: OriaCoreComposerErrorKind): string {
  return `oriaCore.composer.error.${kind}`;
}

/**
 * Display-time formatting shared by every surface that shows a mapped Oria Core
 * error. Common provider failures and known runtime states use localized
 * guidance. Other authored failures keep their message with wrappers stripped.
 */
export function formatOriaCoreComposerError(error: string, language: string): string {
  const view = mapOriaCoreComposerError(error);
  // The classifier intentionally preserves non-engine handler errors for
  // callers. Peel those at display time too, including nested IPC envelopes.
  if (view.rawMessage && HANDLER_ENVELOPE.test(view.rawMessage)) {
    const { inner, capped } = peelEnvelopes(error.trim(), true);
    if (inner && !capped && inner !== error.trim())
      return formatOriaCoreComposerError(inner, language);
    return tLang(language, oriaCoreComposerErrorMessageKey('unknown'));
  }
  const guidance = commonComposerError(error, view);
  if (guidance) return language.startsWith('zh') ? guidance.zh : guidance.en;
  if (view.rawMessage && !isDiagnosticErrorText(view.rawMessage)) return view.rawMessage;
  return tLang(
    language.startsWith('zh') ? 'zh' : language,
    view.messageKey ?? oriaCoreComposerErrorMessageKey('unknown')
  );
}

// Only for a failure being displayed, never for normal conversation content.
// A recognizable business reason can still carry a provider dump or a local
// path. Keep the original for diagnosis and render recovery copy in its place.
export function isDiagnosticErrorText(text: string): boolean {
  return (
    /(?:^|[\s"'(:=：])(?:[a-z]:[\\/]|\\\\|~?\/[^/\s]+\/)|(?:file|https?|wss?):\/\//i.test(text) ||
    /(?:\b|_)(?:authorization|cookie|api[-_ ]?key|(?:access[-_ ]?|refresh[-_ ]?)?token|password|secret|client[-_ ]?secret)["']?\s*[:=]|\b(?:bearer\s+\S+|sk-[\w-]{8,}|gh[pousr]_[\w-]+|eyJ[\w-]+\.[\w-]+\.)/i.test(
      text
    ) ||
    /(?:^|\n)\s*at\s+\S+.*:\d+[:)]|traceback \(most recent call last\)|cannot read (?:properties|property) of (?:null|undefined)|is not a function\b/i.test(
      text
    ) ||
    /(?:invoking remote method|occurred in handler for|no handler registered|oria-engine:|json-rpc|ipcRenderer|\[object Object\]|\bSQLITE_\w+|^\s*[{<]["\w])/i.test(
      text
    )
  );
}

const COMMON_ERROR_GUIDANCE = [
  {
    pattern: /^ORIA_CORE_ADMISSION_UNKNOWN$/,
    settings: 'general',
    zh: '暂时无法确认消息是否已送达。请先查看原会话，避免重复发送。',
    en: 'Delivery is unconfirmed. Check the original conversation before sending again.',
  },
  {
    pattern: /^ORIA_CORE_ADMISSION_MISMATCH$/,
    settings: 'general',
    zh: '这条消息与原提交记录不一致，已停止发送。请核对原会话和草稿。',
    en: 'The draft does not match the original submission. Check the conversation and draft before sending.',
  },
  {
    pattern: /^ORIA_CORE_ADMISSION_ENDED$/,
    settings: 'general',
    zh: '这次请求已经结束，请查看原会话中的结果。',
    en: 'This request has ended. Check the original conversation for its result.',
  },
  {
    pattern: /^ORIA_CORE_IPC_PROTOCOL_MISMATCH$/,
    settings: 'general',
    zh: '当前窗口与桌面应用的版本不兼容，请保存工作并重新打开 Oria。如果问题仍然存在，请检查更新。',
    en: 'This window is incompatible with the desktop app. Save your work and reopen Oria. If this continues, check for updates.',
  },
  {
    pattern: /\bCLI authentication (?:failed|required)\b/i,
    settings: 'general',
    zh: '命令行工具登录验证失败，请在对应工具中重新登录后重试。',
    en: 'CLI authentication failed. Sign in to the CLI again, then retry.',
  },
  {
    pattern: /^file access denied\b/i,
    settings: 'general',
    zh: '无法访问文件，请检查文件权限后重试。',
    en: 'File access denied. Check file permissions and try again.',
  },
  {
    pattern:
      /\b(?:unauthorized|invalid[_ -]?api[_ -]?key|incorrect api key|authentication (?:failed|required))\b|^(?:HTTP )?401\b/i,
    settings: 'models',
    zh: '模型服务未通过验证，请检查模型设置中的凭据。',
    en: 'The model provider could not verify your credentials. Check them in Model Settings.',
  },
  {
    pattern: /\b(?:quota[_ -](?:exceeded|exhausted)|insufficient[_ -]quota|out of credits)\b/i,
    settings: 'models',
    zh: '模型服务的额度已用完，请检查额度或切换模型。',
    en: 'Your model provider’s quota has run out. Check your quota or switch models.',
  },
  {
    pattern:
      /\b(?:(?:upstream_)?rate[_ -]limit(?:ed|_exceeded)?|ModelAccountTpmRateLimitExceeded|too many requests)\b|^(?:HTTP )?429\b/i,
    settings: 'models',
    ...rateLimitGuidance,
  },
  {
    pattern: /^workspace access denied\.?$/i,
    settings: 'general',
    zh: '无法访问工作区，请检查文件夹权限后重试。',
    en: 'Workspace access denied',
  },
  {
    pattern: /\b(?:permission[_ -]denied|access denied|forbidden|eacces|eperm)\b|^(?:HTTP )?403\b/i,
    settings: 'models',
    zh: '当前权限不足，请检查访问权限后重试。',
    en: 'Permission denied. Check your access and try again.',
  },
  {
    pattern:
      /\b(?:model|provider)\b.{0,60}\b(?:unavailable|not found|not configured|not ready|not authorized|unsupported)\b/i,
    settings: 'models',
    zh: '当前模型暂时无法使用，请在模型设置中检查配置或切换模型。',
    en: 'The current model is unavailable. Check its configuration or switch models in Model Settings.',
  },
  {
    pattern: /\b(?:SQLITE_BUSY|SQLITE_LOCKED|database (?:is )?(?:locked|busy))\b/i,
    settings: 'general',
    zh: '本地数据库正忙，请稍后重试。',
    en: 'The local database is busy. Wait a moment and try again.',
  },
  {
    pattern: /\b(?:ENOSPC|no space left on device)\b/i,
    settings: 'general',
    zh: '磁盘空间不足，请释放空间后重试。',
    en: 'The disk is full. Free up space and try again.',
  },
  {
    pattern: /\b(?:ENOENT|no such file or directory)\b/i,
    settings: 'general',
    zh: '找不到文件或文件夹，请确认位置后重试。',
    en: 'File or folder not found. Check its location and try again.',
  },
  {
    pattern: /\b(?:timed out|timeout|ETIMEDOUT)\b/i,
    settings: 'general',
    zh: '请求超时，请稍后重试。如果问题持续，请运行诊断。',
    en: 'The request timed out. Try again shortly. If this continues, run diagnostics.',
  },
  {
    pattern:
      /\b(?:network(?:error|_error)?|failed to fetch|fetch failed|econnreset|econnrefused|enotfound|enetunreach|eai_again)\b/i,
    settings: 'general',
    zh: '暂时无法连接到服务，请检查网络后重试。',
    en: 'Service offline or network unavailable. Check your connection and try again.',
  },
] as const;

function commonComposerError(error: string, view: OriaCoreComposerErrorView) {
  if (view.kind !== 'business' && view.kind !== 'unknown') return undefined;
  const { inner, capped } = peelEnvelopes(error.trim());
  if (capped) return undefined;
  const message = stripInternalErrorPrefixes(inner);
  return COMMON_ERROR_GUIDANCE.find(({ pattern }) => pattern.test(message));
}

export function composerErrorSettingsSection(error: string): 'models' | 'general' {
  const view = mapOriaCoreComposerError(error);
  return view.kind === 'modelCatalog'
    ? 'models'
    : (commonComposerError(error, view)?.settings ?? 'general');
}

export function isOriaCoreLifecycleErrorKind(
  kind: OriaCoreComposerErrorKind | 'business'
): boolean {
  return kind !== 'business' && LIFECYCLE_KINDS.has(kind);
}

function friendly(kind: OriaCoreComposerErrorKind): OriaCoreComposerErrorView {
  return { kind, messageKey: oriaCoreComposerErrorMessageKey(kind), rawMessage: null };
}

function business(message: string): OriaCoreComposerErrorView {
  return { kind: 'business', messageKey: null, rawMessage: message };
}

function messageOf(input: unknown): string {
  if (typeof input === 'string') return input;
  if (input instanceof Error) return input.message;
  if (
    input &&
    typeof input === 'object' &&
    typeof (input as { message?: unknown }).message === 'string'
  ) {
    return (input as { message: string }).message;
  }
  return String(input);
}

/** Structured lifecycle/queue codes a backend may return in the future. */
const CODED_KINDS: Readonly<Record<string, OriaCoreComposerErrorKind>> = {
  starting: 'starting',
  stopped: 'stopped',
  unavailable: 'unavailable',
  invalid: 'invalid',
  crashed: 'crashed',
  oria_core_transport_closed: 'connectionLost',
  ORIA_CORE_TRANSPORT_CLOSED: 'connectionLost',
  'queue-read-failed': 'queueReadFailed',
  queueReadFailed: 'queueReadFailed',
  'session-unavailable': 'sessionUnavailable',
  sessionUnavailable: 'sessionUnavailable',
  not_found: 'sessionUnavailable',
  admission_conflict: 'sessionUnavailable',
  storage_unavailable: 'sessionUnavailable',
  profile_mismatch: 'sessionUnavailable',
  stale_epoch: 'sessionUnavailable',
  stale_generation: 'sessionUnavailable',
  runtime_draining: 'unavailable',
  runtime_retired: 'unavailable',
  runtime_coordination_required: 'unavailable',
  unknown: 'unknown',
};

const BARE_MACHINE_CODE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/i;

/**
 * `Error invoking remote method '<channel>': Error: <inner>` (Electron invoke
 * wrap). Anchored at the start of the current payload (after optional leading
 * class-name prefixes) so authored text that merely mentions an envelope is
 * not peeled. The `: <inner>` tail is optional — some paths surface the bare
 * wrapper with no trailing payload, and those must still map instead of leaking raw.
 */
const WRAPPED_INVOKE =
  /^(?:(?:[A-Z][A-Za-z0-9_]*Error|Error):\s*)*Error invoking remote method '([^']+)'(?:\s*:\s*(?:Error:\s*)?([\s\S]*))?/;

/**
 * Node main-process handler envelope (Codex P2 nit), scoped to Oria Core
 * runtime channels only:
 * `Error occurred in handler for 'oria-engine:<method>': Error: <inner>`.
 * Same start-anchored shape as the invoke wrap — the envelope must be stripped
 * before the inner payload is checked for authored failures, and unmapped inner
 * payloads map to friendly unknown copy instead of leaking the envelope.
 * Unrelated channels (workspace:, etc.) keep prior passthrough behavior.
 * Embedded envelope-shaped examples inside authored text are not peeled.
 */
const HANDLER_ENVELOPE =
  /^(?:(?:[A-Z][A-Za-z0-9_]*Error|Error):\s*)*Error occurred in handler for '([^']+)'(?:\s*:\s*(?:Error:\s*)?([\s\S]*))?/;

/**
 * Internal error class-name prefixes Electron/Node leave in `Error#toString()`
 * output (`OriaCoreJsonRpcError: …`, `TypeError: …`, `Error: …`). These are
 * transport noise, not authored text — strip them (looped) before showing a
 * business failure, keeping the authored message itself intact.
 */
const INTERNAL_ERROR_PREFIX = /^(?:[A-Z][A-Za-z0-9_]*Error|Error):\s*/;

function stripInternalErrorPrefixes(text: string): string {
  let out = text;
  while (INTERNAL_ERROR_PREFIX.test(out)) {
    out = out.replace(INTERNAL_ERROR_PREFIX, '');
  }
  return out;
}

/**
 * Recursive envelope peel (R12-D02): Electron invoke wraps can sit around Node
 * handler envelopes (and vice versa), so one peel is not enough to reach the
 * authored payload. Each peel matches only at the start of the current payload
 * (after optional leading class-name prefixes); envelope-shaped examples inside
 * authored prose are left intact. A small hard cap keeps a pathological nest
 * from looping; when the cap is hit with a *leading* envelope still nested the
 * leftover is treated as an unmapped internal (friendly unknown) so partially
 * peeled envelope text can never leak into the error bar. Cap detection uses
 * the same start-anchored patterns.
 */
const MAX_ENVELOPE_PEEL = 8;

interface PeeledEnvelope {
  channel: string | null;
  inner: string;
  /** True when the peel cap was reached with another envelope still nested. */
  capped: boolean;
}

function peelEnvelopes(text: string, allHandlers = false): PeeledEnvelope {
  const envelope = (value: string) => {
    const invoke = WRAPPED_INVOKE.exec(value);
    if (invoke) return invoke;
    const handler = HANDLER_ENVELOPE.exec(value);
    return allHandlers || handler?.[1]?.startsWith('oria-engine:') ? handler : null;
  };
  let current = text;
  let channel: string | null = null;
  for (let depth = 0; depth < MAX_ENVELOPE_PEEL; depth += 1) {
    const match = envelope(current);
    if (!match) return { channel, inner: current.trim(), capped: false };
    if (channel === null) channel = match[1] ?? null;
    const next = (match[2] ?? '').trim();
    // Bare wrapper with no trailing payload: nothing below it to peel.
    if (!next) return { channel, inner: '', capped: false };
    current = next;
  }
  const stillNested = Boolean(envelope(current));
  return { channel, inner: current.trim(), capped: stillNested };
}

const NOT_READY_STATE = /(?:Oria Engine|Hermes Gateway) is not ready \((\w+)\)/i;

/** Ownership/session lifecycle failures → "conversation no longer available". */
const SESSION_UNAVAILABLE =
  /does not own (a )?(?:Hermes|Oria(?: Core)?) session|no registered owner|no durable owner|session cleanup failed|workspace changed during activation|no durable model authority/i;

/** Authored business failures that must stay visible as-is. */
const BUSINESS_FAILURE =
  /is not authorized|not authorized|unauthorized|forbidden|permission denied|\bconflict\b|revision mismatch|content policy|model refused|quota exceeded/i;

/** Model-catalog validation / authority failures (never show the raw English). */
const MODEL_CATALOG_FAILURE = /model catalog|invalid model catalog authority|list-model-options/i;

/** Other unmapped hermes-runtime internals (wrapped or unwrapped). */
const ORIA_CORE_RUNTIME_INTERNAL =
  /Error invoking remote method 'oria-engine:|(?:Hermes|Oria(?: Core)?) returned an invalid /i;

function classifyLifecycle(text: string): OriaCoreComposerErrorKind | null {
  const state = NOT_READY_STATE.exec(text)?.[1]?.toLowerCase();
  if (state) {
    if (state === 'starting' || state === 'restarting') return 'starting';
    if (state === 'stopped' || state === 'stopping') return 'stopped';
    if (state === 'crashed') return 'crashed';
    if (state === 'invalid') return 'invalid';
    return 'unavailable';
  }
  if (/(?:Oria Engine|Hermes Gateway) stopped/i.test(text)) return 'stopped';
  if (/(?:Hermes runtime|Oria Core runtime|Oria Engine) is invalid/i.test(text)) return 'invalid';
  return null;
}

/**
 * Map any thrown/rejected error to a user-readable view.
 *
 * Resolution order:
 *  1. structured `code`/`kind` (future protocol),
 *  2. lifecycle sentinels anywhere in the message (wrapped or not),
 *  3. session/ownership lifecycle → sessionUnavailable,
 *  4. pathological envelope nesting past the peel cap → unknown (never a
 *     partially peeled envelope),
 *  5. bare machine codes → mapped refusal or friendly unknown,
 *  6. authored business failures → passthrough (all nested envelopes and
 *     internal error class-name prefixes stripped before display),
 *  7. model-catalog validation / authority failures → modelCatalog,
 *  8. wrapped Electron/handler errors → channel-based queue-read / unknown
 *     mapping (including bare wrappers with no payload),
 *  9. unmapped hermes-runtime internals → unknown,
 * 10. anything else unwrapped is an authored message → passthrough.
 */
export function mapOriaCoreComposerError(input: unknown): OriaCoreComposerErrorView {
  if (input && typeof input === 'object') {
    const code =
      (input as { code?: unknown; kind?: unknown }).code ?? (input as { kind?: unknown }).kind;
    const bridgeKind = typeof code === 'string' && desktopBridgeFailureKind(code);
    if (bridgeKind) return friendly(bridgeKind);
    if (typeof code === 'string' && Object.hasOwn(CODED_KINDS, code)) {
      return friendly(CODED_KINDS[code]);
    }
  }

  const full = messageOf(input).trim();
  const { channel, inner, capped } = peelEnvelopes(full);
  const readable = stripInternalErrorPrefixes(inner || full);

  const lifecycle = classifyLifecycle(full);
  if (lifecycle) return friendly(lifecycle);

  if (SESSION_UNAVAILABLE.test(full)) return friendly('sessionUnavailable');

  // Cap exhausted with an envelope still nested: never show partially peeled
  // transport text — the same friendly unknown as unmapped internals.
  if (capped) return friendly('unknown');

  // Invoke errors lose their typed code. Only recognize the canonical bridge's
  // own messages after peeling, never a provider timeout or quoted diagnostic.
  const bridgeKind = desktopBridgeFailureKind(readable);
  if (bridgeKind) return friendly(bridgeKind);
  if (
    /^(?:Oria Engine WebSocket closed(?: \(code \d+\))?|Gateway socket is closed|Oria Core JSON-RPC client is closed|ORIA_CORE_TRANSPORT_CLOSED)(?::|$)/i.test(
      readable
    )
  )
    return friendly('connectionLost');
  if (
    /^(?:(?:Oria Core JSON-RPC request|Oria Engine RPC) [\w.-]+|Oria Engine WebSocket upgrade) timed out after \d+ms(?:; recovering gateway)?$/i.test(
      readable
    )
  )
    return friendly('requestTimeout');

  if (/\bsession not found\b/i.test(readable)) return friendly('sessionUnavailable');
  if (BARE_MACHINE_CODE.test(readable)) {
    return friendly(CODED_KINDS[readable.toLowerCase()] ?? 'unknown');
  }

  // Strip the envelope + class-name prefixes BEFORE checking authored
  // failures: the wrapper text must never decide (or leak into) the passthrough.
  if (BUSINESS_FAILURE.test(readable)) return business(readable);

  if (MODEL_CATALOG_FAILURE.test(full)) return friendly('modelCatalog');

  if (channel) {
    if (channel.includes('list-turn-queue')) return friendly('queueReadFailed');
    return friendly('unknown');
  }

  // Unmapped hermes-runtime internals must never reach the error bar raw.
  if (ORIA_CORE_RUNTIME_INTERNAL.test(full)) return friendly('unknown');

  return business(readable);
}
