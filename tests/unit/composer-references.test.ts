import { describe, expect, it } from 'vitest';

import {
  barePathRef,
  detectFileRefTrigger,
  detectSessionRefTrigger,
  detectSlashTrigger,
  detectTypedPathTrigger,
  detectTypedUrlTrigger,
  detectUrlRefTrigger,
  filterSlashCommands,
  filterWorkspaceFiles,
  formatFileRefDirective,
  formatRefDirective,
  linkifyUrls,
  pathifyRefs,
  type ComposerSlashCommandItem,
  type ComposerWorkspaceFileItem,
} from '../../src/widgets/composer/model/composerReferences';

const COMMANDS: ComposerSlashCommandItem[] = [
  { command: '/help', description: 'Show help', category: 'Basics', kind: 'command' },
  { command: '/new', description: 'New session', category: 'Session', kind: 'command' },
  { command: '/clean', description: 'Clean workspace', category: 'Session', kind: 'skill' },
];

const FILES: ComposerWorkspaceFileItem[] = [
  { relativePath: 'src/main.ts', isDirectory: false },
  { relativePath: 'src/widgets', isDirectory: true },
  { relativePath: 'package.json', isDirectory: false },
];

describe('detectSlashTrigger', () => {
  it('activates at the start of the text', () => {
    expect(detectSlashTrigger('/he', 3)).toEqual({ active: true, query: 'he', start: 0, end: 3 });
  });

  it('activates after whitespace', () => {
    expect(detectSlashTrigger('hello /ne', 9)).toEqual({
      active: true,
      query: 'ne',
      start: 6,
      end: 9,
    });
  });

  it('stays inactive mid-word', () => {
    expect(detectSlashTrigger('foo/clean', 9).active).toBe(false);
  });

  it('never treats a path as a command', () => {
    expect(detectSlashTrigger('/usr/local', 10).active).toBe(false);
  });

  it('activates with a bare trailing slash', () => {
    expect(detectSlashTrigger('/', 1)).toEqual({ active: true, query: '', start: 0, end: 1 });
  });

  it('stays inactive when the caret is before the slash', () => {
    expect(detectSlashTrigger('/he', 0).active).toBe(false);
  });

  it('never treats an argument-taking command as a bare pill', () => {
    expect(detectSlashTrigger('/goal ship it', 13).active).toBe(false);
    expect(detectSlashTrigger('/goal ', 6).active).toBe(false);
  });
});

describe('detectFileRefTrigger', () => {
  it('activates for a bare path with a separator', () => {
    expect(detectFileRefTrigger('@src/', 5)).toEqual({
      active: true,
      start: 0,
      end: 5,
      kind: null,
      path: 'src/',
    });
  });

  it('activates for a typed @file: prefix', () => {
    expect(detectFileRefTrigger('@file:ma', 8)).toEqual({
      active: true,
      start: 0,
      end: 8,
      kind: 'file',
      path: 'ma',
    });
  });

  it('leaves bare mentions to the mention dropdown', () => {
    expect(detectFileRefTrigger('@mention', 8).active).toBe(false);
  });

  it('activates after whitespace only', () => {
    expect(detectFileRefTrigger('see @src/x', 10)).toMatchObject({ active: true, start: 4 });
    expect(detectFileRefTrigger('a@src/x', 7).active).toBe(false);
  });

  it('parses @folder: prefixes', () => {
    expect(detectFileRefTrigger('@folder:docs/', 13)).toMatchObject({
      kind: 'folder',
      path: 'docs/',
    });
  });
});

describe('detectTypedPathTrigger', () => {
  it('recognizes a bare file path at the caret', () => {
    expect(detectTypedPathTrigger('read @src/main.ts', 17)).toEqual({
      active: true,
      kind: 'file',
      start: 5,
      end: 17,
      path: 'src/main.ts',
    });
  });

  it('marks a trailing separator as a folder', () => {
    expect(detectTypedPathTrigger('@docs/', 6)).toEqual({
      active: true,
      kind: 'folder',
      start: 0,
      end: 6,
      path: 'docs/',
    });
  });

  it('does not overlap with a plain mention', () => {
    expect(detectTypedPathTrigger('@teammate', 9).active).toBe(false);
    expect(detectTypedPathTrigger('a@src/main.ts', 13).active).toBe(false);
  });

  it('does not treat another typed directive as a path', () => {
    expect(detectTypedPathTrigger('@url:https://x/y', 16).active).toBe(false);
    expect(detectTypedPathTrigger('@session:work/a', 16).active).toBe(false);
  });
});

describe('barePathRef', () => {
  it('promotes a file path with a backtick fence', () => {
    expect(barePathRef('src/main.ts')).toBe('@file:`src/main.ts`');
  });

  it('promotes a trailing-separator path to a folder', () => {
    expect(barePathRef('docs/')).toBe('@folder:`docs`');
    expect(barePathRef('docs///')).toBe('@folder:`docs`');
  });

  it('rejects a separator-only path', () => {
    expect(barePathRef('/')).toBeNull();
    expect(barePathRef('///')).toBeNull();
  });
});

describe('pathifyRefs', () => {
  it('promotes every bare path in whole text', () => {
    expect(pathifyRefs('@apps/desktop/ and @src/main.ts')).toBe(
      '@folder:`apps/desktop` and @file:`src/main.ts`'
    );
  });

  it('leaves explicit directives and mentions alone', () => {
    expect(pathifyRefs('cc @teammate and @file:`src/main.ts`')).toBe(
      'cc @teammate and @file:`src/main.ts`'
    );
  });

  it('leaves another typed directive alone', () => {
    expect(pathifyRefs('@url:`https://example.com/a` @src/main.ts')).toBe(
      '@url:`https://example.com/a` @file:`src/main.ts`'
    );
  });
});

