import {
  isRateLimitFailure,
  rateLimitMessage,
} from '../../../shared/lib/oria-core/gatewayTurnErrors';
import { tLang } from '../../../shared/i18n';
import {
  formatOriaCoreComposerError,
  isDiagnosticErrorText,
  mapOriaCoreComposerError,
} from '../../../shared/lib/oria-core/composer-errors';
import { formatOriaCoreDesktopError } from '../../oria-shell';

const BARE_MACHINE_CODE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/i;
const LEGACY_SESSION_DENIAL =
  /^(Renderer \d+ is not authorized for )Hermes(?: Gateway)?( session [\w-]+)( \(Hermes\))?(\.?)$/u;
const UNKNOWN_KEY = 'oriaCore.composer.error.unknown';

export function formatBotCreationError(cause: unknown, language: string): string {
  // Native duplicate-profile errors include CLI instructions. Only present the recovery
  // available in the form, and never echo an unrecognized filesystem or IPC failure.
  const raw = cause instanceof Error ? cause.message : String(cause ?? '');
  if (/\b(?:name|profile(?: (?:named )?['"][a-z0-9_-]+['"])?) already exists\b/i.test(raw)) {
    return language === 'zh'
      ? '此 Bot ID 已被使用，请更换名称或 ID。'
      : 'This Bot ID is already in use. Choose a different name or ID.';
  }
  return tLang(language, mapOriaCoreComposerError(cause).messageKey ?? UNKNOWN_KEY);
}

export function formatBotUserError(cause: unknown, language: string): string {
  if (cause && typeof cause === 'object' && isRateLimitFailure(cause as Record<string, unknown>))
    return rateLimitMessage(language);
  const raw = cause instanceof Error ? cause.message : String(cause ?? '');
  if (!raw.trim()) return '';
  if (/^(?: {4}|\t| {0,3}(?:`{3,}|~{3,}|>))/u.test(raw) && !isDiagnosticErrorText(raw)) return raw;

  // Never turn an opaque machine code into a provider diagnosis. Structured
  // session and runtime refusals use the same mapping as the workbench.
  if (/^ORIA_CORE_ADMISSION_(?:UNKNOWN|ENDED|MISMATCH)$/.test(raw.trim()))
    return formatOriaCoreComposerError(raw.trim(), language);
  if (isRateLimitFailure({ code: raw.trim() })) return rateLimitMessage(language);
  if (BARE_MACHINE_CODE.test(raw.trim())) {
    return tLang(language, mapOriaCoreComposerError(raw).messageKey ?? UNKNOWN_KEY);
  }
  const desktop = formatOriaCoreDesktopError(raw, language);
  const text = desktop === raw ? formatOriaCoreComposerError(raw, language) : desktop;
  // Only the legacy renderer denial is our copy. Provider names, quoted
  // commands and third-party references can legitimately contain “Hermes”.
  const denial = LEGACY_SESSION_DENIAL.exec(text);
  return denial
    ? `${denial[1]}Oria Core${denial[2]}${denial[3] ? ' (Oria Core)' : ''}${denial[4]}`
    : text;
}

export function formatBotTurnError(payload: Record<string, unknown>, language: string): string {
  if (isRateLimitFailure(payload)) return rateLimitMessage(language);
  return formatBotUserError(
    (typeof payload.error === 'string' && payload.error) ||
      (typeof payload.message === 'string' && payload.message) ||
      'internal_error',
    language
  );
}
