#!/usr/bin/env node
// Measure source packs, without i18n runtime fallback or enabling UI languages.
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const locales = ['en', 'zh', 'ja', 'ko', 'fr', 'de', 'es', 'pt', 'ru'];
const packs = {};
for (const locale of locales) {
  const path = new URL(`../src/shared/i18n/locales/${locale}.ts`, import.meta.url);
  const source = await readFile(path, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  packs[locale] = (
    await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)
  )[locale];
}
const keys = Object.keys(packs.en);
console.log('# Locale pack coverage\n');
console.log(
  `English denominator: **${keys.length} keys**. Counts below are restricted to the English key set; extra pack keys are excluded.\n`
);
console.log(
  'Run from the repository: `node tools/locale-coverage.mjs` (redirect stdout to regenerate this report). Requires installed dev dependencies.\n'
);
console.log('| Pack | Present, non-empty | Missing | Empty | Coverage | Still English |');
console.log('| --- | ---: | ---: | ---: | ---: | ---: |');
for (const locale of locales) {
  const pack = packs[locale];
  const missing = keys.filter((key) => !Object.hasOwn(pack, key)).length;
  const empty = keys.filter((key) => Object.hasOwn(pack, key) && !pack[key].trim()).length;
  const present = keys.length - missing - empty;
  const identical =
    locale === 'en'
      ? '—'
      : keys.filter((key) => Object.hasOwn(pack, key) && pack[key] === packs.en[key]).length;
  console.log(
    `| ${locale} | ${present} | ${missing} | ${empty} | ${((100 * present) / keys.length).toFixed(2)}% | ${identical} |`
  );
}
console.log(
  '\nCoverage = present non-empty / English key count. Missing means absent own key; empty means present but whitespace-only. “Still English” means exact equality with the English value, which may be legitimate for names or technical labels. No translations were invented to improve coverage. The UI language selector remains 中文 and English only.'
);
