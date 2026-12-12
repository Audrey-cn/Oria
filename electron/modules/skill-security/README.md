# Skill Security

## Responsibility

Statically scan skill content (SKILL.md bodies, Claude commands) for dangerous
patterns **before it is injected into the agent's system prompt**. A skill body is
injected verbatim, so a malicious or compromised skill is a real prompt-injection and
dangerous-instruction surface. Concepts are inspired by WeSight's `skillSecurity`
(scanner / rules / prompt-audit split); the rules here are Oria's own.

## Non-Goals

- Does not execute or sandbox skills (it is a static text scan).
- Does not render UI; callers decide how to surface findings.
- Not a guarantee — a determined attacker can phrase around regex rules. It raises the
  bar and catches the well-known patterns; tool approval + the workspace contract
  remain the runtime backstop.

## Public Entry

- `index.ts` — `scanSkillSecurity`, `partitionSkillsBySecurity`, `SKILL_SECURITY_RULES`, types.

## Model

- **Rules** (`rules.ts`) — each a non-global regex with a `category` and `severity`.
  Categories: `prompt-injection`, `destructive-command`, `credential-access`,
  `exfiltration`, `obfuscation`.
- **Scanner** (`scanner.ts`) — runs the ruleset line-by-line, one finding per rule
  (first match, with line number + truncated evidence), and derives a verdict.

## Severity → Verdict

| worst severity | verdict  | injection behavior                |
| -------------- | -------- | --------------------------------- |
| `critical`     | `block`  | withheld from the prompt          |
| `warning`      | `review` | injected, but flagged for a human |
| `info` / none  | `safe`   | injected                          |

`critical` is reserved for UNAMBIGUOUS destructive/exfiltration/injection patterns
(false positives there would wrongly drop a legitimate skill). Merely-suspicious
shapes (`sudo`, `chmod 777`, env dumps, base64 blobs) are `warning`/`info` so a human
reviews instead of the skill being silently dropped.

## Wiring

Block-verdict skills are withheld at the two injection points:

- `skill-injector/skillScanner.ts` `buildSkillInstruction` — the matched skill
  **bodies** (highest-risk surface). Blocked skills are logged and skipped.
- `agent-bridge/instructions.ts` `safeLocalSkills` — the prompt **catalog**
  (name/description). Full bodies are scanned before reducing to name/description, so a
  blocked skill never appears in the catalog either.

Listing/matching (`skill:list`, `skill:match`) is unchanged; only prompt injection is
gated. A future UI can call `scanSkillSecurity` to show a "quarantined skills" view.
