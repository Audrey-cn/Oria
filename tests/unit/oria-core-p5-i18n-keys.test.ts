import { describe, expect, it } from 'vitest';
import { en } from '../../src/shared/i18n/locales/en';
import { zh } from '../../src/shared/i18n/locales/zh';
import { ja } from '../../src/shared/i18n/locales/ja';
import { ko } from '../../src/shared/i18n/locales/ko';
import { fr } from '../../src/shared/i18n/locales/fr';
import { de } from '../../src/shared/i18n/locales/de';
import { es } from '../../src/shared/i18n/locales/es';
import { pt } from '../../src/shared/i18n/locales/pt';
import { ru } from '../../src/shared/i18n/locales/ru';

const packs: Record<string, Record<string, string>> = { en, zh, ja, ko, fr, de, es, pt, ru };
const p5Keys = Object.keys(en).filter((key) =>
  /^settings\.(oriaCoreBackups|oriaCoreRecovery|oriaCoreRepair|oriaCoreInit|oriaCoreDelete|ssh)\./.test(
    key
  )
);
// Line I added import progress/cancel/capacity copy in en/zh only (the language
// selector stays zh/en); the other packs intentionally do not carry these keys.
// Line P added the size-cap failure copy the same way (2026-11-15 decision:
// only zh and en are product UI languages; the seven partial packs are kept in
// the repo but are neither exposed nor completed).
// SSH host-key trust (S1) follows the same zh/en-only rule.
const EN_ZH_ONLY_KEYS = new Set([
  'settings.ssh.host-key-unknown',
  'settings.oriaCoreInit.progress',
  'settings.oriaCoreInit.cancel',
  'settings.oriaCoreInit.cancelSuccess',
  'settings.oriaCoreInit.insufficientSpace',
  'settings.oriaCoreInit.largeFileWarning',
  'settings.oriaCoreInit.largeFilesMore',
  'settings.oriaCoreInit.error.SIZE_LIMIT',
  'settings.oriaCoreInit.error.SESSION_LIMIT',
]);
const sharedP5Keys = p5Keys.filter((key) => !EN_ZH_ONLY_KEYS.has(key));

describe('P5 locale coverage', () => {
  it('keeps the complete English and Chinese key sets identical', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort());
  });
  it('carries the en/zh-only import progress keys with matching parameters', () => {
    for (const key of EN_ZH_ONLY_KEYS) {
      expect(en[key]?.trim(), key).toBeTruthy();
      expect(zh[key]?.trim(), key).toBeTruthy();
      expect(zh[key].match(/\{\w+\}/g)?.sort() ?? [], key).toEqual(
        (en as Record<string, string>)[key].match(/\{\w+\}/g)?.sort() ?? []
      );
    }
  });
  it.each(Object.entries(packs))(
    '%s contains every P5 key and interpolation parameter',
    (_, pack) => {
      expect(p5Keys.length).toBeGreaterThan(100);
      for (const key of sharedP5Keys) {
        expect(pack[key]?.trim(), key).toBeTruthy();
        expect(pack[key]?.match(/\{\w+\}/g)?.sort() ?? [], key).toEqual(
          (en as Record<string, string>)[key].match(/\{\w+\}/g)?.sort() ?? []
        );
      }
    }
  );
});
