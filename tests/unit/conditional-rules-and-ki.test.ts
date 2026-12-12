import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  discoverConditionalRules,
  matchConditionalRulesForPaths,
  MAX_RULE_FILE_BYTES,
  type ConditionalRule,
} from '@electron/modules/context-engine/conditional-rules';
import {
  buildKnowledgeItemsWithProvenance,
  type MemoryItemWithProvenance,
} from '@electron/modules/memory/retrieval';

const tempRoots: string[] = [];

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function makeWorkspace(files: Record<string, string> = {}): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'oria-rules-'));
  tempRoots.push(root);
  for (const [relativePath, content] of Object.entries(files)) {
    const fullPath = path.join(root, relativePath);
    await mkdir(path.dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content, 'utf8');
  }
  return root;
}

function rule(source: string, globs: string[], alwaysApply = false): ConditionalRule {
  return {
    source,
    absolutePath: `/workspace/${source}`,
    globs,
    alwaysApply,
    content: `${source} body`,
  };
}

describe('discoverConditionalRules', () => {
  it('returns an empty list when .oria/rules is missing', async () => {
    const root = await makeWorkspace();
    await expect(discoverConditionalRules(root)).resolves.toEqual([]);
  });

  it('parses YAML frontmatter globs arrays and alwaysApply', async () => {
    const root = await makeWorkspace({
      '.oria/rules/react.md': [
        '---',
        'globs:',
        '  - "src/**/*.tsx"',
        '  - "*.py"',
        'alwaysApply: false',
        '---',
        'Use React function components.',
      ].join('\n'),
      '.oria/rules/always.md': [
        '---',
        'globs: "*.ts"',
        'alwaysApply: true',
        '---',
        'Always include copyright headers.',
      ].join('\n'),
    });

    const rules = await discoverConditionalRules(root);
    const reactRule = rules.find((item) => item.source.endsWith('react.md'));
    const alwaysRule = rules.find((item) => item.source.endsWith('always.md'));

    expect(rules).toHaveLength(2);
    expect(rules.map((item) => item.source)).toEqual([
      path.join('.oria', 'rules', 'always.md'),
      path.join('.oria', 'rules', 'react.md'),
    ]);
    expect(reactRule).toMatchObject({
      globs: ['src/**/*.tsx', '*.py'],
      alwaysApply: false,
      content: 'Use React function components.',
    });
    expect(alwaysRule).toMatchObject({
      globs: ['*.ts'],
      alwaysApply: true,
      content: 'Always include copyright headers.',
    });
  });

  it('keeps files without frontmatter always-on and strips a frontmatter body', async () => {
    const root = await makeWorkspace({
      '.oria/rules/plain.md': 'Prefer small, focused commits.',
    });

    const [plainRule] = await discoverConditionalRules(root);
    expect(plainRule).toMatchObject({
      globs: [],
      alwaysApply: true,
      content: 'Prefer small, focused commits.',
    });
  });

  it('skips oversized rule files', async () => {
    const root = await makeWorkspace({
      '.oria/rules/huge.md': 'x'.repeat(MAX_RULE_FILE_BYTES + 1),
      '.oria/rules/ok.md': '---\nglobs: "*.ts"\n---\nSmall rule.',
    });

    const rules = await discoverConditionalRules(root);
    expect(rules.map((item) => path.basename(item.source))).toEqual(['ok.md']);
  });

  it('does not follow symlinked rule files', async () => {
    const root = await makeWorkspace();
    const outside = await makeWorkspace({
      'outside.md': '---\nglobs: "*.ts"\n---\nDo not load me.',
    });
    await mkdir(path.join(root, '.oria', 'rules'), { recursive: true });
    await symlink(path.join(outside, 'outside.md'), path.join(root, '.oria', 'rules', 'linked.md'));

    await expect(discoverConditionalRules(root)).resolves.toEqual([]);
  });
});

describe('matchConditionalRulesForPaths', () => {
  it('selects alwaysApply and glob-matching rules, sorted deterministically', () => {
    const rules = [
      rule('zeta-tsx.md', ['src/**/*.tsx']),
      rule('alpha-any.md', [], true),
      rule('beta-python.md', ['*.py']),
      rule('delta-src.md', ['src/**']),
      rule('gamma-disabled.md', ['*.md'], false),
    ];

    const selected = matchConditionalRulesForPaths(rules, ['src/components/App.tsx']);
    expect(selected.map((item) => item.source)).toEqual([
      'alpha-any.md',
      'delta-src.md',
      'zeta-tsx.md',
    ]);
  });

  it('matches a root-level *.py but not a nested path', () => {
    const pythonRule = rule('python.md', ['*.py']);

    expect(matchConditionalRulesForPaths([pythonRule], ['main.py'])).toHaveLength(1);
    expect(matchConditionalRulesForPaths([pythonRule], ['pkg/main.py'])).toEqual([]);
  });

  it('supports ** across zero or more directories and ? for one character', () => {
    const rules = [rule('globstar.md', ['**/*.py']), rule('single.md', ['src/?.ts'])];

    expect(
      matchConditionalRulesForPaths(rules, ['pkg/deep/tool.py', 'src/a.ts']).map(
        (item) => item.source
      )
    ).toEqual(['globstar.md', 'single.md']);
    expect(matchConditionalRulesForPaths(rules, ['src/ab.ts'])).toEqual([]);
  });

  it('returns no conditional rules when there are no active paths', () => {
    const rules = [rule('always.md', [], true), rule('tsx.md', ['src/**/*.tsx'])];
    expect(matchConditionalRulesForPaths(rules, []).map((item) => item.source)).toEqual([
      'always.md',
    ]);
  });
});

