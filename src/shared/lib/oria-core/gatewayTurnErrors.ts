export const rateLimitGuidance = {
  zh: '模型服务暂时限制了用量，请稍后重试或切换模型。',
  en: 'The model provider’s rate limit was reached. Try again later or switch models.',
} as const;

export function rateLimitMessage(language: string): string {
  return language.startsWith('zh') ? rateLimitGuidance.zh : rateLimitGuidance.en;
}

// A failed session-authority completion can omit error entirely. The surface
// refines failure_reason (e.g. a free-plan cap), so its verdict takes priority.
export function isRateLimitFailure(payload: Record<string, unknown>): boolean {
  const surface = payload.error_surface as { code?: unknown; retryable?: unknown } | undefined;
  if (surface?.retryable === false || payload.failure_retryable === false) return false;
  const code = surface?.code ?? payload.failure_reason ?? payload.code ?? payload.error;
  return (
    code === 'rate_limit' ||
    code === 'upstream_rate_limit' ||
    code === 'rate_limit_exceeded' ||
    code === 'ModelAccountTpmRateLimitExceeded'
  );
}

// A partial body or a tool-effect warning can be the only record of work done.
export function isRateLimitNotice(payload: Record<string, unknown>): boolean {
  return (
    payload.status === 'error' &&
    isRateLimitFailure(payload) &&
    payload.partial !== true &&
    !(payload.warning && payload.warning === payload.text)
  );
}

// Historical rows may only have the exact exhausted_copy from turn_failure_copy.py.
const EXHAUSTED_RATE_LIMIT =
  /^[^\r\n]+ (?:rate-limited every one of \d+ attempts|is rate-limiting requests right now) — (?:it looks temporarily unavailable\. Wait a minute and send \/retry, or switch models with \/model\.|its usage limit resets in [^\r\n]+\. Send \/retry after that, or switch models with \/model\.) To avoid this in future, add a backup provider with `oria-core fallback add`\.\r?\n\r?\nProvider said: [^\r\n]*(?:\r?\n\r?\nLimit resets at \d{2}:\d{2} \([^)\r\n]+\)\.)?$/u;

// Exact wire copy from tui_gateway/user_messages.py. Some history rows retain only
// this text. Never search within a reply or echo the provider's raw Details line.
const INIT_PREFIX = 'Hermes could not start the assistant for this session. Details: ';
const INIT_HINT =
  '. Check the model and provider with /model, or run `hermes setup` in a terminal to reconfigure.';
const LOCK_HINT =
  '. Wait for the other process to release the lock (or exit it — check for a running dashboard or background hermes process), then retry.';
const MISSING_AGENT =
  'Hermes could not start the assistant for this session, so your message was not run. Reopen the session (or start a new one with /new) and send it again.';
const STILL_STARTING =
  'Hermes is still starting this session (loading tools), so this command could not run yet. Wait for the status bar to show ready and try again.';

function initError(text: string, zh: boolean): string | undefined {
  if (text === MISSING_AGENT) {
    return zh
      ? '助手未能启动，消息尚未处理。请重新打开对话或新建对话，再次发送。'
      : 'The assistant could not start. Reopen this conversation or start a new one, then resend your message.';
  }
  if (!text.startsWith(INIT_PREFIX)) return;
  if (text.endsWith(LOCK_HINT)) {
    return zh
      ? '其他进程正在使用登录凭据，助手未能启动。请稍候重试。'
      : 'Another process is using the sign-in credentials. Wait a moment, then try again.';
  }
  if (text.endsWith(INIT_HINT)) {
    return zh
      ? '助手未能启动，消息尚未处理。请在模型设置中检查模型和服务商配置后重试。'
      : 'The assistant could not start. Check your model and provider in Model Settings, then try again.';
  }
}

export function formatGatewayTurnError(message: string, language: string): string | undefined {
  const zh = language.startsWith('zh');
  if (
    message === rateLimitGuidance.en ||
    (message.includes('Provider said:') && EXHAUSTED_RATE_LIMIT.test(message))
  )
    return rateLimitMessage(language);
  if (
    message ===
    'Your request was not processed. Send it again if you still want me to carry it out.'
  ) {
    return zh ? '这条请求未能处理。如需继续，请重新发送。' : message;
  }
  if (message === STILL_STARTING) {
    return zh
      ? '对话正在加载工具，暂时无法执行此命令。请等对话就绪后重试。'
      : 'This conversation is still loading tools. Try the command again when it is ready.';
  }
  if (!message.includes('\n')) return initError(message, zh);
  if (!message.includes('. Your message was not answered.')) return;
  const lines = message.split(/\r?\n/, 4);
  if (lines.length !== 2 && lines.length !== 3) return;
  const detail = lines.length === 3 ? lines[1]?.match(/^Details: (.+)$/u)?.[1] : '';
  if (detail === undefined) return;
  const title = lines[0]?.match(
    /^(.+?)(?: \([^()\r\n]+\))?\. Your message was not answered\.$/u
  )?.[1];
  const hint = lines.at(-1);
  if (
    title === 'The model provider is rate-limiting requests' &&
    hint === 'Wait a moment, then /retry.'
  )
    return rateLimitMessage(language);
  if (
    title === 'The disk is full, so Hermes could not save the turn' &&
    hint === 'Free some space, then /retry.'
  ) {
    return zh
      ? '磁盘空间不足，本轮对话未保存，消息未获回复。请释放磁盘空间后重试。'
      : 'The disk is full. This turn was not saved and your message went unanswered. Free up space, then try again.';
  }
  if (title === 'Hermes hit an internal error while running this turn') {
    if (hint === 'Send /retry; type /logs for the trace.') {
      return zh
        ? '处理消息时发生内部错误，未能生成回复。请重试。如果问题持续，请查看诊断日志。'
        : 'An internal error prevented a reply. Try again. If the problem persists, check the diagnostic logs.';
    }
    if (hint === 'Pick another model with /model; type /logs for the trace.') {
      return zh
        ? '处理消息时发生内部错误，未能生成回复。请切换模型。如果问题持续，请查看诊断日志。'
        : 'An internal error prevented a reply. Switch models. If the problem persists, check the diagnostic logs.';
    }
  }
  if (title === 'The request failed' && hint === 'Send /retry, or switch with /model.') {
    return initError(detail, zh);
  }
  if (
    title === 'The local model server is not running' &&
    hint ===
      'Start the local model server (Hermes desktop app, or `hermes model` → Local models), or switch with /model.'
  ) {
    return zh
      ? '本地模型服务未运行。请启动本地模型服务或切换模型，再次发送消息。'
      : 'The local model server is offline. Start it or switch models, then resend your message.';
  }
}
