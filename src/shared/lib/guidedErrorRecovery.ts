export type GuidedRecoveryAction =
  'open_model_settings' | 'retry' | 'check_network' | 'open_permissions';

export type UserFacingError =
  | { severity: 'silent'; fallback: 'use_cache' }
  | { severity: 'guided_action'; message: string; action: GuidedRecoveryAction };

const recovery = {
  auth: {
    action: 'open_model_settings',
    en: 'The model provider could not verify your credentials. Check your API key in Model Settings.',
    zh: '模型服务无法验证凭据。请在模型设置中检查 API 密钥。',
  },
  network: {
    action: 'check_network',
    en: 'The service is unreachable. Check your network connection, then try again.',
    zh: '暂时无法连接服务。请检查网络连接后重试。',
  },
  permission: {
    action: 'open_permissions',
    en: 'This action needs additional permission. Grant access in Permissions, then try again.',
    zh: '此操作需要额外权限。请在权限设置中授权后重试。',
  },
  rateLimit: {
    action: 'retry',
    en: 'The service is receiving too many requests. Wait a moment, then try again.',
    zh: '服务当前收到的请求过多。请稍等片刻再试。',
  },
  unknown: {
    action: 'retry',
    en: 'The request could not be completed. Please try again.',
    zh: '暂时无法完成请求。请重试。',
  },
} as const;

function errorSignals(rawError: unknown): { text: string; statuses: Set<string> } {
  const parts: string[] = [];
  const statuses = new Set<string>();
  const seen = new Set<unknown>();
  let current = rawError;
  while (current != null && !seen.has(current)) {
    seen.add(current);
    if (typeof current === 'string') {
      parts.push(current.split(/\r?\n\s*at\s+/)[0]);
      break;
    }
    if (typeof current !== 'object') break;

    const { status, statusCode, response, name, code, message, cause } = current as {
      status?: unknown;
      statusCode?: unknown;
      response?: { status?: unknown };
      name?: unknown;
      code?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    for (const value of [status, statusCode, response?.status, code]) {
      if (typeof value === 'number' || typeof value === 'string') statuses.add(String(value));
    }
    for (const value of [name, code, message]) {
      if (typeof value === 'string') parts.push(value.split(/\r?\n\s*at\s+/)[0]);
    }
    current = cause;
  }
  return { text: parts.join(' ').toLowerCase(), statuses };
}

function hasHttpStatus(text: string, statuses: Set<string>, status: string): boolean {
  return (
    statuses.has(status) ||
    new RegExp(`(?:^|\\b(?:http|status|failed)\\s*[:(]?\\s*)${status}\\b`).test(text)
  );
}

export function classifyUserFacingError(rawError: unknown, language: string): UserFacingError {
  const { text, statuses } = errorSignals(rawError);
  const hasStatus = (status: string) => hasHttpStatus(text, statuses, status);
  const locale = /^zh(?:[-_]|$)/i.test(language) ? 'zh' : 'en';
  const guided = (kind: keyof typeof recovery): UserFacingError => ({
    severity: 'guided_action',
    message: recovery[kind][locale],
    action: recovery[kind].action,
  });

  if (
    hasStatus('401') ||
    /\b(?:unauthori[sz]ed|(?:authentication|auth)[ _-]?(?:failed|error|required)|un(?:authenticated)|(?:(?:invalid|incorrect|missing)[ _-]+api[ _-]?key)|api[ _-]?key.{0,24}(?:invalid|incorrect|missing))\b/.test(
      text
    )
  ) {
    return guided('auth');
  }
  if (
    hasStatus('403') ||
    /\b(?:eacces|eperm|forbidden|missing[ _-]+permissions?|permissions?[ _-]+(?:denied|required|missing)|access denied|insufficient[ _-]+permissions?)\b/.test(
      text
    )
  ) {
    return guided('permission');
  }
  if (
    hasStatus('429') ||
    /\b(?:rate[ _-]?limit\w*|too many requests|resource_exhausted)\b/.test(text)
  ) {
    return guided('rateLimit');
  }
  if (
    /\b(?:cache[ _-]?miss|background\b.{0,48}\b(?:hub|cache)\b.{0,48}\b(?:fetch miss|not found|no cached entry)|gateway\b.{0,32}\breconnect(?:ing|ion|ed)?)\b/.test(
      text
    ) ||
    (/\b(?:rest|oriacoreresterror|hermesresterror)\b/.test(text) &&
      (/\b(?:time[ _-]?out|timed out|timeouterror|etimedout)\b/.test(text) ||
        hasStatus('408') ||
        hasStatus('504')))
  ) {
    return { severity: 'silent', fallback: 'use_cache' };
  }
  if (
    /\b(?:offline|econnrefused|econnreset|enetunreach|enotfound|eai_again|ehostunreach|network[ _-]?(?:error|failure|unreachable|disconnected)|fetch failed|failed to fetch|err_internet_disconnected)\b/.test(
      text
    )
  ) {
    return guided('network');
  }
  return guided('unknown');
}
