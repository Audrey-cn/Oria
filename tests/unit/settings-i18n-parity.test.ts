import { describe, expect, it } from 'vitest';
import { i18nEn } from '../../src/widgets/settings-shell/model/i18n.en';
import { i18nZh } from '../../src/widgets/settings-shell/model/i18n.zh';
import { i18n } from '../../src/shared/i18n';

describe('settings-shell i18n dictionaries (F17)', () => {
  it('zh and en have identical key sets', () => {
    expect(Object.keys(i18nZh).sort()).toEqual(Object.keys(i18nEn).sort());
  });
});

describe('shared i18n keys for ForkDialog/ErrorBoundary/Button (DS05/DS07)', () => {
  it('resolve in both active locales', () => {
    const keys = [
      'forkDialog.title',
      'forkDialog.ariaLabel',
      'forkDialog.description',
      'forkDialog.descriptionFallback',
      'forkDialog.historyNote',
      'forkDialog.confirm',
      'forkDialog.confirmPending',
      'errorBoundary.title',
      'errorBoundary.unknownError',
      'common.loadingLabel',
    ];
    for (const locale of ['en', 'zh'] as const) {
      i18n.setLocale(locale);
      for (const key of keys) {
        // i18n.t falls back to the raw key when a translation is missing.
        expect(i18n.t(key), `${locale}:${key}`).not.toBe(key);
      }
    }
    i18n.setLocale('en');
  });
});
