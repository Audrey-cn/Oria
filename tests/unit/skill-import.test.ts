import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { describeSkill, parseSkillFrontmatter } from '@electron/services/skillMetadata';
import { scanClaudeCommands, clearSkillCache } from '@electron/modules/skill-injector';

describe('skillMetadata', () => {
  it('splits frontmatter from body and parses key/value lines', () => {
    const { frontmatter, body } = parseSkillFrontmatter(
      '---\ndescription: Do a thing\nargument-hint: [file]\n---\nRun $ARGUMENTS now.'
    );
    expect(frontmatter.description).toBe('Do a thing');
    expect(frontmatter['argument-hint']).toBe('[file]');
    expect(body.trim()).toBe('Run $ARGUMENTS now.');
  });

  it('handles content without frontmatter', () => {
    const { frontmatter, body } = parseSkillFrontmatter('# Heading\n\nText.');
    expect(frontmatter).toEqual({});
    expect(body).toContain('# Heading');
  });

  it('derives description from frontmatter, else first meaningful line', () => {
    expect(describeSkill('x', '---\ndescription: From FM\n---\n# Title\nbody').description).toBe(
      'From FM'
    );
    expect(describeSkill('x', '# Title line\n\nmore').description).toBe('Title line');
    expect(describeSkill('fallback-name', '   \n\n').description).toBe('fallback-name');
  });

  it('collects tags from frontmatter tags/triggers and the first heading', () => {
    const { tags } = describeSkill('x', '---\ntags: A, B\ntriggers: deploy, ship\n---\n# Release');
    expect(tags).toEqual(expect.arrayContaining(['a', 'b', 'deploy', 'ship', 'release']));
  });
});

describe('scanClaudeCommands', () => {
  const root = path.join(
    '/tmp',
    `newcc-claude-cmds-${process.pid}-${Math.round(Date.now() / 1000)}`
  );

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    clearSkillCache();
  });

  it('discovers *.md command files and namespaces subdirectories', () => {
    mkdirSync(path.join(root, 'frontend'), { recursive: true });
    writeFileSync(
      path.join(root, 'review.md'),
      '---\ndescription: Review the diff\n---\nReview $ARGUMENTS'
    );
    writeFileSync(path.join(root, 'frontend', 'component.md'), '# Build a component\n\nDo it.');
    // Empty body → skipped.
    writeFileSync(path.join(root, 'empty.md'), '---\ndescription: nothing\n---\n');

    clearSkillCache();
    const skills = scanClaudeCommands(root);
    const byName = Object.fromEntries(skills.map((s) => [s.name, s]));

    expect(byName.review).toBeTruthy();
    expect(byName.review.description).toBe('Review the diff');
    expect(byName.review.triggers).toContain('review');

    expect(byName['frontend/component']).toBeTruthy();
    expect(byName['frontend/component'].description).toBe('Build a component');

    expect(byName.empty).toBeUndefined();
  });

  it('returns an empty list for a missing directory', () => {
    clearSkillCache();
    expect(scanClaudeCommands(path.join(root, 'does-not-exist'))).toEqual([]);
  });
});
