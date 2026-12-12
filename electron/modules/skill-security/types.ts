/**
 * Skill security scanning (gap closed vs WeSight's `skillSecurity`). A skill's body
 * is injected into the agent's system prompt, so a malicious SKILL.md / Claude
 * command is a real prompt-injection + dangerous-instruction surface. This module
 * statically scans skill content before injection. Concepts are inspired by
 * WeSight's scanner/rules/prompt-audit split; the rules here are New CC's own and
 * cover well-known attack patterns.
 */

export type SkillSecuritySeverity = 'critical' | 'warning' | 'info';

export type SkillSecurityCategory =
  | 'prompt-injection'
  | 'destructive-command'
  | 'credential-access'
  | 'exfiltration'
  | 'obfuscation';

/** Overall disposition derived from the worst finding. */
export type SkillSecurityVerdict = 'safe' | 'review' | 'block';

export interface SkillSecurityRule {
  id: string;
  category: SkillSecurityCategory;
  severity: SkillSecuritySeverity;
  /** Short human title for the finding. */
  title: string;
  /** What to do / why it matters. */
  hint: string;
  /** Non-global matcher run per line (no `g` flag — avoids lastIndex state). */
  pattern: RegExp;
}

export interface SkillSecurityFinding {
  ruleId: string;
  category: SkillSecurityCategory;
  severity: SkillSecuritySeverity;
  title: string;
  hint: string;
  /** The matched text, truncated for safe display. */
  evidence: string;
  /** 1-based line number of the match within the scanned text. */
  line: number;
}

export interface SkillSecurityReport {
  verdict: SkillSecurityVerdict;
  findings: SkillSecurityFinding[];
  /** Worst severity among findings, or null when clean. */
  maxSeverity: SkillSecuritySeverity | null;
}
