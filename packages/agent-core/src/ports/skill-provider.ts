/**
 * SkillProvider port — supplies skills whose triggers match the user's message,
 * to be injected into the turn's system prompt. The Electron adapter wraps New
 * CC's skill subsystem; this port keeps the loop pure (no filesystem/Electron).
 *
 * `renderSkillInstruction` budget-gates safe discovery metadata. Full bodies
 * are deliberately deferred to the model-visible `skill.load` action.
 */

export interface MatchedSkill {
  name?: string;
  description?: string;
  /** Kept for adapter compatibility; never rendered during discovery. */
  body?: string;
}

export interface SkillProvider {
  /**
   * Skills whose triggers match the user message. Must never throw — return []
   * on any error so a turn never fails because skill resolution failed.
   */
  getMatchedSkills(userMessage: string, cwd?: string): Promise<MatchedSkill[]>;
}

export const DEFAULT_SKILL_BUDGET_BYTES = 8_000;

export interface RenderedSkills {
  /** Injection text to append to the system prompt ('' when nothing fits). */
  text: string;
  /** Number of skills actually included. */
  included: number;
  /** Number dropped for lacking a name or exceeding the metadata budget. */
  dropped: number;
}

export function renderSkillInstruction(
  skills: readonly MatchedSkill[],
  maxBytes: number = DEFAULT_SKILL_BUDGET_BYTES
): RenderedSkills {
  const sections: string[] = [];
  let used = 0;
  let included = 0;
  let dropped = 0;

  for (const skill of skills) {
    const name = (skill.name ?? '').trim();
    if (!name) {
      dropped += 1;
      continue;
    }
    const description = (skill.description ?? '').trim();
    const section = description ? `- ${name}: ${description}` : `- ${name}`;
    // +2 accounts for the blank-line join between sections.
    if (used + section.length + 2 > maxBytes && included > 0) {
      dropped += 1;
      continue;
    }
    sections.push(section);
    used += section.length + 2;
    included += 1;
  }

  if (sections.length === 0) {
    return { text: '', included: 0, dropped };
  }
  return {
    text:
      `\n\n---\n# Matched Skills\n${sections.join('\n')}` +
      '\nUse the skill.load tool to load a skill body before following its instructions.',
    included,
    dropped,
  };
}
