import { describe, it, expect } from 'vitest';
import {
  PRESET_AGENTS,
  listPresetAgents,
  getPresetAgent,
  buildPresetInstruction,
} from '@electron/modules/preset-agents';

describe('preset agents catalog', () => {
  it('has unique ids and well-formed entries', () => {
    const ids = PRESET_AGENTS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const preset of PRESET_AGENTS) {
      expect(preset.id).toMatch(/^[a-z-]+$/);
      expect(preset.name.length).toBeGreaterThan(0);
      expect(preset.persona.length).toBeGreaterThan(20);
      expect(['chat', 'code', 'plan', 'side-chat']).toContain(preset.mode);
    }
  });

  it('includes the core coding personas', () => {
    const ids = PRESET_AGENTS.map((p) => p.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'code-reviewer',
        'test-writer',
        'refactorer',
        'debugger',
        'architect',
      ])
    );
  });

  it('the architect preset defaults to plan mode', () => {
    expect(getPresetAgent('architect')?.mode).toBe('plan');
  });
});

describe('listPresetAgents', () => {
  it('returns summaries without the (long) persona text', () => {
    const summaries = listPresetAgents();
    expect(summaries).toHaveLength(PRESET_AGENTS.length);
    for (const summary of summaries) {
      expect(summary).not.toHaveProperty('persona');
      expect(summary).toHaveProperty('name');
      expect(summary).toHaveProperty('mode');
    }
  });
});

describe('buildPresetInstruction', () => {
  it('renders the persona for a known id', () => {
    const text = buildPresetInstruction('code-reviewer');
    expect(text).toContain('Code Reviewer');
    expect(text).toMatch(/do not modify files/i);
    expect(text).toMatch(/review/i);
  });

  it('returns empty string for unknown or missing id', () => {
    expect(buildPresetInstruction('nope')).toBe('');
    expect(buildPresetInstruction(undefined)).toBe('');
    expect(buildPresetInstruction('')).toBe('');
  });
});
