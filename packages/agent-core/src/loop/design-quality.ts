/**
 * design-quality — a lightweight, AST-free craft linter for frontend files.
 *
 * Original New CC implementation. Regex-based detection of common frontend
 * accessibility / maintainability smells, run post-write so the agent gets
 * inline feedback and can self-correct. Conservative by design: only flags
 * high-signal patterns to avoid noise. Not a substitute for a real linter.
 */

export type DesignSeverity = 'info' | 'warn';

export interface DesignFinding {
  rule: string;
  severity: DesignSeverity;
  message: string;
  line?: number;
}

const FRONTEND_EXT = /\.(html?|css|scss|less|jsx|tsx|vue|svelte)$/i;
const MARKUP_EXT = /\.(html?|jsx|tsx|vue|svelte)$/i;
const STYLE_EXT = /\.(css|scss|less)$/i;

export function isFrontendFile(filePath: string): boolean {
  return FRONTEND_EXT.test(filePath.trim());
}

interface Rule {
  rule: string;
  severity: DesignSeverity;
  /** Matches a single line; capture-free. Global flag added internally. */
  test: RegExp;
  message: string;
  /** Optional guard so a line can be exempted (e.g. already has the attr). */
  skip?: RegExp;
  scope: 'markup' | 'style';
}

const RULES: Rule[] = [
  {
    rule: 'img-missing-alt',
    severity: 'warn',
    scope: 'markup',
    test: /<img\b(?![^>]*\balt=)[^>]*>/i,
    message: '<img> without an alt attribute — add alt text (empty alt="" for decorative images).',
  },
  {
    rule: 'anchor-missing-href',
    severity: 'warn',
    scope: 'markup',
    test: /<a\b(?![^>]*\bhref=)[^>]*>/i,
    message: '<a> without href — use a <button> for actions, or add a real href for navigation.',
  },
  {
    rule: 'clickable-non-interactive',
    severity: 'warn',
    scope: 'markup',
    test: /<(div|span)\b[^>]*\bonClick=/i,
    skip: /\brole=/i,
    message:
      'onClick on a <div>/<span> without a role — use a <button>, or add role + keyboard handling for accessibility.',
  },
  {
    rule: 'positive-tabindex',
    severity: 'warn',
    scope: 'markup',
    test: /\btabindex=["']?\s*[1-9]/i,
    message: 'Positive tabindex disrupts natural focus order — prefer tabindex="0" or DOM order.',
  },
  {
    rule: 'inline-style',
    severity: 'info',
    scope: 'markup',
    test: /\bstyle=\{?["'{]/i,
    message: 'Inline style — prefer classes/design tokens for consistency and theming.',
  },
  {
    rule: 'css-important',
    severity: 'info',
    scope: 'style',
    test: /!important/i,
    message: '!important fights the cascade — prefer increasing specificity or restructuring.',
  },
];

export function detectDesignIssues(filePath: string, content: string): DesignFinding[] {
  if (!isFrontendFile(filePath) || !content) return [];
  const isMarkup = MARKUP_EXT.test(filePath);
  const isStyle = STYLE_EXT.test(filePath);
  const lines = content.split('\n');
  const findings: DesignFinding[] = [];

  for (const rule of RULES) {
    if (rule.scope === 'markup' && !isMarkup) continue;
    if (rule.scope === 'style' && !isStyle) continue;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (rule.skip && rule.skip.test(line)) continue;
      if (rule.test.test(line)) {
        findings.push({
          rule: rule.rule,
          severity: rule.severity,
          message: rule.message,
          line: i + 1,
        });
      }
    }
  }
  return findings;
}

export function renderDesignFindings(filePath: string, findings: readonly DesignFinding[]): string {
  if (findings.length === 0) return '';
  const lines = findings.map(
    (f) => `- [${f.severity}] line ${f.line ?? '?'}: ${f.message} (${f.rule})`
  );
  return (
    `[design-quality] ${findings.length} issue(s) detected in ${filePath}. ` +
    `Consider fixing before continuing:\n${lines.join('\n')}`
  );
}
