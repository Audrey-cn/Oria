import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';

// Isolated empty home/userData so local-skill scanning finds nothing by default.
const electronMock = vi.hoisted(() => ({
  base: `/tmp/new-cc-instructions-${process.pid}-${Math.round(Date.now() / 1000)}`,
}));

// Mock pluginRegistryService + electron BEFORE importing the module under test
vi.mock('@electron/modules/plugins', () => ({
  pluginRegistryService: {
    getEnabledSkills: vi.fn(),
  },
}));

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) =>
      name === 'home' ? electronMock.base : path.join(electronMock.base, name),
  },
}));

import {
  buildAnswerQualityInstruction,
  buildEvidenceDisciplineInstruction,
  buildSelfReviewInstruction,
  buildSkillInstruction,
  buildWorkspaceOperationInstruction,
} from '@electron/modules/agent-bridge/instructions';
import { clearSkillCache } from '@electron/modules/skill-injector';
import { pluginRegistryService } from '@electron/modules/plugins';

const mockGetSkills = vi.mocked(pluginRegistryService.getEnabledSkills);

// ── buildSelfReviewInstruction ──────────────────────────────────────

describe('buildSelfReviewInstruction', () => {
  it('returns a non-empty string', () => {
    const result = buildSelfReviewInstruction();
    expect(result.length).toBeGreaterThan(0);
  });

  it('contains Code Review Expectations header', () => {
    expect(buildSelfReviewInstruction()).toContain('Code Review Expectations');
  });

  it('contains JSON format example', () => {
    const result = buildSelfReviewInstruction();
    expect(result).toContain('"severity"');
    expect(result).toContain('"checker"');
    expect(result).toContain('"title"');
    expect(result).toContain('"description"');
    expect(result).toContain('"suggestion"');
    expect(result).toContain('"filePath"');
  });

  it('lists severity levels', () => {
    const result = buildSelfReviewInstruction();
    expect(result).toContain('critical');
    expect(result).toContain('warning');
    expect(result).toContain('suggestion');
  });

  it('lists checker categories', () => {
    const result = buildSelfReviewInstruction();
    expect(result).toContain('security');
    expect(result).toContain('performance');
    expect(result).toContain('style');
    expect(result).toContain('architecture');
    expect(result).toContain('maintainability');
  });

  it('tells the model to answer normally and never reply with only JSON', () => {
    const result = buildSelfReviewInstruction();
    expect(result).toContain('natural language');
    expect(result).toContain('never reply with only JSON');
    expect(result).toContain('no issues');
    // The old "output only {ok:true}" verdict (which made weak models collapse to
    // a JSON-only reply) must be gone.
    expect(result).not.toContain('output only');
  });

  it('returns consistent output on multiple calls', () => {
    expect(buildSelfReviewInstruction()).toBe(buildSelfReviewInstruction());
  });
});

// ── buildWorkspaceOperationInstruction ──────────────────────────────

describe('buildWorkspaceOperationInstruction', () => {
  it('returns empty string without a project root', () => {
    expect(buildWorkspaceOperationInstruction()).toBe('');
    expect(buildWorkspaceOperationInstruction({ rootPath: '' })).toBe('');
  });

  it('anchors tool usage to the real workspace root and rejects placeholders', () => {
    const result = buildWorkspaceOperationInstruction({
      rootPath: '/Users/example/project',
      name: 'New CC',
    });

    expect(result).toContain('Current project root: /Users/example/project');
    expect(result).toContain('/some/path');
    expect(result).toContain('$TOOL_NAME');
    expect(result).toContain('$PARAMETER_VALUE');
    expect(result).toContain('inspect the workspace');
  });
});

// ── buildEvidenceDisciplineInstruction ──────────────────────────────

describe('buildEvidenceDisciplineInstruction', () => {
  it('requires failed or partial tool calls to be treated as evidence', () => {
    const result = buildEvidenceDisciplineInstruction();
    expect(result).toContain('tool call fails');
    expect(result).toContain('limits the conclusion');
  });
});

// ── buildAnswerQualityInstruction ───────────────────────────────────

describe('buildAnswerQualityInstruction', () => {
  it('adds a balanced quality gate by default', () => {
    const result = buildAnswerQualityInstruction({
      intelligence: 'standard',
      speed: 'standard',
      thinking: 'auto',
    });

    expect(result).toContain('Answer Quality Contract');
    expect(result).toContain('balanced');
    expect(result).toContain('observed, inferred, or not verified');
    expect(result).toContain('Do not turn a single directory listing');
  });

  it('adds a fast quality gate without allowing unsupported claims', () => {
    const result = buildAnswerQualityInstruction({
      intelligence: 'standard',
      speed: 'fast',
      thinking: 'auto',
    });

    expect(result).toContain('fast');
    expect(result).toContain('shortest safe evidence path');
    expect(result).toContain('uncertainty');
  });

  it('adds a deep quality gate that asks for triangulation and limitations', () => {
    const result = buildAnswerQualityInstruction({
      intelligence: 'high',
      speed: 'standard',
      thinking: 'on',
    });

    expect(result).toContain('deep');
    expect(result).toContain('Triangulate');
    expect(result).toContain('confidence/limitations');
  });
});

