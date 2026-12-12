import { displayText } from '../../../shared/utils';

export function redactRunActivityText(value: unknown) {
  return displayText(value)
    .replace(/\b(Authorization\s*:\s*(?:Bearer|Basic))\s+[^\s,;]+/gi, '$1 [REDACTED]')
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~-]{8,}/gi, '$1 [REDACTED]')
    .replace(
      /(\B--(?:(?:[a-z0-9]+-)*(?:api-key|access-token|refresh-token|client-secret|secret-access-key|password|token|secret))(?:(?:\s+)|=))(["'])((?:\\.|(?!\2)[\s\S])*)\2/gi,
      (_match, prefix: string, quote: string) => `${prefix}${quote}[REDACTED]${quote}`
    )
    .replace(
      /(\B--(?:(?:[a-z0-9]+-)*(?:api-key|access-token|refresh-token|client-secret|secret-access-key|password|token|secret))(?:(?:\s+)|=))(?!["'])([^\s,;]+)/gi,
      (_match, prefix: string) => `${prefix}[REDACTED]`
    )
    .replace(
      /(?<![A-Za-z0-9_])(["']?)((?:[a-z0-9]+[_-])*(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret[_-]?access[_-]?key|password|token|secret))(?![A-Za-z0-9_])\1(\s*[:=]\s*)(["'])((?:\\.|(?!\4)[\s\S])*)\4/gi,
      (_match, keyQuote: string, name: string, separator: string, valueQuote: string) =>
        `${keyQuote}${name}${keyQuote}${separator}${valueQuote}[REDACTED]${valueQuote}`
    )
    .replace(
      /(?<![A-Za-z0-9_])(["']?)((?:[a-z0-9]+[_-])*(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret[_-]?access[_-]?key|password|token|secret))(?![A-Za-z0-9_])\1(\s*([:=])\s*)(?!["'])([^\s,;&}\]]+)/gi,
      (
        match,
        keyQuote: string,
        name: string,
        separator: string,
        assignment: string,
        secretValue: string
      ) =>
        shouldRedactUnquotedSecret(name, assignment, secretValue)
          ? `${keyQuote}${name}${keyQuote}${separator}[REDACTED]`
          : match
    )
    .replace(/([?&](?:api[_-]?key|access[_-]?token|token)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/\/(?:Users|home)\/[^/\s]+/g, '~')
    .replace(/[A-Za-z]:\\Users\\[^\\\s]+/gi, '~')
    .slice(0, 4000);
}

function shouldRedactUnquotedSecret(name: string, assignment: string, value: string) {
  if (assignment === '=') return true;
  const genericToken =
    /(?:^|[_-])token$/i.test(name) && !/(?:access|refresh)[_-]?token$/i.test(name);
  if (!genericToken) return true;
  if (/^(?:sk[-_]|gh[pousr]_|xox[baprs]-|eyJ)/i.test(value)) return true;
  return value.length >= 12 && /[A-Za-z]/.test(value) && /[0-9]/.test(value);
}
