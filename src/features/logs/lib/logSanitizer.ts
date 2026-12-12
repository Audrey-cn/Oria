export interface SanitizationResult {
  sanitized: string;
  redactionCount: number;
}

const REDACTED = '[redacted]';
const HOME_PATH =
  /(?:[A-Z]:[\\/]+(?:Users|Documents and Settings)[\\/]+|[\\/](?:Users|home|var\/home)[\\/])([^\r\n\\/"'<>|:;?&#,\x60]+?)(?=[\\/"'<>|:;?&#,\x60\r\n]|\s*$)|(?:\/root|~)(?=[\\/])/gi;
const CREDENTIAL_FIELD =
  /((?<![\w.-])["']?[\w.-]{0,80}(?:(?:api|access|signing)[ _-]?key|token|secret|pass(?:word|wd|phrase)|credential|authorization|cookie|private[ _-]?key|user[ _-]?name|home(?:[ _-]?(?:dir(?:ectory)?|path))?)[\w.-]{0,80}["']?[ \t]*[:=][ \t]*)(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\[redacted\]|[^\r\n&,;}\]]+)/gi;
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=%-]+/gi,
  /\b(?:sk-[\w-]+|(?:ghp|gho|ghu|ghs|ghr|github_pat)_[\w-]+|AIza[\w-]{35}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[\w-]+)\b/g,
  /\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/g,
  /\b(?=[A-Za-z0-9_-]*[A-Z0-9])[A-Za-z0-9_-]{32,}\b/g,
];

export function sanitizeLogContent(
  text: string,
  sensitiveValues: readonly (string | undefined)[] = []
): SanitizationResult {
  let redactionCount = 0;
  const redact = () => {
    redactionCount += 1;
    return REDACTED;
  };
  // Normalize encoded credentials and paths before matching. Keep malformed escapes literal.
  let sanitized = text.replace(/(?:%[a-f\d]{2})+/gi, (encoded) => {
    try {
      return decodeURIComponent(encoded);
    } catch {
      return encoded;
    }
  });
  const usernames = new Set<string>();
  const rememberUsername = (username: string | undefined) => {
    if (username?.trim()) {
      usernames.add(username.trim());
      usernames.add(username.trim().split(/\s+/)[0]);
    }
  };
  for (const value of sensitiveValues) {
    if (!value) continue;
    for (const [, username] of value.matchAll(HOME_PATH)) rememberUsername(username);
  }
  sanitized = sanitized.replace(HOME_PATH, (path, username: string | undefined) => {
    rememberUsername(username);
    // Remove the home root here. The suffix is removed separately to cover spaces.
    return path.endsWith('~') ? '~' : redact();
  });
  // A home path can contain spaces and can be escaped inside JSON or a Windows log.
  sanitized = sanitized.replace(/(?:\[redacted\]|~)[\\/]+[^\r\n"'<>|?&#,\x60]*/g, (path) => {
    return path.startsWith('~') ? redact() : REDACTED;
  });
  sanitized = sanitized
    .replace(/(\b[a-z][\w+.-]*:\/\/)[^\s/"'<>]+@/gi, (_match, scheme) => scheme + redact() + '@')
    .replace(/(\b(?:set-)?cookie:[ \t]*)[^\r\n]+/gi, (_match, field) => field + redact())
    .replace(CREDENTIAL_FIELD, (_match, prefix: string) => prefix + redact());

  for (const pattern of SECRET_PATTERNS) sanitized = sanitized.replace(pattern, redact);
  for (const value of sensitiveValues) {
    if (value) sanitized = sanitized.replaceAll(value, redact);
  }
  for (const username of usernames) {
    const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    sanitized = sanitized.replace(
      new RegExp('(?<![\\p{L}\\p{N}_])' + escaped + '(?![\\p{L}\\p{N}_])', 'giu'),
      redact
    );
  }
  return { sanitized, redactionCount };
}

export function extractDiagnosticLogs(logText: string, limit = 50): string {
  return logText
    .split(/\r?\n/)
    .filter((line) => /^\[[^\]\r\n]+\]\s+\[(?:WARN(?:ING)?|ERROR|FATAL|CRITICAL)\s*\]/i.test(line))
    .slice(-limit)
    .join('\n');
}

export function buildDiagnosticReport(
  logs: string | undefined,
  appVersion = 'unknown',
  platform = 'unknown',
  selfCheckSummary?: string,
  sensitiveValues?: readonly (string | undefined)[]
): string {
  // Scrub before filtering so multiline secrets never become independent log entries.
  const scrub = (text: string) => sanitizeLogContent(text, sensitiveValues).sanitized;
  const logLines = logs === undefined ? undefined : extractDiagnosticLogs(scrub(logs));
  return [
    '## Oria Diagnostic Report',
    'Timestamp: ' + new Date().toISOString(),
    'App Version: ' + scrub(appVersion),
    'OS: ' + scrub(platform),
    ...(selfCheckSummary ? ['', '### System self-check', scrub(selfCheckSummary)] : []),
    '',
    '### Recent Warn/Error Logs',
    '',
    // Indent logs to keep their contents literal in GitHub Markdown.
    logLines === undefined
      ? '(application logs unavailable)'
      : logLines
        ? logLines
            .split('\n')
            .map((line) => '    ' + line)
            .join('\n')
        : '(no warn/error logs)',
  ].join('\n');
}
