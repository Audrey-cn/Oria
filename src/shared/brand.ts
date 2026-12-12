import manifest from '../../config/brand.manifest.json';

/** Brand values live in config/brand.manifest.json; this adapter is boundary-local. */
export type BrandLanguage = 'zh' | 'en';

export interface LocalizedBrandText {
  readonly en: string;
  readonly zh: string;
}

export interface BrandManifest {
  readonly brandName: string;
  readonly zhName: string;
  readonly displayName: LocalizedBrandText;
  readonly slug: string;
  readonly appId: string;
  readonly protocolScheme: string;
  readonly tagline: LocalizedBrandText;
  readonly engineDisplayName: LocalizedBrandText;
  readonly workbenchDisplayName: LocalizedBrandText;
  readonly companionDisplayName: LocalizedBrandText;
  readonly defaultSoulPrompt: string;
  readonly forbiddenUserFacingTerms: readonly string[];
  readonly forbiddenUserFacingPatterns: readonly {
    readonly pattern: string;
    readonly flags: string;
    readonly context: string;
    readonly note: string;
  }[];
  readonly allowedProviderTerms: readonly string[];
}

function freezeBrandValue<T extends object>(value: T): Readonly<T> {
  for (const child of Object.values(value)) {
    if (child !== null && typeof child === 'object') freezeBrandValue(child);
  }
  return Object.freeze(value);
}

export const BRAND: BrandManifest = freezeBrandValue(manifest);

/**
 * Use on display copy only. Token boundaries preserve paths, IPC identifiers,
 * URLs and provider/model IDs (including gpt-4o and hermes-3-llama).
 */
export function sanitizeBrandDisplayText(text: string, language: BrandLanguage = 'en'): string {
  const boundary = (pattern: string): RegExp =>
    new RegExp(
      `(^|[^A-Za-z0-9_./:@-])(?:${pattern})(?![A-Za-z0-9_/@-]|\\.[A-Za-z0-9]|:[A-Za-z0-9/])`,
      'gi'
    );
  const replacements: readonly [string, string][] = [
    ['Hermes\\s+Desktop', BRAND.displayName[language]],
    ['Hermes\\s+(?:Agent|Core|Runtime)', BRAND.engineDisplayName[language]],
    ['Nous\\s+Research', BRAND.brandName],
    ['New(?:\\s+|-)CC', BRAND.displayName[language]],
    ['Hermes', BRAND.engineDisplayName[language]],
    ['Codex\\s+(?:CLI|Desktop)', BRAND.displayName[language]],
    ['Codex|ChatGPT', BRAND.displayName[language]],
  ];
  return replacements.reduce(
    (result, [pattern, replacement]) =>
      result.replace(boundary(pattern), (match, prefix: string, offset: number, source: string) => {
        // These executable upstream commands retain their real CLI spelling.
        if (
          /^hermes$/i.test(match.slice(prefix.length)) &&
          /^\s+(?:photon\s+(?:setup|telemetry)|gateway\s+setup)\b/.test(
            source.slice(offset + match.length)
          )
        )
          return match;
        return prefix + replacement;
      }),
    text
  );
}
