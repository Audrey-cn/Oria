# ADR-0013: Product UI Language Is Chinese and English Only

- Status: Accepted
- Date: 2026-11-15

## Context

`src/shared/i18n/locales/` ships nine translation packs: `en`, `zh`, and seven
partial packs (`ja`, `ko`, `fr`, `de`, `es`, `pt`, `ru`) at roughly 25% key
coverage. Translation keys fall back to English, so exposing an incomplete pack
would render a mixed-language UI. Completing and maintaining seven packs is not
a commitment the product is ready to make.

## Decision

Oria supports Chinese and English in its interface.

- The language picker offers exactly `zh` and `en`
  (`UI_LANGUAGE_OPTIONS` in `src/widgets/settings-shell/ui/PersonalSettingsSections.tsx`).
- The stored and first-run UI language is clamped to `en | zh` at every write
  path (`normalizeLanguage`/`resolveLocale` in `src/stores/useAppStore.ts`;
  `getBrowserLocale()` maps `zh-*` to `zh` and everything else to `en`). A
  stored minor locale can never drive `tLang` or the picker.
- The seven partial locale packs stay in the repository: not exposed in the
  picker, not deleted, and not completed. They may remain imported in
  `src/shared/i18n/index.ts`.

Revisiting this decision means deciding, per pack, to complete it to full
coverage before any exposure — partial packs are never a selectable product UI
language.
