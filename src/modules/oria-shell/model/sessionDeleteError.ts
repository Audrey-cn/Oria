import { tLang } from '../../../shared/i18n';

/** Electron serializes IPC errors as messages, so accept both wrapped and direct errors. */
export function sessionDeleteErrorKey(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (/another renderer|does not own|Main window access required/i.test(message)) {
    return 'settings.oriaCoreDelete.otherWindow';
  }
  if (
    /active session|session is active|queued session|compression.*(?:busy|progress)/i.test(message)
  ) {
    return 'settings.oriaCoreDelete.active';
  }
  if (/state\.db was upgraded by a newer Hermes|downgrading is unsupported/i.test(message)) {
    return 'settings.oriaCoreDelete.newer';
  }
  if (/database is locked|database is busy/i.test(message)) {
    return 'settings.oriaCoreDelete.busy';
  }
  if (/permission denied|read.?only database|access is denied/i.test(message)) {
    return 'settings.oriaCoreDelete.permission';
  }
  // Never expose raw gateway/SQLite errors, local paths, or IPC wrappers in the UI.
  return 'settings.oriaCoreDelete.unknown';
}

/** Compatibility helper for callers that need an immediate translation. */
export function sessionDeleteErrorMessage(cause: unknown, language = 'en'): string {
  return tLang(language, sessionDeleteErrorKey(cause));
}
