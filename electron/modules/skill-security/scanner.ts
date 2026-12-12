/**
 * Pure skill-content security scanner. Runs the ruleset line-by-line over a skill's
 * description + body and derives a verdict. No I/O — fully unit-testable.
 */

import { SKILL_SECURITY_RULES } from './rules';
import type {
  SkillSecurityFinding,
  SkillSecurityReport,
  SkillSecurityRule,
  SkillSecuritySeverity,
  SkillSecurityVerdict,
} from './types';

export interface ScannableSkill {
  name?: string;
  description?: string;
  body: string;
}

const SEVERITY_RANK: Record<SkillSecuritySeverity, number> = {
  info: 1,
  warning: 2,
  critical: 3,
};

function truncateEvidence(match: string, max = 120): string {
  const collapsed = match.replace(/\s+/g, ' ').trim();
  return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed;
}

function verdictFor(maxSeverity: SkillSecuritySeverity | null): SkillSecurityVerdict {
  if (maxSeverity === 'critical') return 'block';
  if (maxSeverity === 'warning') return 'review';
  return 'safe';
}

/**
 * Scan a skill's content. Reports at most one finding per rule (first match), with
 * the offending line number, ordered by severity (worst first).
 */
export function scanSkillSecurity(
  skill: ScannableSkill,
  rules: readonly SkillSecurityRule[] = SKILL_SECURITY_RULES
): SkillSecurityReport {
  const text = [skill.description ?? '', skill.body ?? ''].filter(Boolean).join('\n');
  const lines = text.split('\n');

  const findings: SkillSecurityFinding[] = [];
  for (const rule of rules) {
    for (let i = 0; i < lines.length; i += 1) {
      const match = rule.pattern.exec(lines[i]);
      if (!match) continue;
      findings.push({
        ruleId: rule.id,
        category: rule.category,
        severity: rule.severity,
        title: rule.title,
        hint: rule.hint,
        evidence: truncateEvidence(match[0]),
        line: i + 1,
      });
      break; // one finding per rule is enough to flag
    }
  }

  findings.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || a.line - b.line);
  const maxSeverity = findings.length
    ? findings.reduce<SkillSecuritySeverity>(
        (worst, f) => (SEVERITY_RANK[f.severity] > SEVERITY_RANK[worst] ? f.severity : worst),
        'info'
      )
    : null;

  return { verdict: verdictFor(maxSeverity), findings, maxSeverity };
}

export interface SkillSecurityPartition<T> {
  /** Skills with verdict `safe` or `review` — allowed (review = allowed but flagged). */
  allowed: T[];
  /** Skills with verdict `block` — withheld from injection. */
  blocked: Array<{ skill: T; report: SkillSecurityReport }>;
  /** Reports keyed by skill index for any non-clean skill (review or block). */
  flagged: Array<{ skill: T; report: SkillSecurityReport }>;
}

/**
 * Partition skills by security verdict for the injection path: `block`-verdict skills
 * are withheld; `review`/`safe` pass through (review also surfaced in `flagged`).
 */
export function partitionSkillsBySecurity<T extends ScannableSkill>(
  skills: readonly T[],
  rules: readonly SkillSecurityRule[] = SKILL_SECURITY_RULES
): SkillSecurityPartition<T> {
  const allowed: T[] = [];
  const blocked: Array<{ skill: T; report: SkillSecurityReport }> = [];
  const flagged: Array<{ skill: T; report: SkillSecurityReport }> = [];
  for (const skill of skills) {
    const report = scanSkillSecurity(skill, rules);
    if (report.verdict !== 'safe') flagged.push({ skill, report });
    if (report.verdict === 'block') blocked.push({ skill, report });
    else allowed.push(skill);
  }
  return { allowed, blocked, flagged };
}