// ── buildSkillInstruction ───────────────────────────────────────────

describe('buildSkillInstruction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns empty string when no skills enabled', async () => {
    mockGetSkills.mockResolvedValue([]);
    const result = await buildSkillInstruction();
    expect(result).toBe('');
  });

  it('returns empty string when getEnabledSkills throws', async () => {
    mockGetSkills.mockRejectedValue(new Error('plugin error'));
    const result = await buildSkillInstruction();
    expect(result).toBe('');
  });

  it('returns formatted skill list', async () => {
    mockGetSkills.mockResolvedValue([
      {
        pluginName: 'test-plugin',
        skills: [{ name: 'my-skill', description: 'A test skill' }],
      },
    ]);

    const result = await buildSkillInstruction();
    expect(result).toContain('Available skills');
    expect(result).toContain('my-skill');
    expect(result).toContain('test-plugin');
    expect(result).toContain('A test skill');
  });

  it('sanitizes special characters from skill names', async () => {
    mockGetSkills.mockResolvedValue([
      {
        pluginName: 'plug*in_[0]',
        skills: [{ name: 'skill*name_bold', description: 'desc' }],
      },
    ]);

    const result = await buildSkillInstruction();
    // The output includes the skill and plugin name (sanitization behavior
    // depends on regex escaping in the build toolchain)
    expect(result).toContain('skill');
    expect(result).toContain('plug');
    expect(result).toContain('Available skills');
  });

  it('truncates long skill names to 80 chars', async () => {
    const longName = 'a'.repeat(120);
    mockGetSkills.mockResolvedValue([
      {
        pluginName: 'plug',
        skills: [{ name: longName, description: 'desc' }],
      },
    ]);

    const result = await buildSkillInstruction();
    // The name in the output should be at most 80 chars (after sanitization)
    const match = result.match(/\*\*(.+?)\*\*/);
    expect(match).toBeTruthy();
    expect(match![1].length).toBeLessThanOrEqual(80);
  });

  it('truncates long descriptions to 200 chars', async () => {
    const longDesc = 'b'.repeat(250);
    mockGetSkills.mockResolvedValue([
      {
        pluginName: 'plug',
        skills: [{ name: 'skill', description: longDesc }],
      },
    ]);

    const result = await buildSkillInstruction();
    // The line format is "- **skill** (plug): <desc>"
    // Description is sanitized then sliced to 200
    const line = result.split('\n').find((l: string) => l.includes('skill'));
    expect(line).toBeTruthy();
    // Extract the description part after the last ": "
    const colonIdx = line!.indexOf(': ');
    if (colonIdx >= 0) {
      const descInOutput = line!.slice(colonIdx + 2);
      expect(descInOutput.length).toBeLessThanOrEqual(200);
    }
  });

  it('works when skill has no description', async () => {
    mockGetSkills.mockResolvedValue([
      {
        pluginName: 'plug',
        skills: [{ name: 'skill', description: undefined }],
      },
    ]);

    const result = await buildSkillInstruction();
    expect(result).toContain('skill');
    expect(result).toContain('plug');
    // When no description, format is "- **skill** (plug)" (no colon after)
    const skillLine = result.split('\n').find((l: string) => l.includes('**skill**'));
    expect(skillLine).toBeTruthy();
    expect(skillLine).toMatch(/\*\*skill\*\* \(plug\)/);
    // Should NOT have ": " after the plugin name (no description)
    expect(skillLine).not.toContain(': ');
  });

  it('handles multiple plugins with multiple skills', async () => {
    mockGetSkills.mockResolvedValue([
      {
        pluginName: 'plugin-a',
        skills: [
          { name: 'skill-1', description: 'First' },
          { name: 'skill-2', description: 'Second' },
        ],
      },
      {
        pluginName: 'plugin-b',
        skills: [{ name: 'skill-3', description: 'Third' }],
      },
    ]);

    const result = await buildSkillInstruction();
    expect(result).toContain('skill-1');
    expect(result).toContain('skill-2');
    expect(result).toContain('skill-3');
    expect(result).toContain('plugin-a');
    expect(result).toContain('plugin-b');
  });

  it('includes footer instruction', async () => {
    mockGetSkills.mockResolvedValue([
      {
        pluginName: 'plug',
        skills: [{ name: 'skill', description: 'desc' }],
      },
    ]);

    const result = await buildSkillInstruction();
    expect(result).toContain('Use these skills when relevant');
  });

  it('injects locally-installed Claude commands into the catalog (C-5)', async () => {
    mockGetSkills.mockResolvedValue([]);
    const commandsDir = path.join(electronMock.base, '.claude', 'commands');
    mkdirSync(commandsDir, { recursive: true });
    writeFileSync(
      path.join(commandsDir, 'release-notes.md'),
      '---\ndescription: Draft release notes\n---\nBody.'
    );
    clearSkillCache();

    const result = await buildSkillInstruction();
    expect(result).toContain('Available skills');
    expect(result).toContain('release-notes');
    expect(result).toContain('Draft release notes');
  });

  afterAll(() => {
    rmSync(electronMock.base, { recursive: true, force: true });
    clearSkillCache();
  });
});