const FIXED_NOW = Date.now();

function makeMemory(
  overrides: Partial<MemoryItemWithProvenance> & { id: string; text: string }
): MemoryItemWithProvenance {
  return {
    scope: 'global',
    kind: 'fact',
    source: 'manual',
    salience: 0.7,
    createdAt: FIXED_NOW,
    updatedAt: FIXED_NOW,
    ...overrides,
  };
}

describe('buildKnowledgeItemsWithProvenance', () => {
  it('groups memories by category and deduplicates conversation/note provenance', () => {
    const items = buildKnowledgeItemsWithProvenance(
      [
        makeMemory({
          id: 'p1',
          kind: 'preference',
          text: 'Always use pnpm for installs',
          category: 'preference',
          tags: ['tooling'],
          salience: 0.9,
          sourceConversationIds: ['conv-a', 'conv-b'],
          sourceNoteIds: ['note-1'],
        }),
        makeMemory({
          id: 'p2',
          kind: 'preference',
          text: 'Prefer pnpm over npm',
          category: 'preference',
          tags: ['tooling', 'node'],
          salience: 0.9,
          sourceConversationIds: ['conv-b', 'conv-c'],
          sourceNoteIds: ['note-1', 'note-2'],
        }),
        makeMemory({
          id: 'd1',
          kind: 'decision',
          text: 'Ship the desktop app on Fridays',
          category: 'release',
          salience: 0.8,
          sourceConversationIds: ['conv-d'],
        }),
      ],
      'pnpm'
    );

    expect(items).toHaveLength(2);
    const preference = items.find((item) => item.topic === 'preference');
    const release = items.find((item) => item.topic === 'release');
    expect(preference).toBeDefined();
    expect(release).toBeDefined();
    if (!preference || !release) return;

    expect(preference.kind).toBe('preference');
    expect(preference.memoryIds.sort()).toEqual(['p1', 'p2']);
    expect(preference.tags).toEqual(['node', 'tooling']);
    expect(preference.sourceConversationIds).toEqual(['conv-a', 'conv-b', 'conv-c']);
    expect(preference.sourceNoteIds).toEqual(['note-1', 'note-2']);
    expect(preference.summary).toContain('pnpm');
    expect(preference.facts).toHaveLength(2);
    expect(preference.facts[0].score).toBeGreaterThanOrEqual(preference.facts[1].score);
    expect(preference.relevanceScore).toBeGreaterThan(release.relevanceScore);

    const secondFact = preference.facts.find((fact) => fact.memoryId === 'p2');
    expect(secondFact?.sourceConversationIds).toEqual(['conv-b', 'conv-c']);
    expect(secondFact?.sourceNoteIds).toEqual(['note-1', 'note-2']);
  });

  it('falls back to the first tag for grouping and reports mixed kinds', () => {
    const [item] = buildKnowledgeItemsWithProvenance([
      makeMemory({ id: 't1', text: 'Use FFmpeg for transcodes', tags: ['video'] }),
      makeMemory({
        id: 't2',
        kind: 'convention',
        text: 'Keep transcodes under ten minutes',
        tags: ['video'],
      }),
    ]);

    expect(item.topic).toBe('video');
    expect(item.kind).toBe('mixed');
    expect(item.memoryIds.sort()).toEqual(['t1', 't2']);
  });

  it('deduplicates repeated fact text in the concise summary', () => {
    const [item] = buildKnowledgeItemsWithProvenance([
      makeMemory({ id: 'a', text: 'Always use pnpm', category: 'tooling' }),
      makeMemory({ id: 'b', text: 'Always  use pnpm', category: 'tooling' }),
    ]);

    expect(item.facts).toHaveLength(2);
    expect(item.summary).toBe('- Always use pnpm');
  });

  it('excludes known internal planning artifacts', () => {
    const items = buildKnowledgeItemsWithProvenance([
      makeMemory({
        id: 'artifact',
        text: 'Do not call tools',
        category: 'system',
        source: 'extracted',
      }),
      makeMemory({ id: 'real', text: 'Use pnpm', category: 'tooling' }),
    ]);

    expect(items).toHaveLength(1);
    expect(items[0].memoryIds).toEqual(['real']);
  });
});
