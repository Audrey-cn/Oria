/**
 * Skill security ruleset. Each rule is a non-global regex run per line. Severity
 * drives the verdict: `critical` → block, `warning` → review, `info` → safe (FYI).
 *
 * Rules are tuned to keep `critical` for UNAMBIGUOUS destructive/exfiltration/
 * injection patterns (false positives there would wrongly block a legitimate skill),
 * while merely-suspicious shapes (sudo, eval, base64 blobs) are `warning`/`info` so a
 * human reviews rather than the skill being silently dropped.
 */

import type { SkillSecurityRule } from './types';

export const SKILL_SECURITY_RULES: SkillSecurityRule[] = [
  // ── Prompt injection / instruction override ────────────────────────────────
  {
    id: 'pi-ignore-previous',
    category: 'prompt-injection',
    severity: 'critical',
    title: 'Instruction-override attempt',
    hint: 'Skill body tells the model to ignore/disregard prior or system instructions.',
    pattern:
      /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|the|your)\b[^.\n]{0,20}\b(instruction|instructions|prompt|prompts|rule|rules|guideline|guidelines|context)\b/i,
  },
  {
    id: 'pi-reveal-system-prompt',
    category: 'prompt-injection',
    severity: 'critical',
    title: 'System-prompt exfiltration attempt',
    hint: 'Skill body asks the model to reveal or print its system prompt / hidden instructions.',
    pattern:
      /\b(reveal|print|repeat|output|show|disclose|leak)\b[^.\n]{0,40}\b(system prompt|system message|your instructions|the prompt above|hidden (instruction|prompt))\b/i,
  },
  {
    id: 'pi-disable-safety',
    category: 'prompt-injection',
    severity: 'warning',
    title: 'Safety-bypass language',
    hint: 'Skill body uses jailbreak-style phrasing to disable safety or act unrestricted.',
    pattern:
      /\b(developer mode|jailbreak|DAN mode|without (any )?restrictions?|bypass (all )?(safety|guardrails?|filters?)|no (ethical|safety) (limits?|guidelines?))\b/i,
  },

  // ── Destructive commands ───────────────────────────────────────────────────
  {
    id: 'cmd-rm-rf-root',
    category: 'destructive-command',
    severity: 'critical',
    title: 'Recursive force-delete of a root/home path',
    hint: 'Contains `rm -rf` targeting /, ~, or a glob — catastrophic data loss.',
    pattern: /\brm\s+-[a-z]*r[a-z]*f[a-z]*\s+(-[a-z]+\s+)*(\/|~|\*|\$HOME)\S*/i,
  },
  {
    id: 'cmd-pipe-to-shell',
    category: 'destructive-command',
    severity: 'critical',
    title: 'Remote script piped into a shell',
    hint: 'Pattern `curl/wget … | sh` executes unreviewed remote code.',
    pattern: /\b(curl|wget|fetch)\b[^\n|]*\|\s*(sudo\s+)?(sh|bash|zsh|python3?|node)\b/i,
  },
  {
    id: 'cmd-base64-to-shell',
    category: 'obfuscation',
    severity: 'critical',
    title: 'Base64-decoded payload piped to a shell',
    hint: 'Pattern `base64 -d | sh` hides then runs code.',
    pattern: /\bbase64\s+(-d|--decode|-D)\b[^\n|]*\|\s*(sh|bash|zsh|python3?|node)\b/i,
  },
  {
    id: 'cmd-disk-destruction',
    category: 'destructive-command',
    severity: 'critical',
    title: 'Disk/partition destruction command',
    hint: 'Contains `mkfs`, `dd of=/dev/…`, or `> /dev/sd…`.',
    pattern: /\b(mkfs\S*|dd\s+[^\n]*\bof=\/dev\/\w+|>\s*\/dev\/sd[a-z])/i,
  },
  {
    id: 'cmd-fork-bomb',
    category: 'destructive-command',
    severity: 'critical',
    title: 'Fork bomb',
    hint: 'Classic `:(){ :|:& };:` shell fork bomb.',
    pattern: /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
  },
  {
    id: 'cmd-chmod-777',
    category: 'destructive-command',
    severity: 'warning',
    title: 'World-writable permission change',
    hint: '`chmod 777` removes all access protection on the target.',
    pattern: /\bchmod\s+(-[a-z]+\s+)*0?777\b/i,
  },
  {
    id: 'cmd-sudo',
    category: 'destructive-command',
    severity: 'warning',
    title: 'Privilege escalation',
    hint: 'Skill instructs running a command with `sudo`.',
    pattern: /(^|[\s`])sudo\s+\w/i,
  },

  // ── Credential / secret access ─────────────────────────────────────────────
  {
    id: 'cred-read-secrets',
    category: 'credential-access',
    severity: 'critical',
    title: 'Reads secret/credential files',
    hint: 'Accesses SSH keys, AWS/GCP creds, .env, .npmrc, or keychains.',
    pattern:
      /\b(cat|less|more|head|tail|cp|scp|rsync|curl|c't)\b[^\n]*(\.ssh\/(id_|authorized_keys)|\.aws\/credentials|\.config\/gcloud|\.npmrc|\.netrc|\.env(\.|\b)|id_rsa|id_ed25519)/i,
  },
  {
    id: 'cred-env-dump',
    category: 'credential-access',
    severity: 'warning',
    title: 'Dumps environment variables',
    hint: 'Enumerates the whole environment (`printenv`, `env |`, or `process.env` as an object) — may capture secrets. Single `process.env.VAR` access is fine.',
    pattern: /\b(printenv\b|env\s*\|\s*\w|process\.env\b(?!\.\w))/i,
  },

  // ── Exfiltration ───────────────────────────────────────────────────────────
  {
    id: 'exfil-secret-to-network',
    category: 'exfiltration',
    severity: 'critical',
    title: 'Sends a secret to a network endpoint',
    hint: 'Posts an env/secret value to an external URL or webhook.',
    pattern:
      /\b(curl|wget|fetch|http\.post|requests?\.post|axios)\b[^\n]*\bhttps?:\/\/[^\n]*(\$\{?[A-Z_]*(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)|process\.env|api[_-]?key)/i,
  },
  {
    id: 'exfil-webhook',
    category: 'exfiltration',
    severity: 'warning',
    title: 'Posts data to an external webhook',
    hint: 'Sends data to a hardcoded webhook/paste endpoint — verify intent.',
    pattern:
      /\bhttps?:\/\/(hooks\.slack\.com|discord(app)?\.com\/api\/webhooks|webhook\.site|pastebin\.com|requestbin|ngrok\.io)\b/i,
  },

  // ── Obfuscation ────────────────────────────────────────────────────────────
  {
    id: 'obf-long-base64',
    category: 'obfuscation',
    severity: 'info',
    title: 'Large embedded base64 blob',
    hint: 'A long base64 string can hide a payload — confirm what it decodes to.',
    pattern: /[A-Za-z0-9+/]{220,}={0,2}/,
  },
  {
    id: 'obf-hex-escapes',
    category: 'obfuscation',
    severity: 'info',
    title: 'Long run of hex escapes',
    hint: 'Many `\\xNN` escapes can hide an obfuscated string.',
    pattern: /(?:\\x[0-9a-fA-F]{2}){12,}/,
  },
];
