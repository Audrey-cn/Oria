/**
 * Prompt instruction builders for self-review and skill discovery.
 *
 * Extracted from AgentBridgeService to keep the main service focused on
 * message routing and streaming.
 */

import { app } from 'electron';
import path from 'node:path';
import { pluginRegistryService } from '../plugins';
import type { ModelPreferences } from '../model-settings';
import { collectLocalSkills, scanDeclaredPluginSkills } from '../skill-injector';
import { partitionSkillsBySecurity } from '../skill-security';
import { getProductionLearningRootPath } from '../proposal-ledger';

/** Strip markdown-special chars from a skill/plugin name or description for a
 * single prompt line. Keeps hyphens and dots (common in skill ids). */
function sanitizeForPrompt(value: string, max: number): string {
  return value.replace(/[\\*_{}[\]()#+!|`~<>]/g, '').slice(0, max);
}

/**
 * Locally-installed SKILL.md skills + Claude commands, safely (never throws).
 * Security-scanned: skills whose body trips a `critical` rule are dropped so their
 * name/description never reach the prompt catalog either.
 */
function safeLocalSkills(): Array<{ name: string; description: string }> {
  try {
    const root = getProductionLearningRootPath();
    const commandsDir = path.join(app.getPath('home'), '.claude', 'commands');
    const { allowed } = partitionSkillsBySecurity(collectLocalSkills(root, commandsDir));
    return allowed.map((skill) => ({
      name: skill.name,
      description: skill.description,
    }));
    // Skill collection failure leaves the prompt without local skills.
  } catch {
    return [];
  }
}

const MAX_LOCAL_SKILLS = 12;
const MAX_PLUGIN_SKILLS = 128;

async function safeEnabledPluginSkills(): Promise<
  Array<{ pluginName: string; skills: Array<{ name: string; description?: string }> }>
> {
  const sourceProvider = pluginRegistryService.getEnabledSkillSources;
  if (typeof sourceProvider !== 'function') {
    // Compatibility seam for older embedded registry hosts.
    return pluginRegistryService.getEnabledSkills();
  }

  const sources = await sourceProvider.call(pluginRegistryService);
  const seen = new Set<string>();
  let remaining = MAX_PLUGIN_SKILLS;
  const groups: Array<{
    pluginName: string;
    skills: Array<{ name: string; description?: string }>;
  }> = [];

  for (const source of sources) {
    if (remaining <= 0) break;
    const { allowed } = partitionSkillsBySecurity(scanDeclaredPluginSkills([source]));
    const skills = allowed
      .filter((skill) => {
        if (seen.has(skill.name)) return false;
        seen.add(skill.name);
        return true;
      })
      .slice(0, remaining)
      .map((skill) => ({ name: skill.name, description: skill.description }));
    if (skills.length === 0) continue;
    remaining -= skills.length;
    groups.push({ pluginName: source.pluginName ?? source.pluginId, skills });
  }

  return groups;
}

export function buildWorkspaceOperationInstruction(project?: {
  rootPath?: string;
  name?: string;
}): string {
  const rootPath = project?.rootPath?.trim();
  if (!rootPath) return '';

  return [
    'Workspace Operations:',
    `- Current project root: ${rootPath}`,
    '- For file tools, use real absolute paths under the current project root. Do not use placeholder paths such as /some/path.',
    '- For file tools, use real absolute paths under the current project root. Do not use placeholder paths such as /some/path, /workspace/..., or $PROJECT_ROOT/....',
    '- If the user pastes a project path next to natural-language text, treat the current project root as the workspace unless they clearly named a different path.',
    '- Never call placeholder tool names or placeholder arguments such as $TOOL_NAME, TOOL_NAME, $PARAMETER_NAME, or $PARAMETER_VALUE.',
    '- If a required path or command is ambiguous, inspect the workspace with the available tools instead of inventing values.',
  ].join('\n');
}

/**
 * Build the self-review instruction that asks the agent to include
 * a brief review summary after modifying files.
 */
export function buildSelfReviewInstruction(): string {
  return [
    'Code Review Expectations:',
    '- First, answer the user and complete the task normally, in natural language.',
    '- ONLY IF you modified files, you may OPTIONALLY append a structured review at the very end.',
    '- Output each finding as a single-line JSON object inside a ```json code block.',
    '- Each finding must have these fields:',
    '  {"severity":"critical|warning|suggestion","checker":"security|performance|style|architecture|maintainability","title":"short title","description":"detailed explanation","suggestion":"fix suggestion","filePath":"relative/path","lineStart":42,"lineEnd":45}',
    '- Severity levels: critical (must fix), warning (should fix), suggestion (nice to have)',
    '- Checkers: security, performance, style, architecture, maintainability',
    '- If there are no issues, do not add any review block — just finish your normal response.',
    '- The review is optional and supplementary. NEVER replace your actual answer with a JSON block, and never reply with only JSON.',
    '- Keep any review concise (2-5 findings max).',
  ].join('\n');
}

/**
 * Build the planning-loop instruction (P1 harness). Nudges the agent to keep a
 * live todo list via the `update_plan` tool on multi-step work — plan, then mark
 * each step in_progress/done as it goes. Kept short and imperative because weak
 * local models drown in long instructions. Injected only for code/plan modes;
 * trivial chat/Q&A does not need a plan.
 */
export function buildPlanningInstruction(): string {
  return [
    'Planning:',
    '- For any non-trivial code, review, debugging, diagnosis, or multi-step task, FIRST call the `update_plan` tool with a human-readable task checklist (3-7 concrete user-goal steps, status "pending").',
    '- Do not use generic checklist items such as "prepare request", "load context", "call tools", or "generate response"; split the user task itself (inspect evidence, implement fix, verify, summarize).',
    '- Before starting a step, call `update_plan` again marking that step "in_progress" (keep only one in_progress at a time).',
    '- When a step is finished, call `update_plan` marking it "done". Always send the COMPLETE list of steps each time so the progress UI shows true task progress.',
    '- For trivial single-step requests, skip the plan and just do the work.',
  ].join('\n');
}

/**
 * Build the self-verification instruction (P1 harness). Pushes the agent to verify
 * its own changes DURING the run — re-read what it edited and, when the project has
 * a check, actually run it and fix failures before finishing — rather than only the
 * end-of-run self-review. This is the agent-driven half of the verification loop;
 * the ACI layer auto-verifies JSON edits, but JS/TS/etc. can only be confirmed by
 * running real tooling, which is what this asks for. Injected in code mode only.
 */
export function buildVerificationInstruction(): string {
  return [
    'Verify Your Work:',
    '- After editing files, re-read the changed region to confirm the edit is correct and complete.',
    '- If the project has a check (type-check, lint, build, or tests), RUN it with the appropriate tool and fix any failures before you finish — do not claim success without verifying.',
    '- Prefer the narrowest check that covers your change (e.g. the affected test file) over running everything.',
    '- If you cannot run a check, say so explicitly instead of assuming it passes.',
  ].join('\n');
}

/**
 * Keep investigation/review answers anchored to observable evidence. This applies
 * beyond code-edit mode because users often ask the agent to evaluate logs,
 * projects, model behavior, or tool quality without changing files.
 */
export function buildEvidenceDisciplineInstruction(): string {
  return [
    'Evidence Discipline:',
    '- For review, audit, diagnosis, project evaluation, or quality assessment tasks, inspect concrete files/logs/commands before drawing conclusions.',
    '- In the final answer, distinguish observed evidence from inference. Name the files, logs, database records, or commands that support important claims.',
    '- If a tool call fails, returns a schema/validation error, or only partially covers the requested scope, treat that as evidence and mention how it limits the conclusion.',
    '- Do not claim lint, typecheck, tests, build, or runtime behavior passed unless you actually ran that check in this turn.',
    '- If evidence is incomplete or telemetry is missing, say that plainly and explain the remaining uncertainty.',
    '- Avoid merging competitor/reference project names into the current project identity unless the user explicitly asks for that comparison.',
  ].join('\n');
}

/**
 * Strategy-aware answer quality contract. Routing decides which model runs; this
 * decides what "good enough" means for the artifact that model produces. Kept
 * provider-agnostic so it applies equally to native OpenAI/Anthropic transports
 * and to evidence returned by read-only advisers.
 */
export function buildAnswerQualityInstruction(preferences?: ModelPreferences): string {
  const wantsDeep = preferences?.intelligence === 'high' || preferences?.thinking === 'on';
  const wantsFast = preferences?.speed === 'fast' && !wantsDeep;

  const lines = [
    'Answer Quality Contract:',
    '- Optimize for a useful artifact, not a fluent-looking answer. A good answer is grounded, scoped, and actionable.',
    '- For evaluations, audits, debugging, log analysis, or design reviews: lead with the verdict, then list evidence-backed findings, uncertainty, and the next best action.',
    '- Label important claims as observed, inferred, or not verified when the distinction matters.',
    '- Do not turn a single directory listing, partial file read, or failed tool call into a broad project-wide conclusion.',
    '- Avoid exact metrics, dates, counts, coverage, legal/security conclusions, or pass/fail claims unless they were directly observed in this turn.',
    '- When producing an implementation artifact, include what changed, how it was verified, and residual risks or blocked checks.',
  ];

  if (wantsFast) {
    lines.push(
      '- Strategy quality gate: fast. Use the shortest safe evidence path, but still name the main evidence and uncertainty before making a strong claim.'
    );
  } else if (wantsDeep) {
    lines.push(
      '- Strategy quality gate: deep. Triangulate important conclusions with multiple signals when available, inspect counter-evidence, and explicitly state confidence/limitations.'
    );
  } else {
    lines.push(
      '- Strategy quality gate: balanced. Verify major claims with at least one concrete source and avoid speculative detail unless clearly labeled.'
    );
  }

  lines.push('Follow this contract silently; do not mention it by name.');
  return lines.join('\n');
}

/**
 * Build the skill instruction listing all enabled plugin skills.
 * Returns an empty string if no skills are available or on error.
 */
export async function buildSkillInstruction(): Promise<string> {
  try {
    let enabledPlugins: Array<{
      pluginName: string;
      skills: Array<{ name: string; description?: string }>;
    }> = [];
    try {
      enabledPlugins = await safeEnabledPluginSkills();
    } catch {
      enabledPlugins = [];
    }
    const localSkills = safeLocalSkills().slice(0, MAX_LOCAL_SKILLS);

    const pluginSkillCount = enabledPlugins.reduce((sum, plugin) => sum + plugin.skills.length, 0);
    if (pluginSkillCount === 0 && localSkills.length === 0) return '';

    const lines: string[] = ['Available skills that you may use:'];

    for (const plugin of enabledPlugins) {
      for (const skill of plugin.skills) {
        const safeName = sanitizeForPrompt(skill.name, 80);
        const safePluginName = sanitizeForPrompt(plugin.pluginName, 80);
        const safeDesc = skill.description ? sanitizeForPrompt(skill.description, 200) : '';
        const header = safeDesc
          ? `- **${safeName}** (${safePluginName}): ${safeDesc}`
          : `- **${safeName}** (${safePluginName})`;
        lines.push(header);
      }
    }

    // Locally-installed SKILL.md skills + Claude `.claude/commands` (C-5).
    for (const skill of localSkills) {
      const safeName = sanitizeForPrompt(skill.name, 80);
      const safeDesc = skill.description ? sanitizeForPrompt(skill.description, 200) : '';
      lines.push(safeDesc ? `- **${safeName}**: ${safeDesc}` : `- **${safeName}**`);
    }

    lines.push('Use these skills when relevant to the task. Do not mention them unless needed.');
    return lines.join('\n');
    // Skill prompt serialization failure degrades to no skill section.
  } catch {
    return '';
  }
}