describe('filterSlashCommands', () => {
  it('matches command names case-insensitively by prefix', () => {
    expect(filterSlashCommands(COMMANDS, 'he').map((c) => c.command)).toEqual(['/help']);
    expect(filterSlashCommands(COMMANDS, 'n').map((c) => c.command)).toEqual(['/new']);
  });

  it('returns the full catalog for an empty query', () => {
    expect(filterSlashCommands(COMMANDS, '')).toHaveLength(3);
  });
});

describe('filterWorkspaceFiles', () => {
  it('passes browse prefixes through untouched (the service scopes them)', () => {
    expect(filterWorkspaceFiles(FILES, '')).toHaveLength(3);
    expect(filterWorkspaceFiles(FILES, 'src/')).toHaveLength(3);
  });

  it('filters by path tail within the browsed folder', () => {
    expect(filterWorkspaceFiles(FILES, 'src/ma').map((f) => f.relativePath)).toEqual([
      'src/main.ts',
    ]);
  });
});

describe('formatFileRefDirective', () => {
  it('emits the gateway-readable typed reference', () => {
    expect(formatFileRefDirective('file', 'src/main.ts')).toBe('@file:src/main.ts');
    expect(formatFileRefDirective('folder', 'src/widgets')).toBe('@folder:src/widgets');
  });

  it('quotes values containing whitespace', () => {
    expect(formatFileRefDirective('file', 'docs/my file.md')).toBe('@file:`docs/my file.md`');
  });
});

describe('linkifyUrls', () => {
  it('rewrites a bare link as a url directive', () => {
    expect(linkifyUrls('https://example.dev/a/b')).toBe('@url:`https://example.dev/a/b`');
  });

  it('keeps the link in place mid-sentence and leaves its punctuation behind', () => {
    expect(linkifyUrls('read https://example.dev/a. then stop')).toBe(
      'read @url:`https://example.dev/a`. then stop'
    );
  });

  it('keeps balanced parens but drops the one that closed the sentence', () => {
    expect(linkifyUrls('(see https://en.wikipedia.org/wiki/A_(b))')).toBe(
      '(see @url:`https://en.wikipedia.org/wiki/A_(b)`)'
    );
  });

  it('rewrites every link in a multi-link paste', () => {
    expect(linkifyUrls('http://a.dev and https://b.dev')).toBe(
      '@url:`http://a.dev` and @url:`https://b.dev`'
    );
  });

  it('leaves a link that is already a directive alone', () => {
    expect(linkifyUrls('@url:`https://example.dev`')).toBe('@url:`https://example.dev`');
    expect(linkifyUrls('@url:https://example.dev')).toBe('@url:https://example.dev');
  });

  it('leaves text without a scheme or host alone', () => {
    expect(linkifyUrls('example.dev/a and src/foo.ts')).toBe('example.dev/a and src/foo.ts');
    expect(linkifyUrls('https://')).toBe('https://');
  });
});

describe('detectTypedUrlTrigger', () => {
  it('finds a URL typed right before the caret', () => {
    expect(detectTypedUrlTrigger('see https://example.dev/a', 25)).toEqual({
      active: true,
      start: 4,
      end: 25,
      url: 'https://example.dev/a',
      trailing: '',
    });
  });

  it('keeps sentence punctuation outside the URL token', () => {
    expect(detectTypedUrlTrigger('https://example.dev.', 20)).toEqual({
      active: true,
      start: 0,
      end: 20,
      url: 'https://example.dev',
      trailing: '.',
    });
  });

  it('ignores a caret that is not sitting on a link', () => {
    expect(detectTypedUrlTrigger('https://example.dev is nice', 27).active).toBe(false);
    expect(detectTypedUrlTrigger('foohttps://example.dev', 21).active).toBe(false);
  });

  it('ignores a scheme with no host yet', () => {
    expect(detectTypedUrlTrigger('https://', 8).active).toBe(false);
  });
});

describe('detectUrlRefTrigger', () => {
  it('activates for a typed @url: prefix', () => {
    expect(detectUrlRefTrigger('@url:', 5)).toEqual({
      active: true,
      kind: 'url',
      start: 0,
      end: 5,
      value: '',
    });
  });

  it('carries the value typed after the prefix', () => {
    expect(detectUrlRefTrigger('@url:https://x', 14)).toMatchObject({
      active: true,
      kind: 'url',
      value: 'https://x',
    });
  });

  it('stays inactive mid-word and for other kinds', () => {
    expect(detectUrlRefTrigger('a@url:', 6).active).toBe(false);
    expect(detectUrlRefTrigger('@session:', 9).active).toBe(false);
  });
});

describe('detectSessionRefTrigger', () => {
  it('activates for a typed @session: prefix', () => {
    expect(detectSessionRefTrigger('@session:work/', 14)).toEqual({
      active: true,
      kind: 'session',
      start: 0,
      end: 14,
      value: 'work/',
    });
  });

  it('needs the colon to be a directive', () => {
    expect(detectSessionRefTrigger('@session', 8).active).toBe(false);
  });

  it('stays inactive for other kinds', () => {
    expect(detectSessionRefTrigger('@url:', 5).active).toBe(false);
  });
});

describe('formatRefDirective', () => {
  it('always fences url values when requested', () => {
    expect(formatRefDirective('url', 'https://example.com', true)).toBe(
      '@url:`https://example.com`'
    );
  });

  it('leaves simple values unquoted unless asked', () => {
    expect(formatRefDirective('url', 'https://example.com')).toBe('@url:https://example.com');
  });
});
