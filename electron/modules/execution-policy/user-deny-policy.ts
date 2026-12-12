import type {
  CompiledUserDenyRule,
  ParsedCommand,
  PermissionDecision,
  UserDenyRule,
} from './types';

const compiledRuleCache = new WeakMap<readonly UserDenyRule[], readonly CompiledUserDenyRule[]>();

function normalizeLiteral(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
}

function normalizeRuleId(value: string): string {
  return value
    .normalize('NFKC')
    .trim()
    .toLocaleLowerCase('en-US')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function compileUserDenyRules(
  rules: readonly UserDenyRule[]
): readonly CompiledUserDenyRule[] {
  const cached = compiledRuleCache.get(rules);
  if (cached) return cached;
  const compiled = Object.freeze(
    rules
      .map((rule) =>
        Object.freeze({
          id: normalizeRuleId(rule.id),
          pattern: rule.pattern,
          normalizedPattern: normalizeLiteral(rule.pattern),
        })
      )
      .filter((rule) => rule.id.length > 0 && rule.normalizedPattern.length > 0)
  );
  compiledRuleCache.set(rules, compiled);
  return compiled;
}

export function matchUserDenyRule(
  command: ParsedCommand,
  rules: readonly UserDenyRule[] | readonly CompiledUserDenyRule[]
): PermissionDecision | null {
  const normalizedRules = rules.every((rule) => 'normalizedPattern' in rule)
    ? (rules as readonly CompiledUserDenyRule[])
    : compileUserDenyRules(rules as readonly UserDenyRule[]);
  const normalizedCommand = normalizeLiteral(command.display);
  const match = normalizedRules.find((rule) => normalizedCommand.includes(rule.normalizedPattern));
  if (!match) return null;
  return {
    decision: 'deny',
    ruleId: `user-deny.${match.id}`,
    risk: 'dangerous',
    reason: `Command matches user deny rule ${match.id}.`,
    decisionSource: 'user-deny',
    recoverable: false,
  };
}
