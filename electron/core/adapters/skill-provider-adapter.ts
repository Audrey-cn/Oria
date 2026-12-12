import { app } from 'electron';
import path from 'node:path';
import type { SkillProvider, MatchedSkill } from '@oria/agent-core';
import { collectLocalSkills, matchSkills } from '../../modules/skill-injector';
import { partitionSkillsBySecurity } from '../../modules/skill-security';
import { getProductionLearningRootPath } from '../../modules/proposal-ledger';

/**
 * SkillProvider adapter — bridges the core's SkillProvider port to New CC's skill
 * subsystem: collect local SKILL.md + ~/.claude/commands, match by trigger
 * against the user message, drop security-blocked skills. Budget gating lives in
 * the core's `renderSkillInstruction`. Never throws (returns [] on error).
 */
export class SkillProviderAdapter implements SkillProvider {
  async getMatchedSkills(userMessage: string, _cwd?: string): Promise<MatchedSkill[]> {
    try {
      const root = getProductionLearningRootPath();
      const commandsDir = path.join(app.getPath('home'), '.claude', 'commands');
      const all = collectLocalSkills(root, commandsDir);
      const matched = matchSkills(all, userMessage);
      const { allowed } = partitionSkillsBySecurity(matched);
      return allowed.map((skill) => ({ name: skill.name, description: skill.description }));
      // Skill discovery failure is bounded to no matched skills.
    } catch {
      return [];
    }
  }
}
