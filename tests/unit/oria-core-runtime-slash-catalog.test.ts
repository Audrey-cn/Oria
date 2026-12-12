import { describe, expect, it } from 'vitest';

import { parseOriaCoreSlashCatalogPayload } from '../../electron/modules/oria-engine/capability-hubs';

describe('parseOriaCoreSlashCatalogPayload', () => {
  it('flattens registry categories and dedupes the pair list', () => {
    const catalog = parseOriaCoreSlashCatalogPayload({
      pairs: [
        ['/help', 'Show help'],
        ['/new', 'New session'],
        ['/clean', 'Clean the workspace'],
        ['/help', 'duplicate alias entry'],
      ],
      categories: [
        { name: 'Basics', pairs: [['/help', 'Show help']] },
        { name: 'Session', pairs: [['/new', 'New session']] },
      ],
      skills: { '/clean': { usage: 7, origin: 'local' } },
      skill_count: 1,
      warning: '',
    });

    expect(catalog.commands).toEqual([
      {
        command: '/help',
        description: 'Show help',
        category: 'Basics',
        kind: 'command',
        usage: 0,
      },
      {
        command: '/new',
        description: 'New session',
        category: 'Session',
        kind: 'command',
        usage: 0,
      },
      {
        command: '/clean',
        description: 'Clean the workspace',
        category: 'Skills',
        kind: 'skill',
        usage: 7,
      },
    ]);
  });

  it('tolerates missing categories and skills', () => {
    const catalog = parseOriaCoreSlashCatalogPayload({
      pairs: [['/help', 'Show help']],
    });
    expect(catalog.commands).toEqual([
      {
        command: '/help',
        description: 'Show help',
        category: 'Commands',
        kind: 'command',
        usage: 0,
      },
    ]);
  });

  it('rejects payloads without a pair list', () => {
    expect(() => parseOriaCoreSlashCatalogPayload({})).toThrow(/slash catalog/);
    expect(() => parseOriaCoreSlashCatalogPayload(null)).toThrow(/slash catalog/);
  });

  it('skips malformed pair rows without failing the whole catalog', () => {
    const catalog = parseOriaCoreSlashCatalogPayload({
      pairs: [['/ok', 'fine'], ['not-a-command'], 42, [null, 'no name']],
    });
    expect(catalog.commands.map((entry) => entry.command)).toEqual(['/ok']);
  });
});
