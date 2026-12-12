import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  createSkillDescriptionLocalizer,
  parseSkillDescriptionTranslations,
} from '../../electron/modules/oria-engine/skill-description-localization';

const tempDirs: string[] = [];

const ENGLISH_DESCRIPTION = 'Manage notes from the desktop.';
const ENGLISH_DESCRIPTION_HASH = createHash('sha256')
  .update(ENGLISH_DESCRIPTION, 'utf8')
  .digest('hex');

afterEach(async () => {
  const { rm } = await import('node:fs/promises');
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('Hermes skill description localization', () => {
  it('accepts a fenced JSON translation response and ignores unknown skill names', () => {
    expect(
      parseSkillDescriptionTranslations(
        '```json\n{"notes":"管理笔记","unknown":"忽略"}\n```',
        new Set(['notes'])
      )
    ).toEqual({ notes: '管理笔记' });
    expect(() => parseSkillDescriptionTranslations('not json', new Set(['notes']))).toThrow(
      /invalid translation response/
    );
  });

  it('translates only English descriptions and reuses the persisted hash cache', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'newcc-skill-i18n-'));
    tempDirs.push(dir);
    const cacheFile = join(dir, 'translations.json');
    const batches: Array<Array<{ name: string; description: string }>> = [];
    const localizer = createSkillDescriptionLocalizer({
      cacheFile,
      translate: async (entries) => {
        batches.push(entries);
        return Object.fromEntries(entries.map((entry) => [entry.name, `中文：${entry.name}`]));
      },
    });

    await expect(
      localizer.localize({
        language: 'zh',
        entries: [
          { name: 'english', description: 'Manage notes from the desktop.' },
          { name: 'chinese', description: '管理桌面笔记。' },
          { name: 'mixed', description: 'Use when 用户需要 manage project workflows.' },
        ],
      })
    ).resolves.toEqual({
      english: '中文：english',
      chinese: '管理桌面笔记。',
      mixed: '中文：mixed',
    });
    expect(batches).toEqual([
      [
        { name: 'english', description: 'Manage notes from the desktop.' },
        { name: 'mixed', description: 'Use when 用户需要 manage project workflows.' },
      ],
    ]);

    const restarted = createSkillDescriptionLocalizer({
      cacheFile,
      translate: async () => {
        throw new Error('cache miss');
      },
    });
    await expect(
      restarted.localize({
        language: 'zh',
        entries: [{ name: 'english', description: 'Manage notes from the desktop.' }],
      })
    ).resolves.toEqual({ english: '中文：english' });

    const persisted = JSON.parse(await readFile(cacheFile, 'utf8')) as {
      version: number;
      translations: Record<string, string>;
    };
    expect(persisted.version).toBe(1);
    expect(Object.values(persisted.translations)).toContain('中文：english');
  });

  it('returns original descriptions without model calls outside the Chinese interface', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'newcc-skill-i18n-'));
    tempDirs.push(dir);
    let calls = 0;
    const localizer = createSkillDescriptionLocalizer({
      cacheFile: join(dir, 'translations.json'),
      translate: async () => {
        calls += 1;
        return {};
      },
    });

    await expect(
      localizer.localize({
        language: 'en',
        entries: [{ name: 'notes', description: 'Manage notes.' }],
      })
    ).resolves.toEqual({ notes: 'Manage notes.' });
    expect(calls).toBe(0);
  });

  it('falls back deterministically when the model omits a translation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'newcc-skill-i18n-'));
    tempDirs.push(dir);
    const localizer = createSkillDescriptionLocalizer({
      cacheFile: join(dir, 'translations.json'),
      translate: async () => ({ translated: '已翻译' }),
    });

    await expect(
      localizer.localize({
        language: 'zh',
        entries: [
          { name: 'translated', description: 'Translate me.' },
          { name: 'fallback', description: 'Keep this English fallback.' },
        ],
      })
    ).resolves.toEqual({
      translated: '已翻译',
      fallback: 'Keep this English fallback.',
    });
  });

  it('rebuilds a cache whose translation value is an object', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'newcc-skill-i18n-'));
    tempDirs.push(dir);
    const cacheFile = join(dir, 'translations.json');
    await writeFile(
      cacheFile,
      JSON.stringify({
        version: 1,
        translations: { [ENGLISH_DESCRIPTION_HASH]: { text: '不安全缓存值' } },
      })
    );
    const translate = vi.fn(async () => ({ notes: '管理桌面笔记。' }));
    const localizer = createSkillDescriptionLocalizer({ cacheFile, translate });

    await expect(
      localizer.localize({
        language: 'zh',
        entries: [{ name: 'notes', description: ENGLISH_DESCRIPTION }],
      })
    ).resolves.toEqual({ notes: '管理桌面笔记。' });
    expect(translate).toHaveBeenCalledTimes(1);
  });

  it('rebuilds an array translation cache as a plain hash map', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'newcc-skill-i18n-'));
    tempDirs.push(dir);
    const cacheFile = join(dir, 'translations.json');
    await writeFile(cacheFile, JSON.stringify({ version: 1, translations: ['bad cache'] }));
    const localizer = createSkillDescriptionLocalizer({
      cacheFile,
      translate: async () => ({ notes: '管理桌面笔记。' }),
    });

    await expect(
      localizer.localize({
        language: 'zh',
        entries: [{ name: 'notes', description: ENGLISH_DESCRIPTION }],
      })
    ).resolves.toEqual({ notes: '管理桌面笔记。' });
    const persisted = JSON.parse(await readFile(cacheFile, 'utf8')) as {
      translations: unknown;
    };
    expect(Array.isArray(persisted.translations)).toBe(false);
    expect(persisted.translations).toEqual({
      [ENGLISH_DESCRIPTION_HASH]: '管理桌面笔记。',
    });
  });

  it('rejects blank values and invalid cache keys before reading translations', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'newcc-skill-i18n-'));
    tempDirs.push(dir);
    const cacheFile = join(dir, 'translations.json');
    await writeFile(
      cacheFile,
      JSON.stringify({
        version: 1,
        translations: {
          [ENGLISH_DESCRIPTION_HASH]: '   ',
          'not-a-description-hash': '伪造翻译',
        },
      })
    );
    const translate = vi.fn(async () => ({ notes: '管理桌面笔记。' }));
    const localizer = createSkillDescriptionLocalizer({ cacheFile, translate });

    await expect(
      localizer.localize({
        language: 'zh',
        entries: [{ name: 'notes', description: ENGLISH_DESCRIPTION }],
      })
    ).resolves.toEqual({ notes: '管理桌面笔记。' });
    expect(translate).toHaveBeenCalledTimes(1);
    const persisted = JSON.parse(await readFile(cacheFile, 'utf8')) as {
      translations: Record<string, string>;
    };
    expect(persisted.translations).toEqual({
      [ENGLISH_DESCRIPTION_HASH]: '管理桌面笔记。',
    });
  });
});
